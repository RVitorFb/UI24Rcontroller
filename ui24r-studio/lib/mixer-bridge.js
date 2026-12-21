'use strict';

const fs = require('fs');
const http = require('http');
const { EventEmitter } = require('events');
const { connectWebSocket } = require('./ws-codec');
const { patchVU2, parseVU2 } = require('./audio-math');

/**
 * MixerBridge mantém o estado completo sincronizado da Ui24R (SETD + SETS + listas)
 * e alterna transparentemente entre:
 *  - Modo SIMULADOR OFFLINE (carregado do sim-initial-state.json extraído do .har)
 *  - Modo LIVE (1 única conexão Socket.IO v0.9 WebSocket com a Ui24R real, com reconexão automática)
 */
class MixerBridge extends EventEmitter {
  constructor({ simStatePath, mode = 'simulator', mixerHost = '192.168.1.10', mixerPort = 80 } = {}) {
    super();
    this.simStatePath = simStatePath;
    this.mode = mode;
    this.mixerHost = mixerHost;
    this.mixerPort = mixerPort;

    this.state = {
      setd: {},
      sets: {},
      lists: {
        SERIAL: '50352033163',
        SHOWLIST: 'SHOWLIST^Default^IEAB',
        SNAPSHOTLIST: {},
        CUELIST: {},
        PLISTS: 'PLISTS^'
      }
    };

    this.simData = null;
    this.connected = false;
    this.statusMessage = 'Inicializando...';

    // Upstream live Socket.IO v0.9
    this._upstreamWs = null;
    this._handshakeReq = null;
    this._connectGen = 0;
    this._lastUpstreamRxAt = 0;
    this._liveKeysReceived = 0;
    this._reconnectTimer = null;
    this._aliveTimer = null;
    this._stopping = false;

    // Simulador timers e overrides de teste
    this._simVuTimer = null;
    this._simRtaTimer = null;
    this._simVuIdx = 0;
    this._simRtaIdx = 0;
    this._simTalkbackActive = false;
    this._simTalkbackChannels = [23];
    this._simLiveOverride = null; // null | 'clip' | 'silence'

    // Último VU decodificado
    this.lastVu = null;

    this._loadSimData();
  }

  _loadSimData() {
    if (this.simStatePath && fs.existsSync(this.simStatePath)) {
      this.simData = JSON.parse(fs.readFileSync(this.simStatePath, 'utf8'));
    } else {
      this.simData = {
        lists: this.state.lists,
        setd: { 'm.mix': '0.7647058824', mgmask: '0' },
        sets: { model: 'ui24', firmware: '3.3.8293-ui24', 'var.currentShow': 'Default' },
        vuSamples: [],
        rtaSamples: []
      };
    }
  }

  start() {
    this._stopping = false;
    if (this.mode === 'live') {
      this._startLive();
    } else {
      this._startSimulator();
    }
  }

  stop() {
    this._stopping = true;
    this._teardownAll();
  }

  switchMode({ mode, mixerHost, mixerPort }) {
    if (mixerHost) this.mixerHost = mixerHost;
    if (mixerPort) this.mixerPort = Number(mixerPort) || 80;
    this.mode = mode === 'live' ? 'live' : 'simulator';
    this._teardownAll();
    this._stopping = false;
    if (this.mode === 'live') {
      this._startLive();
    } else {
      this._startSimulator();
    }
    this.emit('status', this.getStatus());
  }

  _teardownAll() {
    this._connectGen++;
    if (this._reconnectTimer) clearTimeout(this._reconnectTimer);
    if (this._aliveTimer) clearInterval(this._aliveTimer);
    if (this._simVuTimer) clearInterval(this._simVuTimer);
    if (this._simRtaTimer) clearInterval(this._simRtaTimer);
    this._reconnectTimer = null;
    this._aliveTimer = null;
    this._simVuTimer = null;
    this._simRtaTimer = null;
    if (this._handshakeReq) {
      try { this._handshakeReq.destroy(); } catch {}
      this._handshakeReq = null;
    }
    if (this._upstreamWs) {
      const oldWs = this._upstreamWs;
      this._upstreamWs = null;
      try { oldWs.close(); } catch {}
    }
    this.connected = false;
  }

