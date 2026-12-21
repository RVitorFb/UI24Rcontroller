'use strict';

/**
 * Bateria automatizada de validação do Ui24R Offline Mixer (Zero-Servidor)
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = __dirname;
const dsp = require('./app/dsp-engine.js');
const studioMath = require('../ui24r-studio/lib/audio-math.js');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('  [OK] ' + name);
  } catch (err) {
    console.error('  [FAIL] ' + name + ': ' + err.message);
    process.exitCode = 1;
  }
}

console.log('=== Testes do Ui24R Offline Mixer (Zero-Servidor) ===');

test('1. Curvas DSP exatas Ui24R (VtoLIN, VtoFREQ, VtoQ, VtoEQGAIN20, VtoTHRESH, VtoRATIO, VtoDYNOUTGAIN)', () => {
  // Fader 0 dB
  const lin0 = dsp.VtoLIN(dsp.ZERO_DB_POS);
  assert(Math.abs(lin0 - 1.0) < 0.002, '0 dB fader deve ser ~1.0 linear, obteve ' + lin0);
  assert.strictEqual(dsp.VtoLIN(0), 0, 'Fader em 0 deve ser mudo (0)');
  // Coincide 100% com audio-math.js do ui24r-studio
  for (const v of [0.1, 0.35, 0.5, 0.7647058823529421, 0.9, 1.0]) {
    assert(Math.abs(dsp.VtoLIN(v) - studioMath.faderToLinear(v)) < 1e-9, 'Divergência VtoLIN em ' + v);
  }

  // EQ Freq / Q / Gain
  assert(Math.abs(dsp.VtoFREQ(0) - 20) < 0.01);
  assert(Math.abs(dsp.VtoFREQ(0.5) - 664.08) < 1.0);
  assert(Math.abs(dsp.VtoQ(0) - 0.05) < 0.001);
  assert(Math.abs(dsp.VtoQ(1) - 15.0) < 0.01);
  assert.strictEqual(dsp.VtoEQGAIN20(0.5), 0);
  assert.strictEqual(dsp.VtoEQGAIN20(0), -20);
  assert.strictEqual(dsp.VtoEQGAIN20(1), 20);

  // Compressor
  assert(Math.abs(dsp.VtoDYNOUTGAIN(1 / 3) - 0) < 0.01, 'Makeup gain em 0.3333 deve ser 0 dB');
  assert(Math.abs(dsp.VtoRATIO(0.25) - 4) < 0.01, 'Ratio em 0.25 deve ser 4:1');
  assert(Math.abs(dsp.VtoTHRESH(0.9375) - 0) < 0.05, 'Threshold 0.9375 deve ser 0 dB');
  assert(dsp.VtoATTACK(0) === 1 && dsp.VtoATTACK(1) === 400);
  assert(dsp.VtoREL(0) === 10 && dsp.VtoREL(1) === 2000);
});

test('2. Codificação binária VU2^ (306 bytes) e decodificação round-trip + GR + Gate LED', () => {
  const vuLine = dsp.encodeVU2Frame({
    inputs: {
      0: { preDb: -12, postEqDb: -10, postFaderDb: -6, dynInDb: -10, dynOutDb: -14, compGrDb: -10, gateClosed: false },
      8: { preDb: -40, postEqDb: -60, postFaderDb: -80, dynInDb: -40, dynOutDb: -60, compGrDb: 0, gateClosed: true }
    },
    auxes: {
      8: { preDb: -8, outDb: -6, dynInDb: -8, dynOutDb: -6, compGrDb: 0 },
      9: { preDb: -9, outDb: -7, dynInDb: -9, dynOutDb: -7, compGrDb: 0 }
    },
    master: {
      L: { preDb: -4, outDb: -3, dynInDb: -4, dynOutDb: -3, compGrDb: -4 },
      R: { preDb: -5, outDb: -3.5, dynInDb: -5, dynOutDb: -3.5, compGrDb: -4 }
    }
  });

  assert(vuLine.startsWith('VU2^'));
  const raw = Buffer.from(vuLine.slice(4), 'base64');
  assert.strictEqual(raw.length, 306, 'Frame VU2^ deve ter exatamente 306 bytes');

  const parsed = studioMath.parseVU2(vuLine);
  assert(parsed !== null, 'parseVU2 deve decodificar perfeitamente');
  assert.strictEqual(parsed.nIn, 24);
  assert.strictEqual(parsed.nAux, 10);
  assert(parsed.inputs[0].postFader > 0.8 && parsed.inputs[0].postFader < 1.0, 'Input 0 postFader -6 dB');
  assert(parsed.auxes[8].out > 0.85, 'Aux 9 out -6 dB');
  assert(parsed.master.left > 0.9, 'Master L -3 dB');

  // Verifica byte comp/gate do canal 0 (-10 dB GR, gate aberto -> bit 0x80 = 1) e canal 8 (0 dB GR, gate fechado -> bit 0x80 = 0)
  const b0 = raw[8 + 5];
  assert.strictEqual(b0 & 0x80, 0x80, 'Canal 0 gate aberto deve ter bit 0x80 = 1 (sem X vermelho)');
  const a0 = (b0 & 127) << 1;
  const gr0 = (1 - dsp.VU_SCALE * (a0 | ((a0 >> 7) & 1))) * 2;
  assert(Math.abs(gr0 - 0.5) < 0.03, 'GR -10 dB deve decodificar como ~0.5, obteve ' + gr0);

  const b8 = raw[8 + 6 * 8 + 5];
  assert.strictEqual(b8 & 0x80, 0, 'Canal 8 gate fechado deve ter bit 0x80 = 0 (exibe X vermelho)');
  const a8 = (b8 & 127) << 1;
  const gr8 = (1 - dsp.VU_SCALE * (a8 | ((a8 >> 7) & 1))) * 2;
  assert(gr8 < 0.01, 'GR 0 dB deve decodificar como ~0, obteve ' + gr8);

  // Verifica bits exatos MUTEFX (22) vs MUTEALL (23)
  const eng = new dsp.Ui24ROfflineDSP();
  eng.state = { mgmask: (1 << 22), 'i.0.mute': 0, 'f.0.mute': 0 };
  assert.strictEqual(eng._isChannelMuted('i.0'), false, 'MUTAR FX (bit 22) NÃO pode mutar canais de entrada!');
  assert.strictEqual(eng._isChannelMuted('f.0'), true, 'MUTAR FX (bit 22) deve mutar FX!');
  eng.state.mgmask = (1 << 23);
  assert.strictEqual(eng._isChannelMuted('i.0'), true, 'MUTAR TUDO (bit 23) deve mutar canais de entrada!');
});

test('3. Codificação RTA^ (120 bandas logarítmicas 20 Hz - 20 kHz)', () => {
  const fft = new Float32Array(512).fill(-65);
  fft[25] = -18; // pico ~1 kHz
  const rtaLine = dsp.encodeRTAFrame(fft, 44100);
  assert(rtaLine.startsWith('RTA^'));
  const raw = Buffer.from(rtaLine.slice(4), 'base64');
  assert.strictEqual(raw.length, 120, 'RTA^ deve ter exatamente 120 bytes');
  let maxVal = 0;
  for (let i = 0; i < 120; i++) if (raw[i] > maxVal) maxVal = raw[i];
  assert(maxVal > 180, 'Pico de -18 dBFS deve gerar barra RTA visível (>180), obteve ' + maxVal);
});

test('4. Mapeamento inteligente + Patch automático de entradas compartilhadas (ex: IN-15 -> TONS, TONS 2 e PRATOS)', () => {
  const chNames = {
    'i.0': 'ARTICULADO',
    'i.1': 'BAIXO',
    'i.8': 'PASTOR',
    'i.14': 'TONS',
    'i.15': 'CAIXA',
    'i.16': 'BUMBO',
    'i.20': 'TONS 2',
    'i.21': 'PRATOS'
  };
  const stateMap = {
    'i.14.src': 'hw.14',
    'i.20.src': 'hw.14',
    'i.21.src': 'hw.14'
  };
  const files = ['01.wav', '09_Pastor.wav', '15_Tons.wav', 'CH16_Caixa.wav', 'Bumbo.wav', 'Baixo_DI.flac'];
  const mapped = dsp.autoMapFilenames(files, chNames, stateMap, {});
  const byFile = {};
  for (const m of mapped) byFile[m.fileName] = m;

  assert.strictEqual(byFile['01.wav'].channelId, 'i.0');
  assert.strictEqual(byFile['09_Pastor.wav'].channelId, 'i.8');
  assert.strictEqual(byFile['CH16_Caixa.wav'].channelId, 'i.15');
  assert.strictEqual(byFile['Bumbo.wav'].channelId, 'i.16');
  assert.strictEqual(byFile['Baixo_DI.flac'].channelId, 'i.1');
  assert.deepStrictEqual(byFile['15_Tons.wav'].targets, ['i.14', 'i.20', 'i.21'], 'IN-15 deve alimentar TONS, TONS 2 e PRATOS juntos!');

  // Carregamento incremental (2a vez): não sobrescreve canal já ocupado
  const secondBatch = dsp.autoMapFilenames(['15_Tons.wav'], chNames, stateMap, { 'i.14': true, 'i.20': true, 'i.21': true });
  assert.notStrictEqual(secondBatch[0].channelId, 'i.14', '2o carregamento não deve sobrescrever canal já ocupado');
});

test('5. Integridade zero-servidor do pacote ui24r-offline-mixer/', () => {
  const required = [
    'ui24r-offline.html',
    'ABRIR-MIXER-OFFLINE.vbs',
    'ABRIR-MIXER-OFFLINE.bat',
    'README.md',
    'js/initparams.js',
    'app/lang-ptbr.js',
    'app/initial-state.js',
    'app/dsp-engine.js',
    'app/offline-app.js',
    'app/offline-app.css',
    'app/icon-192.png',
    'img1x/UI_SPLASH_D.png',
    'fonts/umix_led/umix_led.woff'
  ];
  for (const rel of required) {
    assert(fs.existsSync(path.join(ROOT, rel)), 'Arquivo obrigatório ausente: ' + rel);
  }

  const html = fs.readFileSync(path.join(ROOT, 'ui24r-offline.html'), 'utf8');
  assert(html.includes('window.__UI24R_OFFLINE_CONNECT__'), 'Hook virtual Socket.IO presente');
  assert(html.includes('window.__OFFLINE_ON_GUI_READY__'), 'Hook GUI ready presente');
  assert(!html.includes('"file:"===document.location.protocol&&(fps=15)'), 'Execução file:// não deve limitar a interface a 15 FPS');
  assert(!html.includes('if("file:"===document.location.protocol&&a-lastUpdateTime<1E3/fps)return;'), 'Loop de UI não deve parar a atualização de controles no modo file://');
  assert(html.includes('var pendingTicks=tickLine.splice(0,tickLine.length)'), 'Loop da interface deve drenar as animações em lote');
  assert(!html.includes('tickLine.shift().tick(b)'), 'Loop da interface não deve deslocar a fila quadrática a cada animação');
  assert(html.includes('frameInterval=Number(window.__OFFLINE_FRAME_INTERVAL_MS__)||0;if(frameInterval&&a-lastUpdateTime<frameInterval)return'), 'Loop offline deve limitar todo o trabalho visual a 30 Hz');
  assert(html.includes('lastUpdateTime=Util.getTime();requestAnimationFrame(updater)'), 'Relógio inicial do loop deve usar a mesma base de performance.now()');
  const offlineAppSrc = fs.readFileSync(path.join(ROOT, 'app/offline-app.js'), 'utf8');
  assert(offlineAppSrc.includes("applyAbsoluteEntries(updates, 'Todos os Mutes Destravados', true)"), 'Destravar mutes deve preservar as alterações explícitas de mute');
  assert(offlineAppSrc.includes('settings.drawRate = Math.max(2, Number(settings.drawRate) || 2)'), 'Interface offline deve redesenhar no máximo a cada dois quadros do loop limitado');
  assert(offlineAppSrc.includes('window.__OFFLINE_FRAME_INTERVAL_MS__ = 1000 / 20'), 'Interface offline deve configurar o limite de 20 Hz');
  assert(offlineAppSrc.includes('settings.disableShadows = true') && offlineAppSrc.includes('settings.disableVUghost = true') && offlineAppSrc.includes('settings.disableVUpeak = true'), 'Interface offline deve desativar efeitos gráficos caros sem esconder o medidor principal');
  assert(offlineAppSrc.includes("'<div><strong>Velocidade:</strong> ' + escapeHtml(rateDetails) + '</div>'"), 'Diagnóstico deve exibir velocidades e desvio do relógio');
  assert(offlineAppSrc.includes("list.push('u:' + stripPresetPrefix(uKeys[ui]))"), 'PRESETLIST deve usar prefixo u: exigido pelo filtro USER da Ui24R');
  assert(offlineAppSrc.includes("list.push('f:' + fKeys[fi])"), 'PRESETLIST deve incluir presets Factory com prefixo f:');
  assert(offlineAppSrc.includes('STORAGE_SHOW_PRESETS_KEY'), 'Show presets importados/salvos devem persistir no localStorage');
  assert(offlineAppSrc.includes('function buildProcessingExportObject()'), 'Deve oferecer exportação filtrada somente de processamento');
  assert(offlineAppSrc.includes('odBtnSaveProc'), 'Barra inferior deve ter o botão SÓ PROC para exportação segura');
  const buildSrc = fs.readFileSync(path.join(ROOT, 'build-offline.js'), 'utf8');
  assert(buildSrc.includes("'offline-frame-scheduler'"), 'Build deve preservar a correção do agendador offline');
  assert(buildSrc.includes("'animation-clock-origin'"), 'Build deve preservar a base de tempo correta do loop');
  assert(html.includes('function checkConnection(){startLoading=1;}'), 'Bypass offline_check.txt presente');
  assert(!html.includes('xmlhttp.open("GET","offline_check.txt"'), 'Nenhum XHR de offline_check.txt restante');

  // Verifica que initial-state.js carrega e tem os canais da igreja
  const initSrc = fs.readFileSync(path.join(ROOT, 'app/initial-state.js'), 'utf8');
  assert(initSrc.startsWith('window.__UI24R_INITIAL_STATE__ = '), 'initial-state.js bem formado');
  const parsedInit = JSON.parse(initSrc.replace('window.__UI24R_INITIAL_STATE__ = ', '').replace(/;\s*$/, ''));
  assert(Object.keys(parsedInit.setd || {}).length > 500, 'Estado inicial tem >500 parâmetros numéricos');
  assert(Object.keys(parsedInit.sets || {}).length > 20, 'Estado inicial tem nomes/strings dos canais');

  // Verifica que studio-presets.js tem os 13 presets de canal do Reaper + 2 presets de show
  assert(fs.existsSync(path.join(ROOT, 'app/studio-presets.js')), 'app/studio-presets.js deve existir');
  assert(html.includes('app/studio-presets.js'), 'ui24r-offline.html deve carregar app/studio-presets.js');
  const prSrc = fs.readFileSync(path.join(ROOT, 'app/studio-presets.js'), 'utf8');
  const parsedPr = JSON.parse(prSrc.replace('window.__UI24R_STUDIO_PRESETS__ = ', '').replace(/;\s*$/, ''));
  assert(Object.keys((parsedPr.nativeChannelPresets && parsedPr.nativeChannelPresets.ch) || {}).length >= 13, 'Deve incluir os 13 presets de canal do Reaper');
  assert(Array.isArray(parsedPr.presets) && parsedPr.presets.length >= 2, 'Deve incluir os 2 presets completos de show do Studio');
});

test('6. Grafo DSP otimizado, saída de mídia de baixa latência e diagnoseSilence()', () => {
  const initSrc = fs.readFileSync(path.join(ROOT, 'app/initial-state.js'), 'utf8');
  const parsedInit = JSON.parse(initSrc.replace('window.__UI24R_INITIAL_STATE__ = ', '').replace(/;\s*$/, ''));
  const st = Object.assign({}, parsedInit.setd, parsedInit.sets);
  st.mgmask = 0;

  let nodeCount = 0;
  let audioContextOptions;
  function makeParam(v) {
    return {
      value: v,
      cancelScheduledValues() {},
      setValueAtTime(val) { this.value = val; },
      setTargetAtTime(val) { this.value = val; },
      linearRampToValueAtTime(val) { this.value = val; },
      exponentialRampToValueAtTime(val) { this.value = val; }
    };
  }
  function makeNode(type) {
    nodeCount++;
    return {
      id: nodeCount, type, conns: [],
      startCalls: 0, stopCalls: 0,
      gain: makeParam(1), pan: makeParam(0), delayTime: makeParam(0),
      playbackRate: makeParam(1),
      frequency: makeParam(1000), Q: makeParam(1), threshold: makeParam(-24),
      ratio: makeParam(1), attack: makeParam(0.01), release: makeParam(0.1), knee: makeParam(10),
      reduction: 0, fftSize: 512, frequencyBinCount: 256,
      connect(dst) { this.conns.push(dst); return dst; },
      disconnect(dst) { this.conns = dst ? this.conns.filter(x => x !== dst) : []; },
      start() { this.startCalls++; }, stop() { this.stopCalls++; }, getFloatTimeDomainData() {}, getFloatFrequencyData() {}
    };
  }
  global.window = {
    AudioContext: function (options) {
      audioContextOptions = options;
      this.sampleRate = options.sampleRate; this.currentTime = 0; this.state = 'running';
      this.baseLatency = 0.01; this.outputLatency = 0.02;
      this.destination = makeNode('destination');
      this.resume = () => Promise.resolve();
      this.createGain = () => makeNode('gain');
      this.createDynamicsCompressor = () => makeNode('comp');
      this.createAnalyser = () => makeNode('analyser');
      this.createChannelSplitter = () => makeNode('splitter');
      this.createChannelMerger = () => makeNode('merger');
      this.createBiquadFilter = () => makeNode('biquad');
      this.createStereoPanner = () => makeNode('panner');
      this.createDelay = () => makeNode('delay');
      this.createConvolver = () => makeNode('convolver');
      this.createOscillator = () => {
        const node = makeNode('osc');
        oscillatorNodes.push(node);
        return node;
      };
      this.createMediaStreamDestination = () => {
        const node = makeNode('media-destination');
        node.stream = {};
        return node;
      };
      this.createBuffer = (ch, len, sr) => ({ numberOfChannels: ch, length: len, sampleRate: sr, duration: len / sr, getChannelData: () => new Float32Array(len) });
      this.createBufferSource = () => makeNode('bufsrc');
    }
  };

  const oscillatorNodes = [];
  const outputAudioEl = {
    paused: true,
    style: {},
    playbackRate: 1,
    defaultPlaybackRate: 1,
    play() { this.paused = false; return Promise.resolve(); },
    setSinkId() { return Promise.resolve(); }
  };
  global.document = {
    createElement(tagName) {
      assert.strictEqual(tagName, 'audio');
      return outputAudioEl;
    },
    body: { appendChild() {} }
  };

  const eng = new dsp.Ui24ROfflineDSP();
  eng.loadState(st, true);
  eng.ensureAudioContext();
  clearInterval(eng._telemetryTimer);

  assert(nodeCount < 1900, 'Grafo otimizado deve usar menos de 1900 nós (obteve ' + nodeCount + ')');
  assert.strictEqual(audioContextOptions.latencyHint, 'interactive', 'Monitor deve priorizar baixa latência');
  assert.strictEqual(audioContextOptions.sampleRate, 48000, 'Áudio deve usar a taxa padrão do VoiceMeeter');
  assert.strictEqual(eng.master.fader.gain.value > 0.99, true, 'Master fader deve estar em ~1.0 (0 dB)');
  assert.strictEqual(eng.monitor.masterTapGain.gain.value, 1, 'Monitor deve estar conectado ao Master PA');
  assert.strictEqual(eng.monitor.outputMode, 'media-element', 'Monitor deve usar o pipeline de mídia do navegador');
  assert.strictEqual(eng.monitor.audioEl, outputAudioEl, 'O elemento de saída deve ser criado e conectado');
  assert.strictEqual(outputAudioEl.playbackRate, 1, 'Saída HTML deve manter velocidade normal');
  assert.strictEqual(outputAudioEl.defaultPlaybackRate, 1, 'Velocidade padrão da saída HTML deve ser normal');
  assert(eng.monitor.safetyLim.conns.includes(eng.monitor.mediaDest), 'Limitador deve alimentar o destino de mídia');
  assert(!eng.monitor.safetyLim.conns.includes(eng.ctx.destination), 'Com mídia disponível, o áudio não deve duplicar na saída direta');
  assert.strictEqual(eng.getAudioDiagnostics().baseLatencyMs, 10);
  assert.strictEqual(eng.getAudioDiagnostics().outputLatencyMs, 20);
  const oscillatorCountBeforeTest = oscillatorNodes.length;
  eng.playTestTone();
  const firstTestTone = oscillatorNodes[oscillatorCountBeforeTest];
  assert.strictEqual(oscillatorNodes.length, oscillatorCountBeforeTest + 1, 'O teste deve tocar uma nota simples, sem empilhar frequências');
  assert.strictEqual(firstTestTone.frequency.value, 440);
  eng.playTestTone();
  assert.strictEqual(oscillatorNodes.length, oscillatorCountBeforeTest + 2, 'Cada clique deve criar apenas um tom');
  assert(firstTestTone.stopCalls >= 2, 'O clique seguinte deve interromper o tom anterior');
  assert.strictEqual(eng.diagnoseSilence(), null, 'Sem mutes ativos, diagnoseSilence deve retornar null');
  eng.sources = [{ buffer: {}, duration: 10, targets: ['i.0'] }];
  eng._startNodesNow(0);
  const playbackDiagnostics = eng.getAudioDiagnostics();
  assert.strictEqual(playbackDiagnostics.sourcePlaybackRate, 1, 'Faixas devem iniciar em velocidade normal');
  assert.strictEqual(playbackDiagnostics.mediaPlaybackRate, 1, 'Diagnóstico deve detectar velocidade normal da saída');
  assert(Math.abs(playbackDiagnostics.contextClockDriftMs) < 10, 'Relógio Web Audio deve começar alinhado ao relógio real');
  // Testa motores FX dinâmicos (seguindo f.X.fxtype em tempo real)
  assert.strictEqual(eng.fxs[0].activeType, 0, 'FX 1 inicial deve ser Reverb (fxtype=0)');
  assert.strictEqual(eng.fxs[1].activeType, 0, 'FX 2 inicial deve ser Reverb (fxtype=0) conforme initial-state');
  assert(eng.fxs[1].extra.convolver, 'FX 2 com fxtype=0 deve montar ConvolverNode (Reverb)');
  assert.strictEqual(eng.fxs[2].activeType, 2, 'FX 3 inicial deve ser Chorus (fxtype=2)');
  assert.strictEqual(eng.fxs[3].activeType, 1, 'FX 4 inicial deve ser Delay (fxtype=1)');
  assert(eng.fxs[3].extra.delayL, 'FX 4 com fxtype=1 deve montar DelayNode (Delay)');
  eng.applyParam('f.1.fxtype', 1);
  assert.strictEqual(eng.fxs[1].activeType, 1, 'Trocar FX 2 para Delay deve mudar motor DSP para Delay');
  assert(eng.fxs[1].extra.delayL && !eng.fxs[1].extra.convolver, 'FX 2 trocado para Delay deve substituir Convolver por Delay');
  eng.applyParam('f.3.fxtype', 3);
  assert.strictEqual(eng.fxs[3].activeType, 3, 'Trocar FX 4 para Room deve mudar motor DSP para Room');
  assert(eng.fxs[3].extra.convolver && !eng.fxs[3].extra.delayL, 'FX 4 trocado para Room deve montar Convolver (Room)');
  eng.applyParam('f.1.fxtype', 0);
  eng.applyParam('f.3.fxtype', 1);

  // Testa Bypass Global A/B (desliga EQ/Comp/Gate/Delay/FX sem alterar state nem mutes/faders)
  eng.setGlobalBypass(true);
  assert.strictEqual(eng.globalBypass, true, 'Bypass global deve ativar');
  assert.strictEqual(eng.channels['i.0'].eq.wet.gain.value, 0, 'EQ wet deve zerar no bypass global');
  assert.strictEqual(eng.channels['i.0'].eq.dry.gain.value, 1, 'EQ dry deve abrir no bypass global');
  assert.strictEqual(eng.channels['i.0'].compWet._isConnected, false, 'Compressor deve desconectar no bypass global');
  assert.strictEqual(eng.fxs[0].fader.gain.value, 0, 'FX returns devem silenciar no bypass global');
  assert.strictEqual(eng.master.fader.gain.value > 0.99, true, 'Master fader deve permanecer intacto no bypass global');
  eng.setGlobalBypass(false);
  assert.strictEqual(eng.globalBypass, false, 'Bypass global deve desativar');
  assert.strictEqual(eng.channels['i.0'].eq.wet.gain.value, 1, 'EQ wet deve restaurar ao sair do bypass global');
  assert.strictEqual(eng.fxs[0].fader.gain.value > 0.5, true, 'FX return deve restaurar ao sair do bypass global');

  eng.stop();
  eng.state.mgmask = (1 << 23);
  assert(eng.diagnoseSilence().includes('MUTAR TUDO'), 'Deve detectar MUTE ALL ativo');
  eng.state.mgmask = 0;
  eng.setMonitorBus('live');
  assert(eng.diagnoseSilence().includes('AUX 9'), 'Deve avisar que AUX 9 (LIVE L) está mutado no estado inicial');
  delete global.document;
});

test('7. Agendador offline limita callbacks caros a 30 Hz e mantém redraws pendentes', () => {
  const html = fs.readFileSync(path.join(ROOT, 'ui24r-offline.html'), 'utf8');
  const updaterStart = html.indexOf('function updater(){');
  const updaterEnd = html.indexOf('\nvar Widget=Class.create', updaterStart);
  assert(updaterStart >= 0 && updaterEnd > updaterStart, 'Loop updater deve existir no HTML gerado');

  let now = 0;
  let pollCount = 0;
  let tickCount = 0;
  let updateCount = 0;
  const context = {
    window: { __OFFLINE_FRAME_INTERVAL_MS__: 1000 / 30 },
    requestAnimationFrame() {},
    Util: { getTime() { return now; } },
    lastUpdateTime: 0,
    networkPollTick() { pollCount++; },
    IS_STANDALONE: false,
    isLocal: false,
    fps: 60,
    tickLine: [{ tick() { tickCount++; } }],
    settings: { drawRate: 2 },
    uframe: 0,
    updateLine: [{ update() { updateCount++; } }],
    mWidgets: []
  };
  vm.runInNewContext(html.slice(updaterStart, updaterEnd), context);

  now = 16;
  context.updater();
  assert.strictEqual(pollCount, 0, 'Não deve executar trabalho antes do intervalo de 30 Hz');
  assert.strictEqual(tickCount, 0);

  now = 34;
  context.updater();
  assert.strictEqual(pollCount, 1);
  assert.strictEqual(tickCount, 1);
  assert.strictEqual(updateCount, 1);

  context.tickLine.push({ tick() { tickCount++; } });
  context.updateLine.push({ update() { updateCount++; } });
  now = 50;
  context.updater();
  assert.strictEqual(pollCount, 1, 'Callbacks intermediários devem retornar sem trabalho');

  now = 68;
  context.updater();
  assert.strictEqual(pollCount, 2);
  assert.strictEqual(tickCount, 2, 'Ticks acumulados devem ser processados no próximo quadro permitido');
  assert.strictEqual(updateCount, 1, 'Redraws pendentes devem respeitar drawRate sem serem perdidos');

  context.tickLine.push({ tick() { tickCount++; } });
  now = 102;
  context.updater();
  assert.strictEqual(pollCount, 3);
  assert.strictEqual(tickCount, 3);
  assert.strictEqual(updateCount, 2);
});

console.log('\nResultado: ' + passed + '/7 testes passaram.');
