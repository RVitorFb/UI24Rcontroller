'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const { acceptWebSocket } = require('./lib/ws-codec');
const audioMath = require('./lib/audio-math');
const { StudioStore } = require('./lib/store');
const { MixerBridge } = require('./lib/mixer-bridge');
const { UndoEngine } = require('./lib/undo-engine');
const { SmartMutesEngine } = require('./lib/smart-mutes');
const { DuckingEngine } = require('./lib/ducking-engine');
const { PresetsEngine } = require('./lib/presets-engine');
const { ProfilesEngine } = require('./lib/profiles-engine');
const { TunnelEngine } = require('./lib/tunnel-engine');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.eot': 'application/vnd.ms-fontobject',
  '.txt': 'text/plain; charset=utf-8'
};

function getLocalIPs() {
  const ips = [];
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const info of list || []) {
      if (info.family === 'IPv4' && !info.internal) {
        // Ignora IPs APIPA (169.254.x.x = placa sem cabo/DHCP)
        if (info.address.startsWith('169.254.')) continue;
        ips.push(info.address);
      }
    }
  }
  const score = (ip) => {
    if (ip.startsWith('192.168.')) return 0;
    if (ip.startsWith('10.')) return 1;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return 2;
    if (ip.startsWith('100.')) return 3; // Tailscale
    return 4;
  };
  return ips.sort((a, b) => score(a) - score(b));
}

function finiteOr(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function constantTimeStrEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;
    const fail = (err, status = 400) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      err.httpStatus = status;
      reject(err);
    };
    const timer = setTimeout(() => {
      try { req.destroy(); } catch {}
      fail(new Error('Timeout ao ler requisição'), 408);
    }, 15000);
    if (typeof timer.unref === 'function') timer.unref();

    req.on('data', (chunk) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > 10 * 1024 * 1024) {
        try { req.destroy(); } catch {}
        fail(new Error('Payload muito grande'), 413);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const e = new Error('Corpo JSON deve ser um objeto');
          e.httpStatus = 400;
          return reject(e);
        }
        resolve(parsed);
      } catch {
        const e = new Error('JSON inválido');
        e.httpStatus = 400;
        reject(e);
      }
    });
    req.on('error', (err) => fail(err, 400));
  });
}

function sendJson(res, status, data, extraHeaders = {}) {
  if (res.headersSent) return;
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const rawV = part.slice(idx + 1).trim();
      try {
        out[k] = decodeURIComponent(rawV);
      } catch {
        out[k] = rawV;
      }
    }
  }
  return out;
}

function isPrivateHost(hostHeader) {
  const raw = String(hostHeader || '').trim().toLowerCase();
  const ipv6Match = /^\[([^\]]+)\]/.exec(raw);
  const h = ipv6Match ? ipv6Match[1] : raw.split(':')[0];
  if (!h || h === 'localhost' || h === '127.0.0.1' || h === '::1') return true;
  if (/^192\.168\.\d+\.\d+$/.test(h)) return true;
  if (/^10\.\d+\.\d+\.\d+$/.test(h)) return true;
  const m172 = /^172\.(\d+)\.\d+\.\d+$/.exec(h);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  return false;
}