  getStatus() {
    return {
      mode: this.mode,
      connected: this.connected,
      mixerHost: this.mixerHost,
      mixerPort: this.mixerPort,
      statusMessage: this.statusMessage,
      setdCount: Object.keys(this.state.setd).length,
      setsCount: Object.keys(this.state.sets).length,
      liveKeysReceived: this._liveKeysReceived,
      simTalkbackActive: this._simTalkbackActive,
      simLiveOverride: this._simLiveOverride
    };
  }

  // ==================== SIMULADOR OFFLINE ====================
  _startSimulator() {
    this.state.setd = { ...this.simData.setd, 'var.recBusy': '0' };
    this.state.sets = { ...this.simData.sets };
    this.state.lists = JSON.parse(JSON.stringify(this.simData.lists || this.state.lists));
    this.connected = true;
    this.statusMessage = 'Modo Simulador Offline (estado real do .har)';
    this.emit('connected', { mode: 'simulator' });
    this.emit('status', this.getStatus());

    // Emite VU2 sintético/capturado a ~25 Hz
    this._simVuTimer = setInterval(() => {
      if (!this.connected) return;
      const samples = this.simData.vuSamples;
      let frame;
      if (samples && samples.length > 0) {
        frame = samples[this._simVuIdx % samples.length];
        this._simVuIdx++;
      } else {
        const empty = Buffer.alloc(306);
        empty[0] = 24; empty[1] = 2; empty[2] = 6; empty[3] = 4; empty[4] = 10; empty[5] = 2; empty[6] = 2;
        frame = 'VU2^' + empty.toString('base64');
      }

      // Aplica overrides de simulação (Talkback ativo, teste de clip ou silêncio da live)
      const inputOverrides = {};
      const auxOverrides = {};
      let needPatch = false;

      if (this._simTalkbackActive) {
        for (const ch of this._simTalkbackChannels) {
          // Simula variação orgânica de voz humana (~ -12 dB a -6 dB => 0.80..0.92)
          const wave = 0.82 + 0.08 * Math.sin(Date.now() / 110);
          inputOverrides[ch] = wave;
        }
        needPatch = true;
      }

      if (this._simLiveOverride === 'clip') {
        auxOverrides[8] = 1.04;
        auxOverrides[9] = 1.02;
        needPatch = true;
      } else if (this._simLiveOverride === 'silence') {
        auxOverrides[8] = 0.0;
        auxOverrides[9] = 0.0;
        needPatch = true;
      } else {
        // Garante sinal saudável na Live no simulador caso o sample esteja baixo
        const parsedCheck = parseVU2(frame);
        if (parsedCheck && parsedCheck.auxes[8] && parsedCheck.auxes[8].out < 0.3) {
          const v = 0.62 + 0.08 * Math.sin(Date.now() / 240);
          auxOverrides[8] = v;
          auxOverrides[9] = v * 0.96;
          needPatch = true;
        }
      }

      if (needPatch) {
        frame = patchVU2(frame, { inputOverrides, auxOverrides });
      }

      this._handleVuLine(frame);
      this.emit('vu', frame);
    }, 40);

    // Emite RTA capturado a ~15 Hz
    this._simRtaTimer = setInterval(() => {
      if (!this.connected) return;
      const samples = this.simData.rtaSamples;
      if (samples && samples.length > 0) {
        const frame = samples[this._simRtaIdx % samples.length];
        this._simRtaIdx++;
        this.emit('rta', frame);
      }
    }, 65);
  }

  setSimTalkback(active, channels) {
    this._simTalkbackActive = !!active;
    if (Array.isArray(channels) && channels.length) {
      this._simTalkbackChannels = channels
        .map((c) => (typeof c === 'string' ? parseInt(c.replace('i.', ''), 10) : Number(c)))
        .filter((n) => !Number.isNaN(n) && n >= 0 && n < 24);
    }
    this.emit('status', this.getStatus());
  }