function sanitizeNextUrl(nextUrl) {
  const s = String(nextUrl || '/mixer.html').replace(/[\r\n\0"'<>\\]/g, '').trim();
  if (!/^\/(?!\/)/.test(s)) return '/mixer.html';
  return s;
}

function renderRemoteLoginHtml(nextUrl) {
  const safeNext = sanitizeNextUrl(nextUrl);
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<title>Ui24R Studio — Acesso Remoto</title>
<link rel="manifest" href="/manifest.json">
<link rel="icon" type="image/png" href="/studio/icon-192.png">
<style>
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#14161a;color:#e6ebf2;font-family:'Segoe UI',Arial,sans-serif;padding:20px}
  .card{width:100%;max-width:390px;background:#1f2229;border:1px solid #3c424f;border-radius:8px;padding:24px;box-shadow:0 16px 48px rgba(0,0,0,.75)}
  .top{display:flex;align-items:center;gap:12px;margin-bottom:14px}
  .top img{width:46px;height:46px;border-radius:10px}
  h1{margin:0;font-size:20px;color:#e2c94b;letter-spacing:.4px}
  .sub{font-size:13px;color:#9aa5b5;margin-top:2px}
  label{display:block;font-size:12px;color:#b8c2d1;margin:14px 0 6px;letter-spacing:.4px}
  input{width:100%;height:44px;padding:0 12px;background:#101216;border:1px solid #495160;border-radius:5px;color:#fff;font-size:16px;outline:none}
  input:focus{border-color:#29b6f6}
  button{width:100%;height:46px;margin-top:16px;background:linear-gradient(180deg,#2e8b38 0%,#1c5e23 100%);border:1px solid #66bb6a;border-radius:5px;color:#fff;font-size:15px;font-weight:700;letter-spacing:.5px;cursor:pointer}
  button:disabled{opacity:.5}
  .err{margin-top:12px;padding:9px 11px;background:rgba(198,40,40,.22);border:1px solid #ef5350;border-radius:4px;color:#ffab91;font-size:13px;display:none}
  .tip{margin-top:14px;font-size:12px;color:#7e8a9c;line-height:1.45}
</style>
</head>
<body>
  <form class="card" id="f">
    <div class="top">
      <img src="/studio/icon-192.png" alt="Ui24R">
      <div>
        <h1>Ui24R Studio</h1>
        <div class="sub">Acesso Remoto Protegido (HTTPS)</div>
      </div>
    </div>
    <label for="pw">SENHA DE ACESSO REMOTO</label>
    <input id="pw" type="password" placeholder="Digite a senha da igreja" autocomplete="current-password" required autofocus>
    <button type="submit" id="btn">ENTRAR NA MESA</button>
    <div class="err" id="err"></div>
    <div class="tip">Conexão criptografada via Tailscale. Após entrar, você pode instalar como App em Tela Cheia pelo menu do navegador.</div>
  </form>
  <script>
    const nextUrl = ${JSON.stringify(safeNext)};
    document.getElementById('f').onsubmit = async (e) => {
      e.preventDefault();
      const btn = document.getElementById('btn');
      const err = document.getElementById('err');
      err.style.display = 'none';
      btn.disabled = true;
      btn.textContent = 'VERIFICANDO...';
      try {
        const res = await fetch('/api/remote/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: document.getElementById('pw').value })
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) {
          location.replace(nextUrl);
          return;
        }
        err.textContent = data.error || 'Senha incorreta';
        err.style.display = 'block';
      } catch {
        err.textContent = 'Falha de conexão com o servidor';
        err.style.display = 'block';
      }
      btn.disabled = false;
      btn.textContent = 'ENTRAR NA MESA';
    };
  </script>
</body>
</html>`;
}

/**
 * Cria e inicializa uma instância completa do servidor Ui24R Studio.
 */
function createStudioServer(options = {}) {
  const rootDir = options.rootDir || __dirname;
  const publicDir = options.publicDir || path.join(rootDir, 'public');
  const dataDir = options.dataDir || path.join(rootDir, 'data');
  const simStatePath = options.simStatePath || path.join(rootDir, 'data', 'sim-initial-state.json');
  const rawPort = options.port !== undefined ? options.port : Number(process.env.PORT || 8080);
  const port = Number.isInteger(rawPort) && rawPort >= 0 && rawPort <= 65535 ? rawPort : 8080;
  const host = options.host || '0.0.0.0';
  const resolvedPublicDir = path.resolve(publicDir);

  // Rate limiting simples em memória para login remoto e PIN de perfis
  const authFailures = new Map();
  function getClientIp(req) {
    return String(req.headers['x-forwarded-for'] || (req.socket && req.socket.remoteAddress) || 'local').split(',')[0].trim();
  }
  function isRateLimited(bucketKey) {
    const now = Date.now();
    const rec = authFailures.get(bucketKey);
    if (!rec) return false;
    const recent = rec.filter((t) => now - t < 60000);
    if (recent.length === 0) {
      authFailures.delete(bucketKey);
      return false;
    }
    authFailures.set(bucketKey, recent);
    return recent.length >= 8;
  }
  function recordAuthFailure(bucketKey) {
    const now = Date.now();
    const recent = (authFailures.get(bucketKey) || []).filter((t) => now - t < 60000);
    recent.push(now);
    authFailures.set(bucketKey, recent);
    if (authFailures.size > 500) {
      for (const [k, v] of authFailures) {
        if (!v.some((t) => now - t < 60000)) authFailures.delete(k);
      }
    }
  }
  function clearAuthFailures(bucketKey) {
    authFailures.delete(bucketKey);
  }
  function isHttpsRequest(req) {
    return (
      String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https' ||
      Boolean(req.headers['cf-ray']) ||
      Boolean(req.socket && req.socket.encrypted)
    );
  }

  const store = new StudioStore(dataDir);
  const cfg = store.getConfig();

  const bridge = new MixerBridge({
    simStatePath,
    mode: options.mode || cfg.connection.mode,
    mixerHost: options.mixerHost || cfg.connection.mixerHost,
    mixerPort: options.mixerPort || cfg.connection.mixerPort
  });

  const undo = new UndoEngine({ bridge });
  const smartMutes = new SmartMutesEngine({ bridge, store, undo });
  const ducking = new DuckingEngine({ bridge, store });
  const presets = new PresetsEngine({ bridge, store, undo });
  const profiles = new ProfilesEngine({ store });
  const tunnel = new TunnelEngine({ rootDir });

  function isRemoteRequest(req) {
    if (
      req.headers['cf-connecting-ip'] ||
      req.headers['cf-ray'] ||
      req.headers['x-forwarded-host'] ||
      req.headers['x-forwarded-for']
    ) {
      return true;
    }
    return !isPrivateHost(req.headers.host);
  }

  function computeRemoteAuthToken() {
    const ra = store.getConfig().remoteAccess || {};
    if (!ra.password) return '';
    return crypto
      .createHmac('sha256', String(ra.sessionSecret || 'ui24r'))
      .update(String(ra.password))
      .digest('hex');
  }

  function isRemoteAuthenticated(req) {
    const ra = store.getConfig().remoteAccess || {};
    if (!ra.requirePasswordRemote) return true;
    if (!ra.password) return false;
    const expected = computeRemoteAuthToken();
    const cookies = parseCookies(req.headers.cookie);
    const provided = String(cookies.ui24r_remote_auth || '');
    if (!expected || provided.length !== expected.length) return false;
    try {
      return crypto.timingSafeEqual(Buffer.from(provided, 'utf8'), Buffer.from(expected, 'utf8'));
    } catch {
      return false;
    }
  }

  function getRemoteSummary() {
    const ra = store.getConfig().remoteAccess || {};
    return {
      ...tunnel.getState(),
      hasPassword: Boolean(ra.password && ra.password.length > 0),
      requirePasswordRemote: ra.requirePasswordRemote !== false
    };
  }

  function computeProfileAuthToken(profileId) {
    const p = profiles.getProfile(profileId);
    if (!p || !p.pin) return '';
    const ra = store.getConfig().remoteAccess || {};
    return crypto
      .createHmac('sha256', String(ra.sessionSecret || 'ui24r-prof'))
      .update(`${p.id}:${p.pin}`)
      .digest('hex');
  }

  function isProfileAuthorized(req, profileId) {
    const p = profiles.getProfile(profileId);
    if (!p) return false;
    if (!p.pin || p.pin.length === 0) return true;
    const hdrPin = req.headers['x-studio-pin'];
    if (hdrPin !== undefined && profiles.verifyPin(profileId, hdrPin)) return true;
    const cookies = parseCookies(req.headers.cookie);
    const raw = String(cookies.ui24r_profile_auth || '');
    const sep = raw.indexOf(':');
    if (sep <= 0) return false;
    const cookieProf = raw.slice(0, sep);
    const cookieTok = raw.slice(sep + 1);
    if (cookieProf !== p.id) return false;
    const expected = computeProfileAuthToken(p.id);
    if (!expected || cookieTok.length !== expected.length) return false;
    try {
      return crypto.timingSafeEqual(Buffer.from(cookieTok, 'utf8'), Buffer.from(expected, 'utf8'));
    } catch {
      return false;
    }
  }

  function resolveVerifiedProfileId(req, urlObj) {
    const claimed = getClientProfileId(req, urlObj);
    const p = profiles.getProfile(claimed);
    if (!p) return null;
    if (!isProfileAuthorized(req, p.id)) return null;
    return p.id;
  }

  // Sessões registradas via /socket.io/1/ handshake ou /studio-ws
  const sessions = new Map();
  const mixerClients = new Set();
  const studioClients = new Set();
  let autoBackupTimer = null;
  let wsWatchdogTimer = null;

  // Monitor de Live (Aux 9/10 padrão, configurável) para alertas de clip e silêncio
  let liveSilenceStart = null;
  let lastLiveHudEmit = 0;

  // Motor centralizado de Som Ambiente (BAIXAR SOM e MUTE SUAVE) — fonte única da verdade para TODAS as abas/dispositivos!
  const ambientState = {
    mode: 'normal', // 'normal' | 'dim' | 'muted'
    actualMuted: false,
    busy: false,
    savedLevels: {},
    _timer: null
  };

  function getAmbientStateSummary() {
    return {
      mode: ambientState.mode,
      busy: ambientState.busy
    };
  }

  function runServerAmbientFade(targetMode) {
    const cfgNow = store.getConfig();
    const amb = cfgNow.ambientFade || { channels: ['p.0', 'p.1'], dimDb: -15, fadeMs: 2200 };
    const chs = Array.isArray(amb.channels) ? amb.channels.filter(Boolean) : [];
    if (!chs.length) {
      return { ok: false, error: 'Escolha os canais de Som Ambiente em CONFIG. → STUDIO → LIVE & AMBIENTE' };
    }

    if (ambientState._timer) {
      clearInterval(ambientState._timer);
      ambientState._timer = null;
    }

    const wasNormal = ambientState.mode === 'normal' && !ambientState.busy;
    if (wasNormal && targetMode !== 'normal') {
      ambientState.savedLevels = {};
      for (const ch of chs) {
        const cur = Number(bridge.getParam(`${ch}.mix`) || 0);
        ambientState.savedLevels[ch] = Number.isFinite(cur) ? cur : 0;
      }
    }

    const dimDb = audioMath.clamp(finiteOr(amb.dimDb, -15), -40, -3);
    const fadeMs = audioMath.clamp(finiteOr(amb.fadeMs, 2200), 400, 8000);
    const startVals = {};
    const endVals = {};
    const undoBefore = {};

    for (const ch of chs) {
      const cur = finiteOr(bridge.getParam(`${ch}.mix`), 0);
      undoBefore[ch] = { mix: cur, mute: finiteOr(bridge.getParam(`${ch}.mute`), 0) };
      const saved = typeof ambientState.savedLevels[ch] === 'number' && Number.isFinite(ambientState.savedLevels[ch])
        ? ambientState.savedLevels[ch]
        : cur;
      startVals[ch] = (ambientState.actualMuted && targetMode !== 'muted') ? 0 : cur;

      if (targetMode === 'muted') {
        endVals[ch] = 0;
      } else if (targetMode === 'dim') {
        if (saved <= 0.001) {
          endVals[ch] = 0;
        } else {
          const db = audioMath.faderToDb(saved);
          endVals[ch] = audioMath.clamp(audioMath.dbToFader(db + dimDb), 0, 1);
        }
      } else {
        endVals[ch] = saved;
      }
    }

    if (ambientState.actualMuted && targetMode !== 'muted') {
      ambientState.actualMuted = false;
      for (const ch of chs) {
        bridge.setParam(`${ch}.mix`, 0, { source: 'ambient' });
        bridge.setParam(`${ch}.mute`, 0, { source: 'ambient' });
      }
    }

    ambientState.busy = true;
    ambientState.mode = targetMode;
    broadcastStudio({ type: 'ambientState', data: getAmbientStateSummary() });

    const startedAt = Date.now();
    const stepMs = 40;
    ambientState._timer = setInterval(() => {
      const p = Math.min(1, (Date.now() - startedAt) / fadeMs);
      const ease = p * p * (3 - 2 * p);
      for (const ch of chs) {
        const v = startVals[ch] + (endVals[ch] - startVals[ch]) * ease;
        bridge.setParam(`${ch}.mix`, v, { source: 'ambient' });
      }
      if (p >= 1) {
        clearInterval(ambientState._timer);
        ambientState._timer = null;
        ambientState.busy = false;
        const undoChanges = [];
        for (const ch of chs) {
          if (Math.abs(undoBefore[ch].mix - endVals[ch]) > 0.0005) {
            undoChanges.push({ key: `${ch}.mix`, before: undoBefore[ch].mix, after: endVals[ch], type: 'SETD' });
          }
          if (targetMode === 'muted') {
            bridge.setParam(`${ch}.mute`, 1, { source: 'ambient' });
            if (undoBefore[ch].mute !== 1) {
              undoChanges.push({ key: `${ch}.mute`, before: undoBefore[ch].mute, after: 1, type: 'SETD' });
            }
          }
        }
        ambientState.actualMuted = targetMode === 'muted';
        if (undoChanges.length > 0) {
          const lbl = targetMode === 'muted' ? 'Mute Suave' : targetMode === 'dim' ? 'Baixar Som Ambiente' : 'Restaurar Som Ambiente';
          undo.recordBatch(lbl, undoChanges);
        }
        broadcastStudio({ type: 'ambientState', data: getAmbientStateSummary() });
      }
    }, stepMs);

    return { ok: true, ambientState: getAmbientStateSummary(), fadeMs, dimDb };
  }

  function broadcastStudio(obj, { droppable = false } = {}) {
    const str = JSON.stringify(obj);
    for (const client of studioClients) {
      if (client.ws.closed) continue;
      const wl = client.ws.socket ? client.ws.socket.writableLength : 0;
      if (wl > 2 * 1024 * 1024) {
        try { client.ws.socket.destroy(); } catch {}
        continue;
      }
      if (droppable && wl > 64 * 1024) continue;
      client.ws.send(str);
    }
  }

  function getRemoteClientsSummary() {
    const map = new Map();
    const collect = (set) => {
      for (const c of set) {
        if (!c.isRemote || c.ws.closed) continue;
        const p = profiles.getProfile(c.profileId || 'admin');
        const key = `${p ? p.id : 'admin'}|${c.remoteIp || ''}`;
        if (!map.has(key)) {
          map.set(key, {
            profileId: p ? p.id : 'admin',
            profileName: p ? p.name : 'Admin',
            color: p ? p.color : '#29b6f6'
          });
        }
      }
    };
    collect(mixerClients);
    collect(studioClients);
    const clients = [...map.values()];
    return { count: clients.length, clients };
  }

  function broadcastRemoteClients() {
    broadcastStudio({ type: 'remoteClients', data: getRemoteClientsSummary() });
  }

  function getClientProfileId(req, urlObj) {
    return (
      req.headers['x-studio-profile'] ||
      urlObj.searchParams.get('profile') ||
      'admin'
    );
  }

  // ==================== EVENTOS DOS MOTORES ====================
  bridge.on('message', (payload, meta = {}) => {
    const now = Date.now();
    const isClientEcho = meta && meta.source === 'client' && meta.clientId;
    const isUpstream = meta && meta.source === 'upstream';
    const lines = isUpstream ? payload.split('\n') : null;

    for (const c of mixerClients) {
      if (c.ws.closed) continue;
      // Nunca ecoa o movimento de volta para o próprio cliente que arrastou o fader (corrige fader indo e voltando na internet!)
      if (isClientEcho && c.id === meta.clientId) continue;

      if (isUpstream && c.recentWrites && c.recentWrites.size > 0) {
        const kept = [];
        for (const ln of lines) {
          if (ln.startsWith('SETD^') || ln.startsWith('SETS^')) {
            const i1 = ln.indexOf('^', 5);
            if (i1 > 5) {
              const k = ln.slice(5, i1);
              const t = c.recentWrites.get(k);
              if (t && now - t < 900) continue;
            }
          }
          kept.push(ln);
        }
        if (kept.length > 0) c.ws.send('3:::' + kept.join('\n'));
        continue;
      }

      c.ws.send('3:::' + payload);
    }
  });

  bridge.on('direct', (payload, targetClientId) => {
    const frame = '3:::' + payload;
    for (const c of mixerClients) {
      if (!c.ws.closed && (!targetClientId || c.id === targetClientId)) {
        c.ws.send(frame);
      }
    }
  });

  bridge.on('vu', (vuLine) => {
    const now = Date.now();
    const frame = '3:::' + vuLine;
    const defThrottle = audioMath.clamp(finiteOr(store.getConfig().performance.vuThrottleMs, 45), 20, 500);

    for (const c of mixerClients) {
      if (c.ws.closed) continue;
      const wl = c.ws.socket ? c.ws.socket.writableLength : 0;
      if (wl > 2 * 1024 * 1024) {
        try { c.ws.socket.destroy(); } catch {}
        continue;
      }
      if (wl > 64 * 1024) continue;
      const throttle = Number.isFinite(c.vuThrottleMs) ? c.vuThrottleMs : defThrottle;
      if (now - c.lastVuSent >= throttle) {
        c.lastVuSent = now;
        c.ws.send(frame);
      }
    }
  });

  bridge.on('vuParsed', (vu) => {
    const now = Date.now();
    if (now - lastLiveHudEmit < 60) return;
    lastLiveHudEmit = now;

    const hudCfg = store.getConfig().liveHud;
    if (!hudCfg || !hudCfg.enabled || !vu || !vu.auxes) return;

    const auxL = vu.auxes[hudCfg.auxLeft] || { out: 0, db: -80, clip: false };
    const auxR = vu.auxes[hudCfg.auxRight] || { out: 0, db: -80, clip: false };
    const peakDb = Math.max(auxL.db, auxR.db);
    const isClip = auxL.out >= hudCfg.clipThreshold || auxR.out >= hudCfg.clipThreshold;

    if (peakDb < hudCfg.silenceThresholdDb) {
      if (liveSilenceStart === null) liveSilenceStart = now;
    } else {
      liveSilenceStart = null;
    }

    const silenceSecs = liveSilenceStart ? Math.floor((now - liveSilenceStart) / 1000) : 0;
    const isSilent = silenceSecs >= (hudCfg.silenceSeconds || 8);

    broadcastStudio(
      {
        type: 'liveHud',
        data: {
          left: Number(auxL.out.toFixed(3)),
          right: Number(auxR.out.toFixed(3)),
          leftDb: Number(auxL.db.toFixed(1)),
          rightDb: Number(auxR.db.toFixed(1)),
          clip: isClip,
          silent: isSilent,
          silenceSecs
        }
      },
      { droppable: true }
    );
  });

  bridge.on('rta', (rtaLine) => {
    const now = Date.now();
    const frame = '3:::' + rtaLine;
    const defThrottle = audioMath.clamp(finiteOr(store.getConfig().performance.rtaThrottleMs, 65), 25, 500);

    for (const c of mixerClients) {
      if (c.ws.closed) continue;
      if (!c.rtaEnabled) continue;
      const wl = c.ws.socket ? c.ws.socket.writableLength : 0;
      if (wl > 64 * 1024) continue;
      if (now - c.lastRtaSent >= defThrottle) {
        c.lastRtaSent = now;
        c.ws.send(frame);
      }
    }
  });

  bridge.on('status', (st) => {
    broadcastStudio({ type: 'status', data: st });
  });

  bridge.on('connected', ({ mode }) => {
    if (autoBackupTimer) {
      clearTimeout(autoBackupTimer);
      autoBackupTimer = null;
    }
    if (mode === 'live' && store.getConfig().connection.autoBackupOnLiveConnect) {
      autoBackupTimer = setTimeout(() => {
        autoBackupTimer = null;
        if (bridge.mode === 'live' && bridge.connected && bridge._liveKeysReceived > 50) {
          try {
            const b = store.saveBackup(bridge.getSnapshot(), 'auto-live');
            broadcastStudio({ type: 'backupCreated', data: b });
          } catch {}
        }
      }, 3500);
      if (typeof autoBackupTimer.unref === 'function') autoBackupTimer.unref();
    }
  });

  smartMutes.on('update', (groups) => broadcastStudio({ type: 'smartMutes', data: groups }));
  smartMutes.on('nativeUpdate', (groups) => broadcastStudio({ type: 'nativeMutes', data: groups }));
  ducking.on('update', (state) => broadcastStudio({ type: 'ducking', data: state }));
  ducking.on('telemetry', (t) => broadcastStudio({ type: 'duckingTelemetry', data: t }, { droppable: true }));
  presets.on('update', (list) => broadcastStudio({ type: 'presets', data: list }));
  undo.on('update', (summary) => broadcastStudio({ type: 'undo', data: summary }));
  profiles.on('update', (list) => broadcastStudio({ type: 'profiles', data: list }));
  tunnel.on('update', () => broadcastStudio({ type: 'remote', data: getRemoteSummary() }));

  // ==================== HTTP SERVER ====================
  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const pathname = decodeURIComponent(urlObj.pathname);

      // 0) Trava de Segurança para Acesso Remoto (via Cloudflare Tunnel / internet)
      const isPublicAsset =
        pathname === '/remote-login' ||
        pathname === '/api/remote/login' ||
        pathname === '/api/remote/logout' ||
        pathname === '/manifest.json' ||
        pathname === '/sw.js' ||
        pathname === '/studio/icon-192.png' ||
        pathname === '/studio/icon-512.png' ||
        pathname === '/favicon.ico';

      if (pathname === '/remote-login') {
        const nextUrl = urlObj.searchParams.get('next') || '/mixer.html';
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(renderRemoteLoginHtml(nextUrl));
        return;
      }

      if (isRemoteRequest(req) && !isPublicAsset && !isRemoteAuthenticated(req)) {
        if (pathname.startsWith('/api/') || pathname.startsWith('/socket.io/')) {
          sendJson(res, 401, { error: 'Autenticação remota necessária' });
          return;
        }
        const nextUrl = pathname + (urlObj.search || '');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(renderRemoteLoginHtml(nextUrl === '/' ? '/mixer.html' : nextUrl));
        return;
      }

      // 1) Socket.IO v0.9 Handshake
      if (pathname === '/socket.io/1/' || pathname === '/socket.io/1') {
        const sid = crypto.randomBytes(10).toString('hex');
        const verifiedProfileId = resolveVerifiedProfileId(req, urlObj);
        const rtaEnabled = urlObj.searchParams.get('rta') === '1'
          ? true
          : !store.getConfig().performance.filterRtaByDefault;
        const defVu = audioMath.clamp(finiteOr(store.getConfig().performance.vuThrottleMs, 45), 20, 500);
        const vuParam = urlObj.searchParams.get('vuMs');
        const vuThrottleMs = vuParam !== null
          ? audioMath.clamp(finiteOr(vuParam, defVu), 20, 500)
          : defVu;

        sessions.set(sid, {
          sid,
          profileId: verifiedProfileId || '__locked__',
          rtaEnabled,
          vuThrottleMs
        });
        // Limpa sessões órfãs após 60s se não conectarem
        setTimeout(() => {
          const s = sessions.get(sid);
          if (s && !s.attached) sessions.delete(sid);
        }, 60000).unref();

        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store'
        });
        res.end(`${sid}:15:15:websocket`);
        return;
      }

      // 2) API REST do Studio
      if (pathname.startsWith('/api/')) {
        await handleApi(req, res, pathname, urlObj);
        return;
      }

      // 3) Arquivos estáticos + Fallback img2x -> img1x
      const relPath = pathname === '/' ? '/index.html' : pathname;
      // Impede path traversal
      const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
      let fullPath = path.resolve(resolvedPublicDir, '.' + (safePath.startsWith(path.sep) || safePath.startsWith('/') ? safePath : '/' + safePath));

      if (fullPath !== resolvedPublicDir && !fullPath.startsWith(resolvedPublicDir + path.sep)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      const normSafePosix = safePath.replace(/\\/g, '/');

      // Fallback automático img2x -> img1x (garante zero 404 em telas Retina)
      if (!fs.existsSync(fullPath) && normSafePosix.startsWith('/img2x/')) {
        const fallback = path.resolve(resolvedPublicDir, '.' + normSafePosix.replace(/^\/img2x\//, '/img1x/'));
        if (fallback.startsWith(resolvedPublicDir + path.sep) && fs.existsSync(fallback)) fullPath = fallback;
      }

      // Em Modo Live, se algum asset de /img1x/ faltar localmente, busca da Ui24R com validação estrita e limite de 2MB
      if (!fs.existsSync(fullPath) && bridge.mode === 'live' && /^\/img1x\/[a-zA-Z0-9._/-]+$/.test(normSafePosix) && !normSafePosix.includes('..')) {
        const remoteUrl = `http://${bridge.mixerHost}:${bridge.mixerPort}${normSafePosix}`;
        await new Promise((resolve) => {
          let r;
          try {
            r = http.get(remoteUrl, { timeout: 3000 }, (up) => {
              if (up.statusCode === 200) {
                const chunks = [];
                let bytes = 0;
                let tooBig = false;
                up.on('data', (c) => {
                  bytes += c.length;
                  if (bytes > 2 * 1024 * 1024) {
                    tooBig = true;
                    up.destroy();
                    return;
                  }
                  chunks.push(c);
                });
                up.on('end', () => {
                  if (!tooBig && chunks.length > 0) {
                    try {
                      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
                      fs.writeFileSync(fullPath, Buffer.concat(chunks));
                    } catch {}
                  }
                  resolve();
                });
                up.on('error', () => resolve());
              } else {
                up.resume();
                resolve();
              }
            });
            r.on('error', () => resolve());
            r.on('timeout', () => { try { r.destroy(); } catch {} resolve(); });
          } catch {
            resolve();
          }
        });
      }

      if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found: ' + pathname);
        return;
      }

      const ext = path.extname(fullPath).toLowerCase();
      const mime = MIME_TYPES[ext] || 'application/octet-stream';
      const isStaticAsset = ['.png', '.woff', '.woff2', '.ttf', '.eot', '.gif'].includes(ext);

      const stream = fs.createReadStream(fullPath);
      stream.on('error', () => {
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Erro ao ler arquivo');
        } else {
          try { res.destroy(); } catch {}
        }
      });
      res.writeHead(200, {
        'Content-Type': mime,
        'Cache-Control': isStaticAsset ? 'public, max-age=604800' : 'no-cache'
      });
      stream.pipe(res);
    } catch (err) {
      if (!res.headersSent) {
        const status = err && err.httpStatus ? err.httpStatus : 500;
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: err.message }));
      }
    }
  });

  // ==================== API HANDLER ====================
  async function handleApi(req, res, pathname, urlObj) {
    const method = req.method.toUpperCase();
    const claimedProfileId = getClientProfileId(req, urlObj);
    const verifiedProfileId = resolveVerifiedProfileId(req, urlObj);
    const profileId = verifiedProfileId || '__locked__';

    const requirePerm = (feature, extra) => {
      if (!verifiedProfileId) {
        const claimed = profiles.getProfile(claimedProfileId);
        if (claimed && claimed.pin) {
          sendJson(res, 401, { error: 'PIN do perfil necessário para esta ação' });
          return false;
        }
        sendJson(res, 403, { error: 'Perfil inválido ou não autenticado' });
        return false;
      }
      if (!profiles.canUseFeature(verifiedProfileId, feature, extra)) {
        sendJson(res, 403, { error: 'Ação não permitida para este perfil' });
        return false;
      }
      return true;
    };

    const isAdminUser = () => {
      const p = verifiedProfileId ? profiles.getProfile(verifiedProfileId) : null;
      return Boolean(p && (p.isAdmin || (p.permissions && p.permissions.all)));
    };

    // Bootstrap completo para a UI do Studio
    if (method === 'GET' && pathname === '/api/bootstrap') {
      const cfgNow = store.getConfig();
      const activeProfile = profiles.getProfile(claimedProfileId) || profiles.getProfile('admin');
      const safeProfile = {
        ...activeProfile,
        hasPin: Boolean(activeProfile && activeProfile.pin),
        authenticated: Boolean(activeProfile && isProfileAuthorized(req, activeProfile.id))
      };
      delete safeProfile.pin;

      sendJson(res, 200, {
        status: bridge.getStatus(),
        network: { ips: getLocalIPs(), port: server.address() ? server.address().port : port },
        catalog: bridge.getChannelCatalog(),
        profile: safeProfile,
        profiles: profiles.listProfiles(),
        nativeMutes: smartMutes.getNativeState(),
        smartMutes: smartMutes.getGroups(),
        ducking: ducking.getState(),
        presets: presets.listPresets(),
        undo: undo.getSummary(),
        backups: store.listBackups(),
        performance: cfgNow.performance,
        liveHud: cfgNow.liveHud,
        safety: cfgNow.safety,
        ambientFade: cfgNow.ambientFade,
        ambientState: getAmbientStateSummary(),
        vipMic: cfgNow.vipMic,
        talkbackPtt: cfgNow.talkbackPtt,
        connection: cfgNow.connection,
        remote: getRemoteSummary(),
        remoteClients: getRemoteClientsSummary()
      });
      return;
    }

    // Exportar / Importar TODAS as configurações do Studio em 1 arquivo JSON
    if (method === 'GET' && pathname === '/api/studio/export') {
      if (!requirePerm('admin')) return;
      const cfgNow = store.getConfig();
      const exported = {
        exportedAt: new Date().toISOString(),
        format: 'ui24r-studio-export-v1',
        connection: cfgNow.connection,
        performance: cfgNow.performance,
        liveHud: cfgNow.liveHud,
        safety: cfgNow.safety,
        ambientFade: cfgNow.ambientFade,
        ambientState: getAmbientStateSummary(),
        vipMic: cfgNow.vipMic,
        talkbackPtt: cfgNow.talkbackPtt,
        nativeMuteTargets: cfgNow.nativeMuteTargets,
        smartMutes: cfgNow.smartMutes,
        ducking: cfgNow.ducking,
        nativeChannelPresets: cfgNow.nativeChannelPresets,
        mixPresets: cfgNow.mixPresets,
        presets: cfgNow.presets,
        profiles: cfgNow.profiles
      };
      const dateStr = new Date().toISOString().slice(0, 10);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="ui24r-studio-config-${dateStr}.json"`,
        'Cache-Control': 'no-store'
      });
      res.end(JSON.stringify(exported, null, 2));
      return;
    }

    if (method === 'POST' && pathname === '/api/studio/import') {
      if (!requirePerm('admin')) return;
      const body = await readJsonBody(req);
      if (!body || typeof body !== 'object' || (!body.profiles && !body.ducking && !body.nativeMuteTargets && !body.liveHud)) {
        sendJson(res, 400, { error: 'Arquivo de configuração do Ui24R Studio inválido' });
        return;
      }
      // Solta motores ativos antes de substituir a configuração
      ducking.releaseAllImmediate();
      smartMutes.clearAllActive();

      const cfgNow = store.getConfig();
      const mergedRaw = {
        ...cfgNow,
        connection: body.connection ? { ...cfgNow.connection, ...body.connection } : cfgNow.connection,
        performance: body.performance ? { ...cfgNow.performance, ...body.performance } : cfgNow.performance,
        liveHud: body.liveHud ? { ...cfgNow.liveHud, ...body.liveHud } : cfgNow.liveHud,
        safety: body.safety ? { ...cfgNow.safety, ...body.safety } : cfgNow.safety,
        ambientFade: body.ambientFade ? { ...cfgNow.ambientFade, ...body.ambientFade } : cfgNow.ambientFade,
        vipMic: body.vipMic ? { ...cfgNow.vipMic, ...body.vipMic } : cfgNow.vipMic,
        talkbackPtt: body.talkbackPtt ? { ...cfgNow.talkbackPtt, ...body.talkbackPtt } : cfgNow.talkbackPtt,
        nativeMuteTargets: body.nativeMuteTargets || cfgNow.nativeMuteTargets,
        smartMutes: Array.isArray(body.smartMutes) ? body.smartMutes : cfgNow.smartMutes,
        ducking: body.ducking ? { ...cfgNow.ducking, ...body.ducking } : cfgNow.ducking,
        nativeChannelPresets: body.nativeChannelPresets || cfgNow.nativeChannelPresets,
        mixPresets: body.mixPresets || cfgNow.mixPresets,
        presets: Array.isArray(body.presets) ? body.presets : cfgNow.presets,
        profiles: Array.isArray(body.profiles) && body.profiles.length > 0 ? body.profiles : cfgNow.profiles
      };
      store.data = store.normalizeConfig(mergedRaw);
      store.save();
      const nextCfg = store.getConfig();

      broadcastStudio({ type: 'profiles', data: profiles.listProfiles() });
      broadcastStudio({ type: 'nativeMutes', data: smartMutes.getNativeState() });
      broadcastStudio({ type: 'smartMutes', data: smartMutes.getGroups() });
      broadcastStudio({ type: 'ducking', data: ducking.getState() });
      broadcastStudio({ type: 'presets', data: presets.listPresets() });
      broadcastStudio({
        type: 'settings',
        data: { performance: nextCfg.performance, liveHud: nextCfg.liveHud, safety: nextCfg.safety, ambientFade: nextCfg.ambientFade, vipMic: nextCfg.vipMic, talkbackPtt: nextCfg.talkbackPtt }
      });
      sendJson(res, 200, { ok: true });
      return;
    }

    // Presets Contextuais da Mix (Main/PA e por Aux — funciona para Técnico e para Músicos no próprio Aux!)
    if (method === 'GET' && pathname === '/api/mix-presets') {
      const scope = urlObj.searchParams.get('scope') === 'aux' ? 'aux' : 'main';
      const auxIdx = Number(urlObj.searchParams.get('auxIdx') ?? 0);
      if (scope === 'aux') {
        if (!Number.isInteger(auxIdx) || auxIdx < 0 || auxIdx > 9) { sendJson(res, 400, { error: 'Aux inválido' }); return; }
        if (!requirePerm('auxPreset', { auxIdx })) return;
      } else if (!profiles.canUseFeature(profileId, 'presets') && !profiles.canUseFeature(profileId, 'mixLevels')) {
        sendJson(res, 403, { error: 'Ação não permitida para este perfil' });
        return;
      }
      const mp = store.getConfig().mixPresets || { main: [], aux: {} };
      const list = scope === 'aux' ? (mp.aux && mp.aux[String(auxIdx)]) || [] : mp.main || [];
      sendJson(res, 200, { scope, auxIdx: scope === 'aux' ? auxIdx : null, presets: list });
      return;
    }

    if (method === 'POST' && pathname === '/api/mix-presets/save') {
      const body = await readJsonBody(req);
      const scope = body.scope === 'aux' ? 'aux' : 'main';
      const auxIdx = Number(body.auxIdx ?? 0);
      const name = String(body.name || '').trim().slice(0, 48);
      if (!name) { sendJson(res, 400, { error: 'Digite um nome para o preset' }); return; }

      if (scope === 'aux') {
        if (!Number.isInteger(auxIdx) || auxIdx < 0 || auxIdx > 9) { sendJson(res, 400, { error: 'Aux inválido' }); return; }
        if (!requirePerm('auxPreset', { auxIdx })) return;
      } else if (!profiles.canUseFeature(profileId, 'presets') && !profiles.canUseFeature(profileId, 'mixLevels')) {
        sendJson(res, 403, { error: 'Ação não permitida para este perfil' });
        return;
      }

      const snap = bridge.getSnapshot().setd;
      const params = {};
      if (scope === 'aux') {
        const re = new RegExp(`^[ilpf]\\.\\d+\\.aux\\.${auxIdx}\\.(value|pan)$`);
        for (const [k, v] of Object.entries(snap)) {
          if (re.test(k)) params[k] = parseFloat(v);
        }
        const aMixKey = `a.${auxIdx}.mix`;
        if (snap[aMixKey] !== undefined) params[aMixKey] = parseFloat(snap[aMixKey]);
      } else {
        const re = /^(?:[ilpfs]\.\d+|v\.\d+)\.(mix|pan)$/;
        for (const [k, v] of Object.entries(snap)) {
          if (re.test(k)) params[k] = parseFloat(v);
        }
        if (snap['m.mix'] !== undefined) params['m.mix'] = parseFloat(snap['m.mix']);
      }

      const cfgNow = store.getConfig();
      if (!cfgNow.mixPresets) cfgNow.mixPresets = { main: [], aux: {} };
      if (!cfgNow.mixPresets.aux) cfgNow.mixPresets.aux = {};
      const bucket = scope === 'aux'
        ? (cfgNow.mixPresets.aux[String(auxIdx)] = cfgNow.mixPresets.aux[String(auxIdx)] || [])
        : (cfgNow.mixPresets.main = cfgNow.mixPresets.main || []);

      const existingIdx = bucket.findIndex((p) => p.name.toLowerCase() === name.toLowerCase());
      const entry = {
        id: existingIdx >= 0 ? bucket[existingIdx].id : `mp-${Date.now().toString(36)}`,
        name,
        savedAt: new Date().toISOString(),
        paramCount: Object.keys(params).length,
        params
      };
      if (existingIdx >= 0) bucket[existingIdx] = entry;
      else bucket.unshift(entry);

      store.save();
      sendJson(res, 200, { ok: true, preset: entry, presets: bucket });
      return;
    }

    if (method === 'POST' && pathname === '/api/mix-presets/load') {
      const body = await readJsonBody(req);
      const scope = body.scope === 'aux' ? 'aux' : 'main';
      const auxIdx = Number(body.auxIdx ?? 0);
      if (scope === 'aux') {
        if (!Number.isInteger(auxIdx) || auxIdx < 0 || auxIdx > 9) { sendJson(res, 400, { error: 'Aux inválido' }); return; }
        if (!requirePerm('auxPreset', { auxIdx })) return;
      } else if (!profiles.canUseFeature(profileId, 'presets') && !profiles.canUseFeature(profileId, 'mixLevels')) {
        sendJson(res, 403, { error: 'Ação não permitida para este perfil' });
        return;
      }

      const mp = store.getConfig().mixPresets || { main: [], aux: {} };
      const bucket = scope === 'aux' ? (mp.aux && mp.aux[String(auxIdx)]) || [] : mp.main || [];
      const found = bucket.find((p) => p.id === body.id);
      if (!found) { sendJson(res, 404, { error: 'Preset não encontrado' }); return; }

      const changes = [];
      for (const [k, val] of Object.entries(found.params || {})) {
        // Nunca sobrescreve mute/forceunmute, nem post/postproc ou master solo de Aux
        if (k.endsWith('.mute') || k.endsWith('.forceunmute')) continue;
        if (scope === 'aux' && (k.endsWith('.post') || k.endsWith('.postproc') || k === `a.${auxIdx}.solo`)) continue;
        const nextVal = Number(val);
        if (!Number.isFinite(nextVal)) continue;
        if (!profiles.checkMixerCommand(profileId, `SETD^${k}^${nextVal}`).allowed) continue;
        const before = bridge.getParam(k) ?? 0;
        if (Math.abs(before - nextVal) > 0.0001) {
          changes.push({ key: k, before, after: nextVal, type: 'SETD' });
          bridge.setParam(k, nextVal, { source: 'preset' });
        }
      }
      if (changes.length > 0) {
        undo.recordBatch(`Preset ${found.name}`, changes);
      }
      sendJson(res, 200, { ok: true, name: found.name, appliedParams: changes.length });
      return;
    }

    if (method === 'DELETE' && pathname === '/api/mix-presets') {
      const body = await readJsonBody(req);
      const scope = body.scope === 'aux' ? 'aux' : 'main';
      const auxIdx = Number(body.auxIdx ?? 0);
      if (scope === 'aux') {
        if (!Number.isInteger(auxIdx) || auxIdx < 0 || auxIdx > 9) { sendJson(res, 400, { error: 'Aux inválido' }); return; }
        if (!requirePerm('auxPreset', { auxIdx })) return;
      } else if (!profiles.canUseFeature(profileId, 'presets') && !profiles.canUseFeature(profileId, 'mixLevels')) {
        sendJson(res, 403, { error: 'Ação não permitida para este perfil' });
        return;
      }
      const cfgNow = store.getConfig();
      const mp = cfgNow.mixPresets || { main: [], aux: {} };
      if (scope === 'aux') {
        mp.aux[String(auxIdx)] = (mp.aux[String(auxIdx)] || []).filter((p) => p.id !== body.id);
        store.save();
        sendJson(res, 200, { ok: true, presets: mp.aux[String(auxIdx)] });
      } else {
        mp.main = (mp.main || []).filter((p) => p.id !== body.id);
        store.save();
        sendJson(res, 200, { ok: true, presets: mp.main });
      }
      return;
    }

    // Acesso Remoto (Tailscale Funnel — Link HTTPS 100% Fixo + Senha Obrigatória)
    if (method === 'GET' && pathname === '/api/remote/status') {
      const actualPort = server.address() ? server.address().port : port;
      await tunnel.refreshStatus(actualPort).catch(() => {});
      sendJson(res, 200, getRemoteSummary());
      return;
    }
    if (method === 'POST' && pathname === '/api/remote/login') {
      const rlKey = `remote:${getClientIp(req)}`;
      if (isRateLimited(rlKey)) {
        sendJson(res, 429, { ok: false, error: 'Muitas tentativas. Aguarde 1 minuto.' });
        return;
      }
      const body = await readJsonBody(req);
      const ra = store.getConfig().remoteAccess || {};
      const entered = String(body.password || '');
      if (!ra.password || !constantTimeStrEqual(entered, ra.password)) {
        recordAuthFailure(rlKey);
        await new Promise((r) => setTimeout(r, 450));
        sendJson(res, 401, { ok: false, error: 'Senha de acesso remoto incorreta' });
        return;
      }
      clearAuthFailures(rlKey);
      const token = computeRemoteAuthToken();
      const secureFlag = isHttpsRequest(req) ? '; Secure' : '';
      sendJson(
        res,
        200,
        { ok: true },
        {
          'Set-Cookie': `ui24r_remote_auth=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=43200${secureFlag}`
        }
      );
      return;
    }
    if (method === 'POST' && pathname === '/api/remote/logout') {
      const secureFlag = isHttpsRequest(req) ? '; Secure' : '';
      sendJson(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': `ui24r_remote_auth=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureFlag}` }
      );
      return;
    }
    if (method === 'POST' && pathname === '/api/remote/config') {
      if (!requirePerm('admin')) return;
      const body = await readJsonBody(req);
      const cfgNow = store.getConfig();
      if (!cfgNow.remoteAccess) cfgNow.remoteAccess = {};
      let passwordChanged = false;
      if (typeof body.password === 'string') {
        cfgNow.remoteAccess.password = body.password.trim().slice(0, 64);
        cfgNow.remoteAccess.sessionSecret = crypto.randomBytes(24).toString('hex');
        passwordChanged = true;
      }
      if (typeof body.requirePasswordRemote === 'boolean') {
        cfgNow.remoteAccess.requirePasswordRemote = body.requirePasswordRemote;
      }
      store.save();
      if (passwordChanged) {
        for (const c of mixerClients) { if (c.isRemote) { try { c.ws.close(); } catch {} } }
        for (const c of studioClients) { if (c.isRemote) { try { c.ws.close(); } catch {} } }
      }
      const summary = getRemoteSummary();
      broadcastStudio({ type: 'remote', data: summary });
      sendJson(res, 200, { ok: true, remote: summary });
      return;
    }
    if (method === 'POST' && pathname === '/api/remote/revoke') {
      if (!requirePerm('admin')) return;
      const cfgNow = store.getConfig();
      cfgNow.remoteAccess.sessionSecret = crypto.randomBytes(24).toString('hex');
      store.save();
      for (const c of mixerClients) {
        if (c.isRemote) {
          try { c.ws.close(); } catch {}
        }
      }
      for (const c of studioClients) {
        if (c.isRemote) {
          try { c.ws.close(); } catch {}
        }
      }
      const summary = getRemoteSummary();
      broadcastStudio({ type: 'remote', data: summary });
      sendJson(res, 200, { ok: true, remote: summary });
      return;
    }
    if (method === 'POST' && pathname === '/api/remote/start') {
      if (!requirePerm('admin')) return;
      const cfgNow = store.getConfig();
      const ra = cfgNow.remoteAccess || {};
      if (ra.requirePasswordRemote !== false && (!ra.password || ra.password.length < 4)) {
        sendJson(res, 400, { error: 'Defina uma senha de acesso remoto (mínimo 4 caracteres) antes de ativar o link!' });
        return;
      }
      const actualPort = server.address() ? server.address().port : port;
      try {
        await tunnel.start(actualPort);
        sendJson(res, 200, { ok: true, remote: getRemoteSummary() });
      } catch (err) {
        sendJson(res, 500, { error: err.message, remote: getRemoteSummary() });
      }
      return;
    }
    if (method === 'POST' && pathname === '/api/remote/stop') {
      if (!requirePerm('admin')) return;
      const actualPort = server.address() ? server.address().port : port;
      await tunnel.stop(actualPort).catch(() => {});
      sendJson(res, 200, { ok: true, remote: getRemoteSummary() });
      return;
    }

    // Status e Conexão (Live / Simulador)
    if (method === 'GET' && pathname === '/api/status') {
      sendJson(res, 200, bridge.getStatus());
      return;
    }

    if (method === 'POST' && pathname === '/api/connection') {
      if (!requirePerm('admin')) return;
      const body = await readJsonBody(req);
      const cfgNow = store.getConfig();
      if (body.mode) cfgNow.connection.mode = body.mode === 'live' ? 'live' : 'simulator';
      if (body.mixerHost !== undefined) {
        let hostStr = String(body.mixerHost || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
        let portOverride = null;
        if (hostStr.includes(':') && !hostStr.startsWith('[')) {
          const [hPart, pPart] = hostStr.split(':');
          hostStr = hPart.trim();
          const pNum = parseInt(pPart, 10);
          if (Number.isInteger(pNum) && pNum >= 1 && pNum <= 65535) portOverride = pNum;
        }
        if (!hostStr || /[\s/\\@#?]/.test(hostStr)) {
          sendJson(res, 400, { error: 'Endereço IP/Host da Ui24R inválido' });
          return;
        }
        cfgNow.connection.mixerHost = hostStr;
        if (portOverride !== null) cfgNow.connection.mixerPort = portOverride;
      }
      if (body.mixerPort !== undefined) {
        const pNum = parseInt(body.mixerPort, 10);
        if (!Number.isInteger(pNum) || pNum < 1 || pNum > 65535) {
          sendJson(res, 400, { error: 'Porta da Ui24R inválida (1..65535)' });
          return;
        }
        cfgNow.connection.mixerPort = pNum;
      }
      if (typeof body.autoBackupOnLiveConnect === 'boolean') {
        cfgNow.connection.autoBackupOnLiveConnect = body.autoBackupOnLiveConnect;
      }
      store.save();
      bridge.switchMode(cfgNow.connection);
      sendJson(res, 200, { ok: true, status: bridge.getStatus(), connection: cfgNow.connection });
      return;
    }

    // Simulador helpers (testar Talkback Ducking e Clip/Silêncio na Live em casa)
    if (method === 'POST' && pathname === '/api/simulator/talkback') {
      if (!requirePerm('admin')) return;
      const body = await readJsonBody(req);
      const triggers = store.getConfig().ducking.triggerChannels || [store.getConfig().ducking.triggerChannel || 'i.23'];
      bridge.setSimTalkback(!!body.active, body.channels || triggers);
      sendJson(res, 200, { ok: true, simTalkbackActive: bridge._simTalkbackActive });
      return;
    }

    if (method === 'POST' && pathname === '/api/simulator/live-test') {
      if (!requirePerm('admin')) return;
      const body = await readJsonBody(req);
      bridge.setSimLiveOverride(body.mode || null);
      sendJson(res, 200, { ok: true, simLiveOverride: bridge._simLiveOverride });
      return;
    }

    // Configurações de Performance, Live HUD e Segurança
    if (method === 'POST' && pathname === '/api/settings') {
      if (!requirePerm('admin')) return;
      const body = await readJsonBody(req);
      const cfgNow = store.getConfig();
      if (body.performance && typeof body.performance === 'object') {
        const nextPerf = { ...cfgNow.performance, ...body.performance };
        nextPerf.vuThrottleMs = audioMath.clamp(finiteOr(nextPerf.vuThrottleMs, 45), 20, 500);
        nextPerf.rtaThrottleMs = audioMath.clamp(finiteOr(nextPerf.rtaThrottleMs, 65), 25, 500);
        nextPerf.filterRtaByDefault = Boolean(nextPerf.filterRtaByDefault);
        cfgNow.performance = nextPerf;
      }
      if (body.liveHud && typeof body.liveHud === 'object') {
        const nextHud = { ...cfgNow.liveHud, ...body.liveHud };
        nextHud.enabled = Boolean(nextHud.enabled);
        nextHud.auxLeft = audioMath.clamp(Math.round(finiteOr(nextHud.auxLeft, 8)), 0, 9);
        nextHud.auxRight = audioMath.clamp(Math.round(finiteOr(nextHud.auxRight, 9)), 0, 9);
        nextHud.liveMixAux = audioMath.clamp(Math.round(finiteOr(nextHud.liveMixAux, 8)), 0, 9);
        nextHud.silenceThresholdDb = audioMath.clamp(finiteOr(nextHud.silenceThresholdDb, -55), -80, -10);
        nextHud.silenceSeconds = audioMath.clamp(Math.round(finiteOr(nextHud.silenceSeconds, 8)), 2, 120);
        nextHud.clipThreshold = audioMath.clamp(finiteOr(nextHud.clipThreshold, 0.98), 0.7, 1.05);
        cfgNow.liveHud = nextHud;
        liveSilenceStart = null;
      }
      if (body.safety && typeof body.safety === 'object') {
        const nextSafety = { ...cfgNow.safety, ...body.safety };
        if (Array.isArray(nextSafety.lockedAuxes)) {
          nextSafety.lockedAuxes = [...new Set(nextSafety.lockedAuxes.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n < 10))].sort((a, b) => a - b);
        } else {
          nextSafety.lockedAuxes = [];
        }
        cfgNow.safety = nextSafety;
      }
      if (body.ambientFade && typeof body.ambientFade === 'object') {
        const nextAmb = { ...cfgNow.ambientFade, ...body.ambientFade };
        if (Array.isArray(nextAmb.channels)) {
          nextAmb.channels = [...new Set(nextAmb.channels.map(String).filter((ch) => /^(?:i|l|p|s|f)\.\d+$/.test(ch)))];
        }
        nextAmb.dimDb = audioMath.clamp(finiteOr(nextAmb.dimDb, -15), -40, -3);
        nextAmb.fadeMs = audioMath.clamp(finiteOr(nextAmb.fadeMs, 2200), 400, 8000);
        cfgNow.ambientFade = nextAmb;
      }
      if (body.vipMic && typeof body.vipMic === 'object') {
        const nextVip = { ...cfgNow.vipMic, ...body.vipMic };
        if (typeof nextVip.channel !== 'string' || !/^(?:i|l|p)\.\d+$/.test(nextVip.channel)) nextVip.channel = 'i.8';
        nextVip.includeMaster = Boolean(nextVip.includeMaster);
        nextVip.auxes = Array.isArray(nextVip.auxes)
          ? [...new Set(nextVip.auxes.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n < 10))].sort((a, b) => a - b)
          : [];
        nextVip.stepDb = audioMath.clamp(finiteOr(nextVip.stepDb, 2), 0.5, 6);
        cfgNow.vipMic = nextVip;
      }
      if (body.talkbackPtt && typeof body.talkbackPtt === 'object') {
        const nextTb = { ...cfgNow.talkbackPtt, ...body.talkbackPtt };
        if (typeof nextTb.channel !== 'string' || !/^(?:i|l|p)\.\d+$/.test(nextTb.channel)) nextTb.channel = 'i.4';
        nextTb.auxes = Array.isArray(nextTb.auxes)
          ? [...new Set(nextTb.auxes.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n < 10))].sort((a, b) => a - b)
          : [];
        cfgNow.talkbackPtt = nextTb;
      }
      store.save();
      broadcastStudio({
        type: 'settings',
        data: { performance: cfgNow.performance, liveHud: cfgNow.liveHud, safety: cfgNow.safety, ambientFade: cfgNow.ambientFade, vipMic: cfgNow.vipMic, talkbackPtt: cfgNow.talkbackPtt }
      });
      sendJson(res, 200, { ok: true, performance: cfgNow.performance, liveHud: cfgNow.liveHud, safety: cfgNow.safety, ambientFade: cfgNow.ambientFade, vipMic: cfgNow.vipMic, talkbackPtt: cfgNow.talkbackPtt });
      return;
    }

    // Som Ambiente (BAIXAR SOM / MUTE SUAVE) executado centralmente no servidor (sincronizado entre todas as abas/celulares!)
    if (method === 'POST' && pathname === '/api/ambient-fade/action') {
      if (!requirePerm('mixLevels')) return;
      const body = await readJsonBody(req);
      const action = body && (body.mode || body.action);
      if (!['normal', 'dim', 'muted'].includes(action)) {
        sendJson(res, 400, { error: 'Modo inválido (use normal, dim ou muted)' });
        return;
      }
      const result = runServerAmbientFade(action);
      if (!result.ok) {
        sendJson(res, 400, result);
        return;
      }
      sendJson(res, 200, result);
      return;
    }

    // Acesso HTTP aos mesmos presets nativos da mesa (chm, chaux_X, ch) — usado pelo Painel Retrato sem sair da tela!
    const validNativePresetTypeRe = /^ch(?:m|aux(?:_[0-9])?)?$/;
    const checkNativePresetPerm = (pType) => {
      const mAux = /^chaux_(\d+)$/.exec(pType);
      if (mAux) return requirePerm('auxPreset', { auxIdx: Number(mAux[1]) });
      return requirePerm('presets');
    };
    if (method === 'GET' && pathname === '/api/native-presets') {
      const type = String(urlObj.searchParams.get('type') || 'chm');
      if (!validNativePresetTypeRe.test(type)) { sendJson(res, 400, { error: 'Tipo de preset inválido' }); return; }
      sendJson(res, 200, { ok: true, type, names: store.listNativePresets(type) });
      return;
    }
    if (method === 'GET' && pathname === '/api/native-presets/read') {
      const type = String(urlObj.searchParams.get('type') || 'chm');
      if (!validNativePresetTypeRe.test(type)) { sendJson(res, 400, { error: 'Tipo de preset inválido' }); return; }
      const name = String(urlObj.searchParams.get('name') || '');
      const data = store.readNativePreset(type, name);
      if (!data) { sendJson(res, 404, { error: 'Preset não encontrado' }); return; }
      sendJson(res, 200, { ok: true, type, name, data });
      return;
    }
    if (method === 'POST' && pathname === '/api/native-presets/save') {
      const body = await readJsonBody(req);
      const type = String((body && body.type) || 'chm');
      if (!validNativePresetTypeRe.test(type)) { sendJson(res, 400, { error: 'Tipo de preset inválido' }); return; }
      if (!checkNativePresetPerm(type)) return;
      const name = String((body && body.name) || '').trim();
      const data = body && body.data;
      if (!name || !data || typeof data !== 'object') {
        sendJson(res, 400, { error: 'Informe nome e dados válidos do preset' });
        return;
      }
      const names = store.writeNativePreset(type, name, data);
      const listFrame = `3:::PRESETLIST^${type}^${names.map((n) => 'u:' + n).join('^')}`;
      for (const mc of mixerClients) { if (!mc.ws.closed) mc.ws.send(listFrame); }
      sendJson(res, 200, { ok: true, type, names });
      return;
    }
    if (method === 'DELETE' && pathname === '/api/native-presets') {
      const type = String(urlObj.searchParams.get('type') || 'chm');
      if (!validNativePresetTypeRe.test(type)) { sendJson(res, 400, { error: 'Tipo de preset inválido' }); return; }
      if (!checkNativePresetPerm(type)) return;
      const name = String(urlObj.searchParams.get('name') || '');
      const names = store.deleteNativePreset(type, name);
      const listFrame = `3:::PRESETLIST^${type}^${names.map((n) => 'u:' + n).join('^')}`;
      for (const mc of mixerClients) { if (!mc.ws.closed) mc.ws.send(listFrame); }
      sendJson(res, 200, { ok: true, type, names });
      return;
    }

    // Native Mute Groups (6 grupos da tela MUTES e barra lateral azul!)
    if (method === 'GET' && pathname === '/api/native-mutes') {
      sendJson(res, 200, smartMutes.getNativeState());
      return;
    }
    if (method === 'POST' && pathname === '/api/native-mutes/clear-all') {
      if (!requirePerm('smartMutes')) return;
      smartMutes.clearAllActive();
      sendJson(res, 200, { ok: true, nativeMutes: smartMutes.getNativeState() });
      return;
    }
    if (method === 'POST' && pathname.startsWith('/api/native-mutes/') && pathname.endsWith('/targets')) {
      if (!requirePerm('smartMutes')) return;
      const idx = Number(pathname.split('/')[3]);
      const body = await readJsonBody(req);
      const nativeMutes = smartMutes.setNativeTargets(idx, body.targets || body);
      sendJson(res, 200, { ok: true, nativeMutes });
      return;
    }
    if (method === 'POST' && pathname.startsWith('/api/native-mutes/') && pathname.endsWith('/toggle')) {
      const idx = Number(pathname.split('/')[3]);
      if (!requirePerm('smartMutes')) return;
      const body = await readJsonBody(req);
      const nativeMutes = typeof body.active === 'boolean'
        ? smartMutes.setNativeActive(idx, body.active, body.channels || null)
        : smartMutes.toggleNative(idx, body.channels || null);
      sendJson(res, 200, { ok: true, nativeMutes });
      return;
    }

    // Smart Mute Groups
    if (method === 'GET' && pathname === '/api/smart-mutes') {
      sendJson(res, 200, smartMutes.getGroups());
      return;
    }
    if (method === 'POST' && pathname === '/api/smart-mutes') {
      if (!requirePerm('smartMutes')) return;
      const body = await readJsonBody(req);
      const groups = smartMutes.upsertGroup(body);
      sendJson(res, 200, { ok: true, groups });
      return;
    }
    if (method === 'POST' && pathname.startsWith('/api/smart-mutes/') && pathname.endsWith('/toggle')) {
      const id = pathname.split('/')[3];
      if (!requirePerm('smartMutes', { groupId: id })) return;
      const body = await readJsonBody(req);
      const groups = typeof body.active === 'boolean'
        ? smartMutes.setActive(id, body.active)
        : smartMutes.toggle(id);
      sendJson(res, 200, { ok: true, groups });
      return;
    }
    if (method === 'DELETE' && pathname.startsWith('/api/smart-mutes/')) {
      if (!requirePerm('smartMutes')) return;
      const id = pathname.split('/')[3];
      const groups = smartMutes.deleteGroup(id);
      sendJson(res, 200, { ok: true, groups });
      return;
    }

    // Talkback Ducking
    if (method === 'GET' && pathname === '/api/ducking') {
      sendJson(res, 200, ducking.getState());
      return;
    }
    if (method === 'POST' && pathname === '/api/ducking') {
      if (!requirePerm('ducking')) return;
      const body = await readJsonBody(req);
      if (!isAdminUser() && body.auxConfigs && typeof body.auxConfigs === 'object') {
        const p = profiles.getProfile(verifiedProfileId);
        const allowed = (p && p.permissions && p.permissions.allowedAuxes) || [];
        for (const k of Object.keys(body.auxConfigs)) {
          if (!allowed.includes(Number(k))) {
            sendJson(res, 403, { error: `Perfil sem permissão para configurar Ducking no AUX ${Number(k) + 1}` });
            return;
          }
        }
      }
      const state = ducking.updateConfig(body);
      sendJson(res, 200, { ok: true, ...state });
      return;
    }

    // Presets Locais de Canal / Mix
    if (method === 'GET' && pathname === '/api/presets') {
      sendJson(res, 200, presets.listPresets());
      return;
    }
    if (method === 'POST' && pathname === '/api/presets') {
      if (!requirePerm('presets')) return;
      const body = await readJsonBody(req);
      const preset = presets.savePreset(body);
      sendJson(res, 200, { ok: true, preset, presets: presets.listPresets() });
      return;
    }
    if (method === 'POST' && pathname.startsWith('/api/presets/') && pathname.endsWith('/load')) {
      if (!requirePerm('presets')) return;
      const id = pathname.split('/')[3];
      const body = await readJsonBody(req);
      if (!isAdminUser()) {
        const p = profiles.getProfile(verifiedProfileId);
        const perms = (p && p.permissions) || {};
        if (!perms.mixLevels && !perms.mixProc) {
          sendJson(res, 403, { error: 'Perfil sem permissão para carregar presets globais de canal' });
          return;
        }
      }
      const result = presets.loadPreset(id, body);
      sendJson(res, 200, { ok: true, ...result });
      return;
    }
    if (method === 'DELETE' && pathname.startsWith('/api/presets/')) {
      if (!requirePerm('presets')) return;
      const id = pathname.split('/')[3];
      const list = presets.deletePreset(id);
      sendJson(res, 200, { ok: true, presets: list });
      return;
    }

    // Cópia Rápida (Aux -> Aux, Master -> Aux, Canal -> Canal)
    if (method === 'POST' && pathname === '/api/copy/aux') {
      if (!requirePerm('copyTools')) return;
      const body = await readJsonBody(req);
      if (!isAdminUser()) {
        const p = profiles.getProfile(verifiedProfileId);
        const allowed = (p && p.permissions && p.permissions.allowedAuxes) || [];
        if (!allowed.includes(Number(body.dstAux))) {
          sendJson(res, 403, { error: 'Perfil sem permissão para copiar para este Aux' });
          return;
        }
      }
      const result = presets.copyAuxToAux(body.srcAux, body.dstAux, body);
      sendJson(res, 200, { ok: true, ...result });
      return;
    }
    if (method === 'POST' && pathname === '/api/copy/master-to-aux') {
      if (!requirePerm('copyTools')) return;
      const body = await readJsonBody(req);
      if (!isAdminUser()) {
        const p = profiles.getProfile(verifiedProfileId);
        const allowed = (p && p.permissions && p.permissions.allowedAuxes) || [];
        if (!allowed.includes(Number(body.dstAux))) {
          sendJson(res, 403, { error: 'Perfil sem permissão para copiar para este Aux' });
          return;
        }
      }
      const result = presets.copyMasterToAux(body.dstAux, body);
      sendJson(res, 200, { ok: true, ...result });
      return;
    }
    if (method === 'POST' && pathname === '/api/copy/channel') {
      if (!requirePerm('copyTools')) return;
      const body = await readJsonBody(req);
      if (!isAdminUser()) {
        const p = profiles.getProfile(verifiedProfileId);
        const perms = (p && p.permissions) || {};
        if (!perms.mixProc && !perms.mixLevels) {
          sendJson(res, 403, { error: 'Perfil sem permissão para copiar canais do PA' });
          return;
        }
      }
      const result = presets.copyChannelToChannel(body.srcChannel, body.dstChannel, body.sections);
      sendJson(res, 200, { ok: true, ...result });
      return;
    }

    // Undo / Redo (valida se o perfil tem permissão em todas as chaves do lote!)
    if (method === 'GET' && pathname === '/api/undo') {
      sendJson(res, 200, undo.getSummary());
      return;
    }
    if (method === 'POST' && pathname === '/api/undo') {
      if (!verifiedProfileId) { sendJson(res, 401, { error: 'Perfil não autenticado' }); return; }
      const top = undo.undoStack[undo.undoStack.length - 1];
      if (top && !isAdminUser()) {
        const okAll = top.changes.every((c) => profiles.checkMixerCommand(verifiedProfileId, `${c.type}^${c.key}^${c.before}`).allowed);
        if (!okAll) { sendJson(res, 403, { error: 'Perfil sem permissão para desfazer esta ação' }); return; }
      }
      const entry = undo.undo();
      sendJson(res, 200, { ok: !!entry, undone: entry ? entry.label : null, undo: undo.getSummary() });
      return;
    }
    if (method === 'POST' && pathname === '/api/redo') {
      if (!verifiedProfileId) { sendJson(res, 401, { error: 'Perfil não autenticado' }); return; }
      const top = undo.redoStack[undo.redoStack.length - 1];
      if (top && !isAdminUser()) {
        const okAll = top.changes.every((c) => profiles.checkMixerCommand(verifiedProfileId, `${c.type}^${c.key}^${c.after}`).allowed);
        if (!okAll) { sendJson(res, 403, { error: 'Perfil sem permissão para refazer esta ação' }); return; }
      }
      const entry = undo.redo();
      sendJson(res, 200, { ok: !!entry, redone: entry ? entry.label : null, undo: undo.getSummary() });
      return;
    }

    // Perfis de Usuário
    if (method === 'GET' && pathname === '/api/profiles') {
      sendJson(res, 200, profiles.listProfiles());
      return;
    }
    if (method === 'POST' && pathname === '/api/profiles/auth') {
      const rlKey = `prof:${getClientIp(req)}`;
      if (isRateLimited(rlKey)) {
        sendJson(res, 429, { ok: false, error: 'Muitas tentativas de PIN. Aguarde 1 minuto.' });
        return;
      }
      const body = await readJsonBody(req);
      const ok = profiles.verifyPin(body.profileId, body.pin);
      if (!ok) {
        recordAuthFailure(rlKey);
        sendJson(res, 401, { ok: false, error: 'PIN incorreto' });
        return;
      }
      clearAuthFailures(rlKey);
      const p = profiles.getProfile(body.profileId);
      const safe = { ...p, hasPin: Boolean(p.pin), authenticated: true };
      delete safe.pin;
      const extraHeaders = {};
      if (p.pin) {
        const tok = computeProfileAuthToken(p.id);
        const secureFlag = isHttpsRequest(req) ? '; Secure' : '';
        extraHeaders['Set-Cookie'] = `ui24r_profile_auth=${encodeURIComponent(`${p.id}:${tok}`)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=43200${secureFlag}`;
      }
      sendJson(res, 200, { ok: true, profile: safe }, extraHeaders);
      return;
    }
    if (method === 'POST' && pathname === '/api/profiles') {
      if (!requirePerm('admin')) return;
      const body = await readJsonBody(req);
      const list = profiles.upsertProfile(body);
      sendJson(res, 200, { ok: true, savedId: profiles.lastSavedId, profiles: list });
      return;
    }
    if (method === 'DELETE' && pathname.startsWith('/api/profiles/')) {
      if (!requirePerm('admin')) return;
      const id = pathname.split('/')[3];
      const list = profiles.deleteProfile(id);
      sendJson(res, 200, { ok: true, profiles: list });
      return;
    }

    // Backups em 1 clique
    if (method === 'GET' && pathname === '/api/backups') {
      if (!requirePerm('backups')) return;
      sendJson(res, 200, store.listBackups());
      return;
    }
    if (method === 'POST' && pathname === '/api/backups') {
      if (!requirePerm('backups')) return;
      const body = await readJsonBody(req);
      const info = store.saveBackup(bridge.getSnapshot(), body.label || 'manual');
      broadcastStudio({ type: 'backupCreated', data: info });
      sendJson(res, 200, { ok: true, backup: info, backups: store.listBackups() });
      return;
    }
    if (method === 'GET' && pathname.startsWith('/api/backups/') && pathname.endsWith('/download')) {
      if (!requirePerm('backups')) return;
      const filename = pathname.split('/')[3];
      const data = store.readBackup(filename);
      if (!data) {
        sendJson(res, 404, { error: 'Backup não encontrado' });
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${path.basename(filename)}"`
      });
      res.end(JSON.stringify(data, null, 2));
      return;
    }
    if (method === 'POST' && pathname.startsWith('/api/backups/') && pathname.endsWith('/restore')) {
      if (!requirePerm('backups')) return;
      const filename = pathname.split('/')[3];
      const data = store.readBackup(filename);
      if (!data) {
        sendJson(res, 404, { error: 'Backup não encontrado' });
        return;
      }
      const changes = [];
      for (const [k, rawVal] of Object.entries(data.setd || {})) {
        if (k.startsWith('var.') || k.startsWith('settings.')) continue;
        const val = parseFloat(rawVal);
        if (!Number.isFinite(val)) continue;
        const cur = bridge.getParam(k);
        if (cur !== val) {
          changes.push({ key: k, before: cur ?? 0, after: val, type: 'SETD' });
        }
      }
      for (const [k, val] of Object.entries(data.sets || {})) {
        if (k.startsWith('var.') || k.startsWith('settings.') || k === 'firmware' || k === 'model') continue;
        const cur = bridge.getParam(k);
        if (cur !== val) {
          changes.push({ key: k, before: cur ?? '', after: val, type: 'SETS' });
        }
      }
      // Em modo Live, aplica em lotes suaves (80 parâmetros a cada 25ms) para não afogar a CPU da Ui24R
      const batchSize = bridge.mode === 'live' ? 80 : changes.length || 1;
      for (let i = 0; i < changes.length; i += batchSize) {
        const slice = changes.slice(i, i + batchSize);
        for (const ch of slice) {
          bridge.setParam(ch.key, ch.after, { source: 'backup-restore' });
        }
        if (bridge.mode === 'live' && i + batchSize < changes.length) {
          await new Promise((r) => setTimeout(r, 25));
        }
      }
      if (changes.length > 0) {
        undo.recordBatch(`Restaurar Backup ${filename}`, changes);
      }
      sendJson(res, 200, { ok: true, restoredParams: changes.length });
      return;
    }
    if (method === 'DELETE' && pathname.startsWith('/api/backups/')) {
      if (!requirePerm('backups')) return;
      const filename = pathname.split('/')[3];
      store.deleteBackup(filename);
      const list = store.listBackups();
      broadcastStudio({ type: 'backups', data: list });
      sendJson(res, 200, { ok: true, backups: list });
      return;
    }

    sendJson(res, 404, { error: `Endpoint não encontrado: ${method} ${pathname}` });
  }

  // ==================== WEBSOCKET UPGRADE ====================
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    try {
      const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const pathname = urlObj.pathname;
      const remoteReq = isRemoteRequest(req);

      if (remoteReq && !isRemoteAuthenticated(req)) {
        try { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); } catch {}
        try { socket.destroy(); } catch {}
        return;
      }

      // A) Socket.IO v0.9 WebSocket do Mixer (/socket.io/1/websocket/<sid>)
      if (pathname.startsWith('/socket.io/1/websocket/')) {
        const sid = pathname.split('/').pop() || crypto.randomBytes(8).toString('hex');
        const ws = acceptWebSocket(req, socket, head);
        if (!ws) return;

        const existingSess = sessions.get(sid);
        const defVu = audioMath.clamp(finiteOr(store.getConfig().performance.vuThrottleMs, 45), 20, 500);
        const sess = existingSess || {
          sid,
          profileId: resolveVerifiedProfileId(req, urlObj) || '__locked__',
          rtaEnabled: !store.getConfig().performance.filterRtaByDefault,
          vuThrottleMs: defVu
        };
        sess.attached = true;

        const client = {
          id: `${sid}-${crypto.randomBytes(4).toString('hex')}`,
          sid,
          ws,
          isRemote: remoteReq,
          remoteIp: String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim(),
          profileId: sess.profileId,
          rtaEnabled: sess.rtaEnabled,
          vuThrottleMs: sess.vuThrottleMs,
          lastVuSent: 0,
          lastRtaSent: 0,
          lastRxAt: Date.now(),
          recentWrites: new Map(),
          hbTimer: null
        };
        mixerClients.add(client);
        if (remoteReq) broadcastRemoteClients();
        sess.mixerClient = client;
        sessions.set(sid, sess);

        // Handshake Socket.IO v0.9: '1::' conecta o cliente!
        ws.send('1::');

        // Envia estado inicial completo em lotes suaves para não travar o navegador
        const chunks = bridge.buildInitialSyncChunks(160);
        let chunkIdx = 0;
        const sendNextChunk = () => {
          if (ws.closed || chunkIdx >= chunks.length) return;
          ws.send('3:::' + chunks[chunkIdx++]);
          if (chunkIdx < chunks.length) setImmediate(sendNextChunk);
        };
        setImmediate(sendNextChunk);

        // Heartbeat Socket.IO v0.9
        client.hbTimer = setInterval(() => {
          if (!ws.closed) {
            ws.send('2::');
            ws.ping();
          }
        }, 10000);

        ws.on('pong', () => {
          client.lastRxAt = Date.now();
        });

        ws.on('message', (raw) => {
          client.lastRxAt = Date.now();
          if (raw === '2::') return; // heartbeat response
          if (raw === '0::') {
            ws.close();
            return;
          }
          if (!raw.startsWith('3:::')) return;
          const body = raw.slice(4);
          const lines = body.split(/\r?\n/);

          for (const line of lines) {
            if (!line) continue;

            // Comandos especiais injetados pelo Studio client para controle fino de sessão
            if (line.startsWith('STUDIO_RTA^')) {
              client.rtaEnabled = line === 'STUDIO_RTA^1';
              continue;
            }
            if (line.startsWith('STUDIO_VU_MS^')) {
              const ms = parseInt(line.slice(13), 10);
              if (!Number.isNaN(ms) && ms >= 20 && ms <= 500) client.vuThrottleMs = ms;
              continue;
            }
            if (line.startsWith('STUDIO_PROFILE^')) {
              const parts = line.split('^');
              const newProfileId = parts[1];
              const pin = parts[2] || '';
              if (profiles.verifyPin(newProfileId, pin)) {
                const targetProf = profiles.getProfile(newProfileId);
                if (targetProf) {
                  client.profileId = targetProf.id;
                  sess.profileId = targetProf.id;
                  if (client.isRemote) broadcastRemoteClients();
                }
              }
              continue;
            }

            // Enforcement REAL de perfil no servidor!
            const check = profiles.checkMixerCommand(client.profileId, line);
            if (!check.allowed) {
              if (line.startsWith('SETD^') || line.startsWith('SETS^')) {
                const idx1 = line.indexOf('^', 5);
                if (idx1 > 5) {
                  const key = line.slice(5, idx1);
                  const real = bridge.getRawParam(key);
                  if (real) {
                    ws.send(`3:::${real.type}^${key}^${real.raw}`);
                  }
                }
              }
              for (const sc of studioClients) {
                if (!sc.ws.closed && (sc.profileId === client.profileId || studioClients.size === 1)) {
                  sc.ws.send(JSON.stringify({ type: 'blocked', reason: check.reason }));
                }
              }
              continue;
            }

            // Enforcement da Trava Individual de Master de Aux (safety.lockedAuxes)
            if (line.startsWith('SETD^a.')) {
              const lockMatch = /^SETD\^a\.(\d+)\.(mix|mute|pan)\^/.exec(line);
              if (lockMatch) {
                const auxIdx = Number(lockMatch[1]);
                const locked = (store.getConfig().safety && store.getConfig().safety.lockedAuxes) || [];
                if (locked.includes(auxIdx)) {
                  const key = `a.${auxIdx}.${lockMatch[2]}`;
                  const real = bridge.getRawParam(key);
                  if (real) ws.send(`3:::${real.type}^${key}^${real.raw}`);
                  continue;
                }
              }
            }

            // ===== INTERCEPTAÇÃO NATIVA DE CHANNEL PRESETS (corrige bug da CPU da Ui24R!) =====
            if (
              line.startsWith('PRESETLIST^ch') ||
              line.startsWith('WRITEPRESET^ch') ||
              line.startsWith('READPRESET^ch') ||
              line.startsWith('DELETEPRESET^ch') ||
              line.startsWith('RENAMEPRESET^ch')
            ) {
              const parts = line.split('^');
              const cmd = parts[0];
              const pType = parts[1];
              if (/^ch(?:m|aux(?:_[0-9])?)?$/.test(pType)) {
                const broadcastList = (allClients = false) => {
                  const userItems = store.listNativePresets(pType).map((n) => 'u:' + n);
                  const frame = `3:::PRESETLIST^${pType}^${userItems.join('^')}`;
                  if (allClients) {
                    for (const mc of mixerClients) { if (!mc.ws.closed) mc.ws.send(frame); }
                  } else {
                    ws.send(frame);
                  }
                };
                if (cmd === 'PRESETLIST') {
                  broadcastList(false);
                  continue;
                }
                if (cmd === 'WRITEPRESET') {
                  const pName = parts[2] || '';
                  const jsonRaw = parts.slice(3).join('^');
                  try {
                    const parsed = JSON.parse(jsonRaw);
                    store.writeNativePreset(pType, pName, parsed);
                    broadcastList(true);
                    ws.send(`3:::MSG^Preset salvo no servidor: ${pName.replace(/^u:/, '')}`);
                  } catch {
                    ws.send('3:::MSG^Erro ao salvar preset');
                  }
                  continue;
                }
                if (cmd === 'READPRESET') {
                  const pName = parts[2] || '';
                  if (pName.startsWith('u:')) {
                    const data = store.readNativePreset(pType, pName);
                    if (data) {
                      ws.send(`3:::READPRESET^${pType}^${pName}^${JSON.stringify(data)}`);
                    } else {
                      ws.send('3:::MSG^Preset não encontrado');
                    }
                    continue;
                  }
                }
                if (cmd === 'DELETEPRESET') {
                  const pName = parts[2] || '';
                  store.deleteNativePreset(pType, pName);
                  broadcastList(true);
                  continue;
                }
                if (cmd === 'RENAMEPRESET') {
                  const oldName = parts[2] || '';
                  const newName = parts[3] || '';
                  store.renameNativePreset(pType, oldName, newName);
                  broadcastList(true);
                  continue;
                }
              }
            }

            // Registra no Undo e marca escrita recente (evita eco atrasado de fader em conexões remotas!)
            if (line.startsWith('SETD^') || line.startsWith('SETS^')) {
              const idx1 = line.indexOf('^', 5);
              if (idx1 > 5) {
                const type = line.startsWith('SETD^') ? 'SETD' : 'SETS';
                const key = line.slice(5, idx1);
                const rawVal = line.slice(idx1 + 1);
                const afterVal = type === 'SETD' ? parseFloat(rawVal) : rawVal;
                if (type === 'SETD' && !Number.isFinite(afterVal)) continue;
                const beforeRaw = bridge.getRawParam(key);
                const beforeVal = beforeRaw ? beforeRaw.value : type === 'SETD' ? 0 : '';
                client.recentWrites.set(key, Date.now());
                if (client.recentWrites.size > 200) {
                  const cutoff = Date.now() - 2000;
                  for (const [wk, wt] of client.recentWrites) {
                    if (wt < cutoff) client.recentWrites.delete(wk);
                  }
                }
                undo.recordClientChange(key, beforeVal, afterVal, type);
              }
            }

            bridge.sendCommand(line, { source: 'client', clientId: client.id });
          }
        });

        ws.on('error', () => {});

        ws.on('close', () => {
          if (client.hbTimer) clearInterval(client.hbTimer);
          mixerClients.delete(client);
          const curSess = sessions.get(sid);
          if (curSess && curSess.mixerClient === client) sessions.delete(sid);
          if (client.isRemote) broadcastRemoteClients();
        });
        return;
      }

      // B) Studio Control & Telemetry WebSocket (/studio-ws)
      if (pathname === '/studio-ws') {
        const ws = acceptWebSocket(req, socket, head);
        if (!ws) return;
        const client = {
          ws,
          isRemote: remoteReq,
          remoteIp: String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim(),
          profileId: resolveVerifiedProfileId(req, urlObj) || '__locked__',
          lastRxAt: Date.now()
        };
        studioClients.add(client);
        if (remoteReq) broadcastRemoteClients();

        ws.send(
          JSON.stringify({
            type: 'hello',
            status: bridge.getStatus(),
            nativeMutes: smartMutes.getNativeState(),
            smartMutes: smartMutes.getGroups(),
            ducking: ducking.getState(),
            ambientState: getAmbientStateSummary(),
            undo: undo.getSummary(),
            remote: getRemoteSummary(),
            remoteClients: getRemoteClientsSummary()
          })
        );

        ws.on('pong', () => {
          client.lastRxAt = Date.now();
        });

        ws.on('message', (raw) => {
          client.lastRxAt = Date.now();
          try {
            const msg = JSON.parse(raw);
            if (msg.type === 'ping') {
              ws.send(JSON.stringify({ type: 'pong', t: msg.t }));
              return;
            }
            if (msg.type === 'setProfile' && msg.profileId) {
              if (profiles.verifyPin(msg.profileId, msg.pin || '')) {
                const targetProf = profiles.getProfile(msg.profileId);
                if (targetProf) {
                  client.profileId = targetProf.id;
                  if (client.isRemote) broadcastRemoteClients();
                }
              }
            }
          } catch {}
        });

        ws.on('error', () => {});

        ws.on('close', () => {
          studioClients.delete(client);
          if (client.isRemote) broadcastRemoteClients();
        });
        return;
      }

      try { socket.write('HTTP/1.1 404 Not Found\r\n\r\n'); } catch {}
      try { socket.destroy(); } catch {}
    } catch {
      try { socket.destroy(); } catch {}
    }
  });

  // Watchdog de clientes WebSocket zumbis (evita vazamento de memória quando tablets saem do Wi-Fi)
  wsWatchdogTimer = setInterval(() => {
    const now = Date.now();
    for (const c of studioClients) {
      if (c.ws.closed) { studioClients.delete(c); continue; }
      if (now - c.lastRxAt > 45000) {
        try { c.ws.socket.destroy(); } catch {}
      } else {
        c.ws.ping();
      }
    }
    for (const c of mixerClients) {
      if (c.ws.closed) { mixerClients.delete(c); continue; }
      if (now - c.lastRxAt > 45000) {
        try { c.ws.socket.destroy(); } catch {}
      }
    }
  }, 15000);
  if (typeof wsWatchdogTimer.unref === 'function') wsWatchdogTimer.unref();

  return {
    server,
    store,
    bridge,
    undo,
    smartMutes,
    ducking,
    presets,
    profiles,
    tunnel,
    start() {
      return new Promise((resolve, reject) => {
        const onErr = (err) => {
          reject(err);
        };
        server.once('error', onErr);
        server.listen(port, host, () => {
          server.removeListener('error', onErr);
          bridge.start();
          ducking.start();
          const actualPort = server.address().port;
          tunnel.refreshStatus(actualPort).catch(() => {});
          resolve({
            port: actualPort,
            host,
            ips: getLocalIPs()
          });
        });
      });
    },
    stop() {
      if (autoBackupTimer) { clearTimeout(autoBackupTimer); autoBackupTimer = null; }
      if (wsWatchdogTimer) { clearInterval(wsWatchdogTimer); wsWatchdogTimer = null; }
      if (ambientState._timer) { clearInterval(ambientState._timer); ambientState._timer = null; }
      presets.stopAllFades();
      smartMutes.stop();
      ducking.stop();
      bridge.stop();
      for (const c of mixerClients) {
        if (c.hbTimer) clearInterval(c.hbTimer);
        try { c.ws.close(); } catch {}
      }
      for (const c of studioClients) {
        try { c.ws.close(); } catch {}
      }
      return new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve();
        };
        const forceTimer = setTimeout(finish, 1500);
        if (typeof forceTimer.unref === 'function') forceTimer.unref();
        server.close(finish);
        if (typeof server.closeAllConnections === 'function') {
          try { server.closeAllConnections(); } catch {}
        }
      });
    }
  };
}

if (require.main === module) {
  const studio = createStudioServer();
  studio.start().then(({ port, ips }) => {
    console.log('=======================================================');
    console.log('  Ui24R Studio - Servidor Local Ativo!');
    console.log('=======================================================');
    console.log(`  Modo atual : ${studio.bridge.mode.toUpperCase()} (${studio.bridge.statusMessage})`);
    console.log(`  Local (PC) : http://localhost:${port}/mixer.html`);
    for (const ip of ips) {
      console.log(`  Rede Wi-Fi : http://${ip}:${port}/mixer.html`);
    }
    console.log('-------------------------------------------------------');
    console.log('  Pressione Ctrl+C para encerrar.');
    console.log('=======================================================');
  }).catch((err) => {
    if (err && err.code === 'EADDRINUSE') {
      console.error(`[ERRO] A porta ${process.env.PORT || 8080} já está em uso! O Ui24R Studio provavelmente já está rodando em segundo plano.`);
    } else {
      console.error('[ERRO] Falha ao iniciar Ui24R Studio:', err ? err.message : err);
    }
    process.exit(1);
  });

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('\nEncerrando Ui24R Studio...');
    await studio.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createStudioServer };