  setSimLiveOverride(mode) {
    // null | 'clip' | 'silence'
    this._simLiveOverride = mode === 'clip' || mode === 'silence' ? mode : null;
    this.emit('status', this.getStatus());
  }

  // ==================== LIVE PROXY (Ui24R REAL) ====================
  _startLive() {
    const gen = ++this._connectGen;
    if (this._handshakeReq) {
      try { this._handshakeReq.destroy(); } catch {}
      this._handshakeReq = null;
    }
    if (this._upstreamWs) {
      const old = this._upstreamWs;
      this._upstreamWs = null;
      try { old.close(); } catch {}
    }
    if (this._aliveTimer) {
      clearInterval(this._aliveTimer);
      this._aliveTimer = null;
    }

    // Limpa estado antigo do simulador ao iniciar conexão Live para nunca contaminar backups nem clientes
    if (this._liveKeysReceived === 0) {
      this.state.setd = {};
      this.state.sets = {};
      this.state.lists = {
        SERIAL: '',
        SHOWLIST: '',
        SNAPSHOTLIST: {},
        CUELIST: {},
        PLISTS: 'PLISTS^'
      };
      this.lastVu = null;
    }

    this.connected = false;
    this.statusMessage = `Conectando à Ui24R em ${this.mixerHost}:${this.mixerPort}...`;
    this.emit('status', this.getStatus());

    const cleanHost = String(this.mixerHost || '').trim();
    const cleanPort = Number.isInteger(Number(this.mixerPort)) && Number(this.mixerPort) >= 1 && Number(this.mixerPort) <= 65535
      ? Number(this.mixerPort)
      : 80;
    if (!cleanHost || /[\s/\\@#?]/.test(cleanHost)) {
      this._scheduleReconnect(`Endereço da Ui24R inválido: "${cleanHost}"`, gen);
      return;
    }

    let req;
    try {
      const handshakeUrl = `http://${cleanHost}:${cleanPort}/socket.io/1/?t=${Date.now()}`;
      let settled = false;
      const failOnce = (msg) => {
        if (settled || gen !== this._connectGen) return;
        settled = true;
        this._handshakeReq = null;
        this._scheduleReconnect(msg, gen);
      };

      req = http.get(handshakeUrl, { timeout: 4000 }, (res) => {
        let body = '';
        res.on('data', (c) => {
          if (body.length < 4096) body += c.toString('utf8');
        });
        res.on('end', async () => {
          if (settled || this._stopping || this.mode !== 'live' || gen !== this._connectGen) return;
          if (res.statusCode !== 200) {
            return failOnce(`Ui24R retornou HTTP ${res.statusCode} no handshake`);
          }
          const sid = body.trim().split(':')[0];
          if (!sid || !/^[a-zA-Z0-9_-]{4,64}$/.test(sid)) {
            return failOnce('Resposta de handshake inválida da Ui24R');
          }
          try {
            const wsUrl = `ws://${cleanHost}:${cleanPort}/socket.io/1/websocket/${sid}`;
            const ws = await connectWebSocket(wsUrl, { timeoutMs: 5000 });
            if (this._stopping || this.mode !== 'live' || gen !== this._connectGen) {
              ws.close();
              return;
            }
            settled = true;
            this._handshakeReq = null;
            this._attachUpstreamWs(ws, gen);
          } catch (err) {
            failOnce(`Falha no WebSocket da Ui24R: ${err.message}`);
          }
        });
      });

      this._handshakeReq = req;
      req.on('timeout', () => {
        failOnce(`Timeout conectando a ${cleanHost}:${cleanPort}`);
        try { req.destroy(); } catch {}
      });
      req.on('error', (err) => {
        failOnce(`Ui24R inacessível (${err.code || err.message})`);
      });
    } catch (err) {
      this._scheduleReconnect(`Endereço/URL da Ui24R inválido (${err.message})`, gen);
    }
  }

  _attachUpstreamWs(ws, gen) {
    this._upstreamWs = ws;
    this._lastUpstreamRxAt = Date.now();
    this.connected = true;
    this.statusMessage = `Conectado à Ui24R (${this.mixerHost}:${this.mixerPort})`;
    this.emit('connected', { mode: 'live' });
    this.emit('status', this.getStatus());

    // Mantém a conexão viva + watchdog de queda silenciosa (cabo puxado / mesa desligada)
    this._aliveTimer = setInterval(() => {
      if (gen !== this._connectGen || !this._upstreamWs || this._upstreamWs.closed) return;
      if (Date.now() - this._lastUpstreamRxAt > 10000) {
        try { this._upstreamWs.socket.destroy(); } catch {}
        return;
      }
      this._upstreamWs.send('3:::ALIVE');
    }, 1000);

    ws.on('pong', () => {
      this._lastUpstreamRxAt = Date.now();
    });

    ws.on('message', (raw) => {
      if (gen !== this._connectGen) return;
      this._lastUpstreamRxAt = Date.now();
      if (raw === '2::') {
        ws.send('2::'); // Socket.IO heartbeat
        return;
      }
      if (raw === '0::' || raw.startsWith('7:::')) {
        ws.close();
        return;
      }
      if (raw === '1::') {
        ws.send('3:::SERIAL');
        ws.send('3:::SHOWLIST');
        ws.send('3:::MEDIA_GET_PLISTS');
        return;
      }
      if (raw.startsWith('3:::')) {
        const body = raw.slice(4);
        this._ingestUpstreamBody(body);
      }
    });

    ws.on('close', () => {
      if (gen !== this._connectGen) return;
      if (this._aliveTimer) clearInterval(this._aliveTimer);
      this._aliveTimer = null;
      this._upstreamWs = null;
      if (!this._stopping && this.mode === 'live') {
        this._scheduleReconnect('Conexão com a Ui24R perdida. Reconectando...', gen);
      }
    });

    ws.on('error', () => {
      // close handler cuidará da reconexão
    });
  }

  _scheduleReconnect(reason, gen = this._connectGen) {
    if (gen !== this._connectGen) return;
    this.connected = false;
    this.statusMessage = reason;
    this.emit('status', this.getStatus());
    if (this._stopping || this.mode !== 'live') return;
    if (this._reconnectTimer) clearTimeout(this._reconnectTimer);
    this._reconnectTimer = setTimeout(() => {
      if (!this._stopping && this.mode === 'live' && gen === this._connectGen) this._startLive();
    }, 3000);
  }

  _ingestUpstreamBody(body) {
    const lines = body.split(/\r?\n/);
    const stateLines = [];

    for (const line of lines) {
      if (!line) continue;
      if (line.startsWith('VU2^')) {
        this._handleVuLine(line);
        this.emit('vu', line);
      } else if (line.startsWith('RTA^')) {
        this.emit('rta', line);
      } else {
        this._liveKeysReceived++;
        this._applyLineToState(line, { source: 'upstream' });
        stateLines.push(line);
      }
    }

    if (stateLines.length > 0) {
      this.emit('message', stateLines.join('\n'), { source: 'upstream' });
    }
  }

  _handleVuLine(line) {
    const parsed = parseVU2(line);
    if (parsed) {
      this.lastVu = parsed;
      this.emit('vuParsed', parsed);
    }
  }

  _applyLineToState(line, meta = {}) {
    if (line.startsWith('SETD^')) {
      const idx1 = line.indexOf('^', 5);
      if (idx1 > 5) {
        const k = line.slice(5, idx1);
        const v = line.slice(idx1 + 1);
        const num = parseFloat(v);
        if (!Number.isFinite(num)) return;
        this.state.setd[k] = v;
        this.emit('change', { type: 'SETD', key: k, value: num, raw: v, source: meta.source || '' });
      }
    } else if (line.startsWith('SETS^')) {
      const idx1 = line.indexOf('^', 5);
      if (idx1 > 5) {
        const k = line.slice(5, idx1);
        const v = line.slice(idx1 + 1);
        this.state.sets[k] = v;
        this.emit('change', { type: 'SETS', key: k, value: v, raw: v, source: meta.source || '' });
      }
    } else if (line.startsWith('SERIAL^')) {
      this.state.lists.SERIAL = line.slice(7);
    } else if (line.startsWith('SHOWLIST^')) {
      this.state.lists.SHOWLIST = line;
    } else if (line.startsWith('SNAPSHOTLIST^')) {
      const show = line.split('^')[1] || 'Default';
      this.state.lists.SNAPSHOTLIST[show] = line;
    } else if (line.startsWith('CUELIST^')) {
      const show = line.split('^')[1] || 'Default';
      this.state.lists.CUELIST[show] = line;
    } else if (line.startsWith('PLISTS^')) {
      this.state.lists.PLISTS = line;
    }
  }

  // ==================== ENVIO DE COMANDOS ====================
  /**
   * Envia comando para a mesa (ou aplica no simulador e faz broadcast para todos os clientes).
   * @param {string} line Ex: "SETD^i.0.mix^0.75"
   * @param {object} meta { source: 'client'|'ducking'|'smart-mute'|'preset'|'undo', clientId }
   */
  sendCommand(line, meta = {}) {
    if (!line || typeof line !== 'string') return;
    const cleanLine = line.replace(/[\r\n]+/g, '');
    if (!cleanLine || cleanLine === 'ALIVE') return;

    // Nunca envia NaN/Infinity para o hardware da mesa!
    if (cleanLine.startsWith('SETD^')) {
      const idx1 = cleanLine.indexOf('^', 5);
      if (idx1 <= 5) return;
      const valNum = Number(cleanLine.slice(idx1 + 1));
      if (!Number.isFinite(valNum)) return;
    }

    if (this.mode === 'live') {
      if (!this._upstreamWs || this._upstreamWs.closed) return;
      this._upstreamWs.send('3:::' + cleanLine);
      // Atualiza cache local otimista para SETD/SETS para manter engines consistentes
      if (cleanLine.startsWith('SETD^') || cleanLine.startsWith('SETS^')) {
        this._applyLineToState(cleanLine, meta);
        this.emit('message', cleanLine, meta);
      }
      return;
    }

    // Modo Simulador Offline
    if (cleanLine.startsWith('SETD^') || cleanLine.startsWith('SETS^')) {
      this._applyLineToState(cleanLine, meta);
      this.emit('message', cleanLine, meta);
    } else if (cleanLine === 'SERIAL') {
      this.emit('direct', `SERIAL^${this.state.lists.SERIAL}`, meta.clientId);
    } else if (cleanLine === 'SHOWLIST') {
      this.emit('direct', this.state.lists.SHOWLIST || 'SHOWLIST^Default^IEAB', meta.clientId);
    } else if (cleanLine.startsWith('SNAPSHOTLIST^')) {
      const show = cleanLine.split('^')[1] || 'Default';
      const reply = this.state.lists.SNAPSHOTLIST[show] || `SNAPSHOTLIST^${show}^Init`;
      this.emit('direct', reply, meta.clientId);
    } else if (cleanLine.startsWith('CUELIST^')) {
      const show = cleanLine.split('^')[1] || 'Default';
      const reply = this.state.lists.CUELIST[show] || `CUELIST^${show}`;
      this.emit('direct', reply, meta.clientId);
    } else if (cleanLine === 'RECTOGGLE') {
      const nextRec = Number(this.state.setd['var.isRecording'] || 0) ? '0' : '1';
      this._applyLineToState(`SETD^var.isRecording^${nextRec}`, { source: 'simulator' });
      this.emit('message', `SETD^var.isRecording^${nextRec}`, { source: 'simulator' });
    } else if (cleanLine === 'MEDIA_GET_PLISTS') {
      this.emit('direct', this.state.lists.PLISTS || 'PLISTS^', meta.clientId);
    } else if (cleanLine.startsWith('LOADSNAPSHOT^')) {
      const parts = cleanLine.split('^');
      const snap = parts[2] || '';
      if (snap) {
        this._applyLineToState(`SETS^var.currentSnapshot^${snap}`, meta);
        this.emit('message', `SETS^var.currentSnapshot^${snap}`, meta);
      }
    }
  }

  setParam(key, value, meta = {}) {
    const safeKey = String(key || '').replace(/[\r\n^]+/g, '');
    if (!safeKey) return;
    if (typeof value === 'string') {
      const safeVal = value.replace(/[\r\n]+/g, ' ');
      this.sendCommand(`SETS^${safeKey}^${safeVal}`, meta);
    } else {
      const num = Number(value);
      if (!Number.isFinite(num)) return;
      const formatted = Number.isInteger(num) ? String(num) : num.toFixed(10).replace(/\.?0+$/, '');
      this.sendCommand(`SETD^${safeKey}^${formatted}`, meta);
    }
  }

  getParam(key) {
    if (key in this.state.setd) return parseFloat(this.state.setd[key]);
    if (key in this.state.sets) return this.state.sets[key];
    return undefined;
  }

  getRawParam(key) {
    if (key in this.state.setd) return { type: 'SETD', value: parseFloat(this.state.setd[key]), raw: this.state.setd[key] };
    if (key in this.state.sets) return { type: 'SETS', value: this.state.sets[key], raw: this.state.sets[key] };
    return null;
  }

  /**
   * Gera pacotes de sincronização inicial (chunks de linhas) para um novo cliente WebSocket.
   */
  buildInitialSyncChunks(chunkSize = 150) {
    const lines = [];
    for (const [k, v] of Object.entries(this.state.sets)) {
      lines.push(`SETS^${k}^${v}`);
    }
    for (const [k, v] of Object.entries(this.state.setd)) {
      lines.push(`SETD^${k}^${v}`);
    }
    if (this.state.lists.SHOWLIST) lines.push(this.state.lists.SHOWLIST);
    for (const v of Object.values(this.state.lists.SNAPSHOTLIST || {})) lines.push(v);
    for (const v of Object.values(this.state.lists.CUELIST || {})) lines.push(v);

    const chunks = [];
    for (let i = 0; i < lines.length; i += chunkSize) {
      chunks.push(lines.slice(i, i + chunkSize).join('\n'));
    }
    return chunks;
  }

  getSnapshot() {
    return {
      setd: { ...this.state.setd },
      sets: { ...this.state.sets }
    };
  }

  getChannelCatalog() {
    const groups = [
      { prefix: 'i', count: 24, label: 'CH' },
      { prefix: 'l', count: 2, label: 'LINE' },
      { prefix: 'p', count: 2, label: 'PLAYER' },
      { prefix: 'f', count: 4, label: 'FX' },
      { prefix: 's', count: 6, label: 'SUB' }
    ];
    const channels = [];
    for (const g of groups) {
      for (let i = 0; i < g.count; i++) {
        const id = `${g.prefix}.${i}`;
        const name = this.state.sets[`${id}.name`] || `${g.label} ${i + 1}`;
        channels.push({
          id,
          prefix: g.prefix,
          index: i,
          defaultLabel: `${g.label} ${i + 1}`,
          name,
          hasAux: ['i', 'l', 'p', 'f'].includes(g.prefix)
        });
      }
    }
    const auxes = [];
    for (let i = 0; i < 10; i++) {
      auxes.push({
        index: i,
        number: i + 1,
        id: `a.${i}`,
        name: this.state.sets[`a.${i}.name`] || `AUX ${i + 1}`,
        stereoIndex: this.getParam(`a.${i}.stereoIndex`) ?? -1
      });
    }
    return { channels, auxes };
  }
}

module.exports = { MixerBridge };
