'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const audioMath = require('../lib/audio-math');
const { connectWebSocket } = require('../lib/ws-codec');
const { createStudioServer } = require('../server');

const ROOT = path.resolve(__dirname, '..');
const SIM_PATH = path.join(ROOT, 'data', 'sim-initial-state.json');

function httpRequest(port, method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: Object.assign(
          payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
          headers
        )
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const text = buf.toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch {}
          resolve({ status: res.statusCode, headers: res.headers, text, buf, json });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ==================== 1. AUDIO MATH & VU2 ====================
test('audio-math: curva dB exata da Ui24R e atenuação', () => {
  const db0 = audioMath.faderToDb(audioMath.ZERO_DB_POS);
  assert(Math.abs(db0) < 0.05, `Esperado ~0 dB em ZERO_DB_POS, obtido ${db0}`);

  const back = audioMath.dbToFader(-12);
  const backDb = audioMath.faderToDb(back);
  assert(Math.abs(backDb - -12) < 0.05, `Round-trip -12dB falhou: ${backDb}`);

  const att = audioMath.attenuateFaderDb(audioMath.ZERO_DB_POS, -12);
  const attDb = audioMath.faderToDb(att);
  assert(Math.abs(attDb - -12) < 0.05, `Atenuação -12dB falhou: ${attDb}`);

  assert.strictEqual(audioMath.attenuateFaderDb(0, -12), 0);
});

test('audio-math: parseVU2 e patchVU2 sobre frame real do HAR', () => {
  const sim = JSON.parse(fs.readFileSync(SIM_PATH, 'utf8'));
  assert(sim.vuSamples.length > 0, 'Deve haver amostras VU2 no sim-initial-state.json');

  const vu = audioMath.parseVU2(sim.vuSamples[0]);
  assert.strictEqual(vu.nIn, 24);
  assert.strictEqual(vu.nAux, 10);
  assert.strictEqual(vu.inputs.length, 24);
  assert.strictEqual(vu.auxes.length, 10);

  const patched = audioMath.patchVU2(sim.vuSamples[0], {
    inputOverrides: { 23: 0.9 },
    auxOverrides: { 8: 1.04, 9: 0.0 }
  });
  const vu2 = audioMath.parseVU2(patched);
  assert(vu2.inputs[23].pre > 0.85, 'Input 23 override não aplicado');
  assert.strictEqual(vu2.auxes[8].clip, true, 'Aux 9 deveria indicar clip');
  assert(vu2.auxes[9].out < 0.01, 'Aux 10 deveria estar em silêncio');
});

// ==================== 2. TESTES INTEGRADOS DO SERVIDOR E MOTORES ====================
test('servidor completo: assets, PWA, img2x fallback, Smart Mutes, Ducking, Presets, Cópia, Undo, Perfis e Backup', async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'ui24r-studio-test-'));
  const studio = createStudioServer({
    rootDir: ROOT,
    dataDir: tmpData,
    simStatePath: SIM_PATH,
    host: '127.0.0.1',
    port: 0,
    mode: 'simulator'
  });

  try {
    const { port } = await studio.start();
    assert(port > 0, 'Servidor deveria abrir porta válida');

    // A) Arquivos estáticos, PWA e fallback img2x -> img1x
    const rMixer = await httpRequest(port, 'GET', '/mixer.html');
    assert.strictEqual(rMixer.status, 200);
    assert(rMixer.text.includes('studio/studio.js'), 'mixer.html deve carregar studio.js');
    assert(rMixer.text.includes('manifest.json'), 'mixer.html deve referenciar manifest.json');

    const rMan = await httpRequest(port, 'GET', '/manifest.json');
    assert.strictEqual(rMan.status, 200);
    assert.strictEqual(rMan.json.display, 'fullscreen');

    const rImg2x = await httpRequest(port, 'GET', '/img2x/FADER-SILVER2.png');
    assert.strictEqual(rImg2x.status, 200, 'Fallback img2x -> img1x deve retornar 200');
    assert(rImg2x.buf.length > 500, 'Imagem PNG válida');

    const rBoot = await httpRequest(port, 'GET', '/api/bootstrap');
    assert.strictEqual(rBoot.status, 200);
    assert.strictEqual(rBoot.json.catalog.auxes.length, 10);
    assert(rBoot.json.status.setdCount > 5000, 'Estado inicial do HAR deve ter >5000 chaves SETD');

    // B) Smart Mute Groups Endereçáveis (Master + Aux 9/10 sem tocar Aux 1)
    studio.bridge.setParam('i.0.mute', 0);
    studio.bridge.setParam('i.0.aux.0.mute', 0);
    studio.bridge.setParam('i.0.aux.8.mute', 0);
    studio.bridge.setParam('i.0.aux.9.mute', 0);

    const sm1 = await httpRequest(port, 'POST', '/api/smart-mutes', {
      id: 'sm-test-1',
      name: 'Teste Live 1',
      channels: ['i.0', 'i.1'],
      targets: { master: true, auxes: [8, 9] }
    });
    assert.strictEqual(sm1.status, 200);

    const sm2 = await httpRequest(port, 'POST', '/api/smart-mutes', {
      id: 'sm-test-2',
      name: 'Teste Live 2',
      channels: ['i.0'],
      targets: { master: false, auxes: [8] }
    });
    assert.strictEqual(sm2.status, 200);

    await httpRequest(port, 'POST', '/api/smart-mutes/sm-test-1/toggle', { active: true });
    assert.strictEqual(studio.bridge.getParam('i.0.mute'), 1, 'Master deve mutar');
    assert.strictEqual(studio.bridge.getParam('i.0.aux.8.mute'), 1, 'Aux 9 deve mutar');
    assert.strictEqual(studio.bridge.getParam('i.0.aux.9.mute'), 1, 'Aux 10 deve mutar');
    assert.strictEqual(studio.bridge.getParam('i.0.aux.0.mute'), 0, 'Aux 1 NÃO deve mutar!');

    // Ativa grupo 2 sobreposto no Aux 9 e desativa grupo 1 -> Aux 9 deve CONTINUAR mutado!
    await httpRequest(port, 'POST', '/api/smart-mutes/sm-test-2/toggle', { active: true });
    await httpRequest(port, 'POST', '/api/smart-mutes/sm-test-1/toggle', { active: false });
    assert.strictEqual(studio.bridge.getParam('i.0.mute'), 0, 'Master deve restaurar');
    assert.strictEqual(studio.bridge.getParam('i.0.aux.9.mute'), 0, 'Aux 10 deve restaurar');
    assert.strictEqual(studio.bridge.getParam('i.0.aux.8.mute'), 1, 'Aux 9 deve continuar mutado pelo grupo 2!');

    // Desativa grupo 2 -> Aux 9 finalmente restaura!
    await httpRequest(port, 'POST', '/api/smart-mutes/sm-test-2/toggle', { active: false });
    assert.strictEqual(studio.bridge.getParam('i.0.aux.8.mute'), 0, 'Aux 9 deve restaurar após ambos desligarem');

    // Preset com mutes (canal já começa mutado em Master e Aux 9/10): ativar e desativar Mute Group DEVE desmutar!
    studio.bridge.setParam('i.0.mute', 1);
    studio.bridge.setParam('i.0.aux.8.mute', 1);
    studio.bridge.setParam('i.0.aux.9.mute', 1);
    await httpRequest(port, 'POST', '/api/smart-mutes/sm-test-1/toggle', { active: true });
    await httpRequest(port, 'POST', '/api/smart-mutes/sm-test-1/toggle', { active: false });
    assert.strictEqual(studio.bridge.getParam('i.0.mute'), 0, 'Master mutado por Preset deve desmutar ao desligar Mute Group');
    assert.strictEqual(studio.bridge.getParam('i.0.aux.8.mute'), 0, 'Aux 9 mutado por Preset deve desmutar ao desligar Mute Group');
    assert.strictEqual(studio.bridge.getParam('i.0.aux.9.mute'), 0, 'Aux 10 mutado por Preset deve desmutar ao desligar Mute Group');

    // C) Talkback Auto-Ducking por Aux (independente por via!)
    const baseAux8 = audioMath.ZERO_DB_POS;
    const baseAux9 = audioMath.ZERO_DB_POS;
    const baseAux0 = audioMath.ZERO_DB_POS;
    studio.bridge.setParam('i.0.aux.8.value', baseAux8);
    studio.bridge.setParam('i.0.aux.9.value', baseAux9);
    studio.bridge.setParam('i.0.aux.0.value', baseAux0);

    await httpRequest(port, 'POST', '/api/ducking', {
      enabled: true,
      triggerChannel: 'i.23',
      auxConfigs: {
        '0': { enabled: false, thresholdDb: -30, reductionDb: -12, attackMs: 40, holdMs: 100, releaseMs: 100, targetChannels: ['i.0'] },
        '8': { enabled: true, thresholdDb: -30, reductionDb: -12, attackMs: 40, holdMs: 80, releaseMs: 80, targetChannels: ['i.0', 'i.23'] },
        '9': { enabled: true, thresholdDb: -30, reductionDb: -6, attackMs: 40, holdMs: 80, releaseMs: 80, targetChannels: ['i.0'] }
      }
    });

    // Simula fala forte (-10 dB) via ticks determinísticos
    let now = Date.now();
    studio.ducking._lastTickAt = now;
    for (let k = 0; k < 5; k++) {
      now += 25;
      studio.ducking.tick(now, -10);
    }

    const ducked8Db = audioMath.faderToDb(studio.bridge.getParam('i.0.aux.8.value'));
    const ducked9Db = audioMath.faderToDb(studio.bridge.getParam('i.0.aux.9.value'));
    const untouched0Db = audioMath.faderToDb(studio.bridge.getParam('i.0.aux.0.value'));

    assert(Math.abs(ducked8Db - -12) < 0.6, `Aux 9 deveria estar em ~ -12dB, obtido ${ducked8Db}`);
    assert(Math.abs(ducked9Db - -6) < 0.6, `Aux 10 deveria estar em ~ -6dB, obtido ${ducked9Db}`);
    assert(Math.abs(untouched0Db) < 0.1, `Aux 1 (desabilitado) não deveria mexer: ${untouched0Db}`);

    // Simula silêncio (-70 dB) até completar Hold + Release -> deve restaurar 0 dB exato!
    for (let k = 0; k < 15; k++) {
      now += 30;
      studio.ducking.tick(now, -70);
    }
    const restored8 = studio.bridge.getParam('i.0.aux.8.value');
    const restored9 = studio.bridge.getParam('i.0.aux.9.value');
    assert(Math.abs(restored8 - baseAux8) < 0.002, `Aux 9 não restaurou: ${restored8} vs ${baseAux8}`);
    assert(Math.abs(restored9 - baseAux9) < 0.002, `Aux 10 não restaurou: ${restored9} vs ${baseAux9}`);

    // Desliga ducking para próximos testes
    await httpRequest(port, 'POST', '/api/ducking', { enabled: false });

    // D) Presets Locais de Canal (Volumes + Auxes + EQ, SEM alterar Mute!) — corrigindo bug da mesa!
    studio.bridge.setParam('i.2.mix', 0.72);
    studio.bridge.setParam('i.2.mute', 1);
    studio.bridge.setParam('i.2.aux.8.value', 0.64);
    studio.bridge.setParam('i.2.aux.8.mute', 1);
    studio.bridge.setParam('i.2.eq.b1.gain', 0.61);

    const savedPr = await httpRequest(port, 'POST', '/api/presets', {
      name: 'Voz Pastor Completa',
      scope: 'channel',
      channels: ['i.2'],
      sections: ['mix', 'auxes', 'eq']
    });
    assert.strictEqual(savedPr.status, 200);
    assert(savedPr.json.preset.paramCount > 10);
    assert(!('mute' in savedPr.json.preset.entries), 'Preset NÃO deve salvar mute do canal');
    assert(!('aux.8.mute' in savedPr.json.preset.entries), 'Preset NÃO deve salvar mute de aux');

    // Muda os valores e aplica o preset em outro canal (i.3) com mute=0
    studio.bridge.setParam('i.3.mix', 0.1);
    studio.bridge.setParam('i.3.mute', 0);
    studio.bridge.setParam('i.3.aux.8.value', 0.05);
    studio.bridge.setParam('i.3.aux.8.mute', 0);
    studio.bridge.setParam('i.3.eq.b1.gain', 0.5);

    const loadRes = await httpRequest(port, 'POST', `/api/presets/${savedPr.json.preset.id}/load`, {
      targetChannel: 'i.3',
      fadeMs: 0
    });
    assert.strictEqual(loadRes.status, 200);
    assert(Math.abs(studio.bridge.getParam('i.3.mix') - 0.72) < 0.001, 'Preset deve aplicar volume mix!');
    assert(Math.abs(studio.bridge.getParam('i.3.aux.8.value') - 0.64) < 0.001, 'Preset deve aplicar volume aux!');
    assert(Math.abs(studio.bridge.getParam('i.3.eq.b1.gain') - 0.61) < 0.001, 'Preset deve aplicar EQ!');
    assert.strictEqual(studio.bridge.getParam('i.3.mute'), 0, 'Preset NÃO deve alterar mute do canal!');
    assert.strictEqual(studio.bridge.getParam('i.3.aux.8.mute'), 0, 'Preset NÃO deve alterar mute do aux!');

    // Testa Undo do Preset (1 clique desfaz tudo!)
    const undoRes = await httpRequest(port, 'POST', '/api/undo');
    assert.strictEqual(undoRes.json.ok, true);
    assert(Math.abs(studio.bridge.getParam('i.3.mix') - 0.1) < 0.001, 'Undo deve restaurar mix anterior');

    // Redo reaplica
    const redoRes = await httpRequest(port, 'POST', '/api/redo');
    assert.strictEqual(redoRes.json.ok, true);
    assert(Math.abs(studio.bridge.getParam('i.3.mix') - 0.72) < 0.001, 'Redo deve reaplicar mix');

    // E) Cópia Rápida (Aux 9 -> Aux 10 e Canal -> Canal)
    studio.bridge.setParam('i.0.aux.8.value', 0.55);
    studio.bridge.setParam('i.0.aux.9.value', 0.11);
    const cpAux = await httpRequest(port, 'POST', '/api/copy/aux', { srcAux: 8, dstAux: 9 });
    assert.strictEqual(cpAux.status, 200);
    assert(Math.abs(studio.bridge.getParam('i.0.aux.9.value') - 0.55) < 0.001, 'Cópia Aux 9 -> Aux 10 falhou');

    // F) Perfis de Usuário + Enforcement real via WebSocket Socket.IO!
    const authBad = await httpRequest(port, 'POST', '/api/profiles/auth', { profileId: 'live', pin: '0000' });
    assert.strictEqual(authBad.status, 401, 'PIN incorreto deve retornar 401');
    const authOk = await httpRequest(port, 'POST', '/api/profiles/auth', { profileId: 'live', pin: '1234' });
    assert.strictEqual(authOk.status, 200, 'PIN correto deve retornar 200');

    // API bloqueada para músico
    const apiBlocked = await httpRequest(
      port,
      'POST',
      '/api/backups',
      { label: 'hack' },
      { 'x-studio-profile': 'musico-aux1' }
    );
    assert.strictEqual(apiBlocked.status, 403, 'Músico não deve criar backup');

    // Conecta WebSocket Socket.IO como musico-aux1 (só tem permissão no Aux 1 => index 0)
    const hs = await httpRequest(port, 'GET', '/socket.io/1/?profile=musico-aux1&rta=0');
    assert.strictEqual(hs.status, 200);
    const sid = hs.text.split(':')[0];
    const ws = await connectWebSocket(`ws://127.0.0.1:${port}/socket.io/1/websocket/${sid}`);

    const received = [];
    ws.on('message', (m) => received.push(m));
    await sleep(250);
    assert(received[0] === '1::', 'Primeiro frame Socket.IO deve ser 1::');
    assert(received.some((m) => m.includes('SETD^m.mix^')), 'Sync inicial deve entregar estado da mesa');

    // Músico tenta mexer no Master (PROIBIDO!), no PRE/POST do Aux 1 (PROIBIDO!) e no volume do Aux 1 (PERMITIDO!)
    const origMaster = studio.bridge.getParam('m.mix');
    studio.bridge.setParam('i.0.aux.0.value', 0.25);
    studio.bridge.setParam('i.0.aux.0.post', 0);
    received.length = 0;

    ws.send('3:::SETD^m.mix^0.05');
    ws.send('3:::SETD^i.0.aux.0.post^1');
    ws.send('3:::SETD^i.0.aux.0.value^0.68');
    await sleep(120);

    assert.strictEqual(studio.bridge.getParam('m.mix'), origMaster, 'Servidor DEVE bloquear músico no Master!');
    assert.strictEqual(studio.bridge.getParam('i.0.aux.0.post'), 0, 'Servidor DEVE bloquear PRE/POST no Aux do músico!');
    assert(Math.abs(studio.bridge.getParam('i.0.aux.0.value') - 0.68) < 0.001, 'Servidor DEVE permitir músico no Aux 1!');
    assert(
      received.some((m) => m.includes(`SETD^m.mix^`)),
      'Servidor deve devolver valor real do Master para reverter na tela do músico'
    );

    // Verifica filtro de RTA (com rta=0, não deve receber RTA^; após STUDIO_RTA^1, deve receber)
    const hadRtaBefore = received.some((m) => m.includes('RTA^'));
    assert.strictEqual(hadRtaBefore, false, 'Com filtro RTA ativo (rta=0), cliente não deve receber RTA^');
    ws.send('3:::STUDIO_RTA^1');
    await sleep(180);
    assert(received.some((m) => m.includes('RTA^')), 'Após STUDIO_RTA^1, cliente deve receber RTA^');

    ws.close();

    // G) Backup 1-Clique e Restore
    studio.bridge.setParam('i.5.mix', 0.81);
    const bkpRes = await httpRequest(port, 'POST', '/api/backups', { label: 'teste_auto' });
    assert.strictEqual(bkpRes.status, 200);
    const bkpFile = bkpRes.json.backup.filename;

    studio.bridge.setParam('i.5.mix', 0.12);
    const restRes = await httpRequest(port, 'POST', `/api/backups/${encodeURIComponent(bkpFile)}/restore`, {});
    assert.strictEqual(restRes.status, 200);
    assert(Math.abs(studio.bridge.getParam('i.5.mix') - 0.81) < 0.001, 'Restore de backup deve restaurar i.5.mix');

    // H) Fade suave real em Presets
    studio.bridge.setParam('i.4.mix', 0.76);
    const prFade = await httpRequest(port, 'POST', '/api/presets', {
      name: 'Fade Test',
      scope: 'channel',
      channels: ['i.4'],
      sections: ['mix']
    });
    studio.bridge.setParam('i.4.mix', 0.1);
    await httpRequest(port, 'POST', `/api/presets/${prFade.json.preset.id}/load`, {
      targetChannel: 'i.4',
      fadeMs: 120
    });
    await sleep(220);
    assert(Math.abs(studio.bridge.getParam('i.4.mix') - 0.76) < 0.01, 'Fade suave deve atingir o valor alvo');

    // I) Studio WS: Live HUD (Clip & Normal) + Talkback Simulado acionando Ducking em tempo real
    const sws = await connectWebSocket(`ws://127.0.0.1:${port}/studio-ws?profile=admin`);
    const studioEvents = [];
    sws.on('message', (raw) => {
      try { studioEvents.push(JSON.parse(raw)); } catch {}
    });
    await sleep(120);
    assert(studioEvents.some((e) => e.type === 'hello'), 'Studio WS deve enviar hello');

    await httpRequest(port, 'POST', '/api/simulator/live-test', { mode: 'clip' });
    await sleep(150);
    assert(
      studioEvents.some((e) => e.type === 'liveHud' && e.data && e.data.clip === true),
      'Live HUD deve detectar CLIP em tempo real'
    );
    await httpRequest(port, 'POST', '/api/simulator/live-test', { mode: null });

    // Liga Ducking + Talkback simulado no canal 23
    studio.bridge.setParam('i.0.aux.8.value', audioMath.ZERO_DB_POS);
    await httpRequest(port, 'POST', '/api/ducking', {
      enabled: true,
      triggerChannel: 'i.23',
      auxConfigs: {
        '8': { enabled: true, thresholdDb: -32, reductionDb: -12, attackMs: 40, holdMs: 200, releaseMs: 200, targetChannels: ['i.0'] }
      }
    });
    await httpRequest(port, 'POST', '/api/simulator/talkback', { active: true, channels: ['i.23'] });
    await sleep(250);
    assert(
      studioEvents.some((e) => e.type === 'duckingTelemetry' && e.data.auxStatus['8'].active === true),
      'Ducking deve reportar atuação em tempo real via Studio WS'
    );
    await httpRequest(port, 'POST', '/api/simulator/talkback', { active: false });
    await httpRequest(port, 'POST', '/api/ducking', { enabled: false });
    sws.close();

    // J) Integridade do public/mixer.html (zero corrupção HTTrack)
    assert(!rMixer.text.includes('loadImg("index.html"'), 'mixer.html não pode conter loadImg corrompido pelo HTTrack');
    assert(rMixer.text.includes('loadImg("TOPNAV-L.png")'), 'mixer.html deve conter assets originais intactos');
    assert(rMixer.text.includes('window.__STUDIO_SCALE__'), 'mixer.html deve conter resize() com escala editável');

    // K) Native Mute Groups (0..5) lendo mgmask da mesa + destinos customizados (Master + qualquer Aux)
    studio.bridge.setParam('i.1.mgmask', 1); // Canal i.1 pertence ao Mute Group 0 (bit 0)
    studio.bridge.setParam('i.1.mute', 0);
    studio.bridge.setParam('i.1.aux.0.mute', 0);
    studio.bridge.setParam('i.1.aux.8.mute', 0);
    studio.bridge.setParam('i.1.aux.9.mute', 0);

    await httpRequest(port, 'POST', '/api/native-mutes/0/targets', { targets: { master: true, auxes: [8, 9] } });
    await httpRequest(port, 'POST', '/api/native-mutes/0/toggle', { active: true });
    assert.strictEqual(studio.bridge.getParam('i.1.mute'), 1, 'MG 0 nativo deve mutar Master');
    assert.strictEqual(studio.bridge.getParam('i.1.aux.8.mute'), 1, 'MG 0 nativo deve mutar AUX 9');
    assert.strictEqual(studio.bridge.getParam('i.1.aux.9.mute'), 1, 'MG 0 nativo deve mutar AUX 10');
    assert.strictEqual(studio.bridge.getParam('i.1.aux.0.mute'), 0, 'MG 0 nativo NÃO deve mutar AUX 1');

    await httpRequest(port, 'POST', '/api/native-mutes/0/toggle', { active: false });
    assert.strictEqual(studio.bridge.getParam('i.1.mute'), 0, 'MG 0 desativado deve restaurar Master');
    assert.strictEqual(studio.bridge.getParam('i.1.aux.8.mute'), 0, 'MG 0 desativado deve restaurar AUX 9');

    // L) Native CHANNEL PRESETS via Socket.IO (WRITEPRESET / PRESETLIST / READPRESET / RENAMEPRESET / DELETEPRESET)
    const hsAdmin = await httpRequest(port, 'GET', '/socket.io/1/?profile=admin');
    const sidAdmin = hsAdmin.text.split(':')[0];
    const wsAdmin = await connectWebSocket(`ws://127.0.0.1:${port}/socket.io/1/websocket/${sidAdmin}`);
    const adminMsgs = [];
    wsAdmin.on('message', (m) => adminMsgs.push(m));
    await sleep(150);
    adminMsgs.length = 0;

    const auxPresetPayload = JSON.stringify({
      __presetKind: 'aux',
      __auxSends: { 'i.0': { value: 0.71, mute: 0 }, 'i.1': { value: 0.55, mute: 0 } },
      '.mix': 0.76
    });
    wsAdmin.send(`3:::WRITEPRESET^chaux^u:ViolaoCulto^${auxPresetPayload}`);
    await sleep(80);
    assert(adminMsgs.some((m) => m.includes('PRESETLIST^chaux^u:ViolaoCulto')), 'PRESETLIST deve listar preset salvo');

    adminMsgs.length = 0;
    wsAdmin.send('3:::READPRESET^chaux^u:ViolaoCulto');
    await sleep(80);
    const readMsg = adminMsgs.find((m) => m.includes('READPRESET^chaux^u:ViolaoCulto^'));
    assert(readMsg, 'READPRESET deve retornar o JSON salvo com __auxSends');
    assert(readMsg.includes('"value":0.71'), 'READPRESET deve preservar volumes de envio do Aux');

    wsAdmin.send('3:::RENAMEPRESET^chaux^u:ViolaoCulto^u:ViolaoDom');
    await sleep(60);
    assert(adminMsgs.some((m) => m.includes('PRESETLIST^chaux^u:ViolaoDom')), 'RENAMEPRESET deve renomear');

    wsAdmin.send('3:::DELETEPRESET^chaux^u:ViolaoDom');
    await sleep(60);
    assert(!studio.store.listNativePresets('chaux').includes('ViolaoDom'), 'DELETEPRESET deve excluir');
    wsAdmin.close();

    // M) Multi-Talkback Ducking: qualquer um dos 3 Talkbacks (i.4, i.12, i.17) dispara o ducking!
    studio.bridge.setParam('i.2.aux.8.value', audioMath.ZERO_DB_POS);
    await httpRequest(port, 'POST', '/api/ducking', {
      enabled: true,
      triggerChannels: ['i.4', 'i.12', 'i.17'],
      auxConfigs: {
        '8': { enabled: true, thresholdDb: -32, reductionDb: -12, attackMs: 30, holdMs: 100, releaseMs: 100, targetChannels: ['i.2'] }
      }
    });
    // Dispara falando APENAS no 3º talkback (i.17 = TALK FAVILLE)!
    await httpRequest(port, 'POST', '/api/simulator/talkback', { active: true, channels: ['i.17'] });
    await sleep(220);
    const dbAfterTalk3 = audioMath.faderToDb(studio.bridge.getParam('i.2.aux.8.value'));
    assert(dbAfterTalk3 < -8, `3º Talkback (i.17) deveria disparar ducking no Aux 9, obtido ${dbAfterTalk3} dB`);
    await httpRequest(port, 'POST', '/api/simulator/talkback', { active: false });
    await httpRequest(port, 'POST', '/api/ducking', { enabled: false });

    // N) Tradução PT-BR antes de initGUI, ordem de canais no perfil músico, nome customizado da Live e mgmask limpo
    assert(rMixer.text.includes('studio/lang-ptbr.js'), 'mixer.html deve carregar lang-ptbr.js');
    assert(
      rMixer.text.indexOf('window.__STUDIO_LANG_PTBR__') !== -1 &&
      rMixer.text.indexOf('window.__STUDIO_LANG_PTBR__') < rMixer.text.indexOf('function initGUI'),
      'Tradução PT-BR deve ser aplicada antes de initGUI()'
    );

    const rProfOrder = await httpRequest(port, 'POST', '/api/profiles', {
      id: 'musico-aux1',
      name: 'Músico Aux 1 (Violão)',
      color: '#66bb6a',
      permissions: {
        allowedAuxes: [0],
        visibleChannels: ['i.8', 'i.2', 'i.0']
      }
    });
    assert.strictEqual(rProfOrder.status, 200);
    assert.strictEqual(rProfOrder.json.savedId, 'musico-aux1');
    const countBefore = rProfOrder.json.profiles.length;
    const savedMus = rProfOrder.json.profiles.find((p) => p.id === 'musico-aux1');
    assert.deepStrictEqual(savedMus.permissions.visibleChannels, ['i.8', 'i.2', 'i.0'], 'visibleChannels deve preservar ordem exata');

    // Salvar novamente com nova ordem de canais (mesmo sem id, mesmo nome) deve atualizar o MESMO perfil e não duplicar!
    const rProfReorder = await httpRequest(port, 'POST', '/api/profiles', {
      name: 'Músico Aux 1 (Violão)',
      color: '#66bb6a',
      permissions: {
        allowedAuxes: [0],
        visibleChannels: ['i.2', 'i.8', 'i.0']
      }
    });
    assert.strictEqual(rProfReorder.status, 200);
    assert.strictEqual(rProfReorder.json.savedId, 'musico-aux1');
    assert.strictEqual(rProfReorder.json.profiles.length, countBefore, 'Não deve duplicar perfil ao salvar nova ordem');
    assert.deepStrictEqual(
      rProfReorder.json.profiles.find((p) => p.id === 'musico-aux1').permissions.visibleChannels,
      ['i.2', 'i.8', 'i.0']
    );

    const rSetLive = await httpRequest(port, 'POST', '/api/settings', {
      liveHud: { buttonName: 'LIVE YOUTUBE', liveMixAux: 9 }
    });
    assert.strictEqual(rSetLive.status, 200);
    assert.strictEqual(rSetLive.json.liveHud.buttonName, 'LIVE YOUTUBE');
    assert.strictEqual(rSetLive.json.liveHud.liveMixAux, 9);

    // Simula bit 0 de mgmask global preso na mesa; ativar e desativar MG 0 customizado deve limpar o bit global!
    studio.bridge.setParam('mgmask', 1);
    await httpRequest(port, 'POST', '/api/native-mutes/0/toggle', { active: true });
    assert.strictEqual((studio.bridge.getParam('mgmask') & 1), 0, 'Ativar MG customizado deve limpar bit global mgmask');
    await httpRequest(port, 'POST', '/api/native-mutes/0/toggle', { active: false });
    assert.strictEqual((studio.bridge.getParam('mgmask') & 1), 0, 'Desativar MG customizado deve manter bit global mgmask limpo');

    // O) Acesso Remoto (Cloudflare Tunnel + Trava de Senha obrigatória + Revogação)
    const rStartNoPw = await httpRequest(port, 'POST', '/api/remote/start', {});
    assert.strictEqual(rStartNoPw.status, 400, 'Não deve permitir ligar túnel sem senha remota');

    const rSetPw = await httpRequest(port, 'POST', '/api/remote/config', { password: 'igreja2026' });
    assert.strictEqual(rSetPw.status, 200);
    assert.strictEqual(rSetPw.json.remote.hasPassword, true);

    // Simula acesso vindo pela internet (Cloudflare header cf-ray) sem cookie -> bloqueado!
    const rRemoteApiBlocked = await httpRequest(port, 'GET', '/api/bootstrap', null, { 'cf-ray': 'test-cf-1' });
    assert.strictEqual(rRemoteApiBlocked.status, 401, 'API remota sem senha deve retornar 401');

    const rRemoteHtmlBlocked = await httpRequest(port, 'GET', '/mixer.html', null, { 'cf-ray': 'test-cf-1' });
    assert.strictEqual(rRemoteHtmlBlocked.status, 200);
    assert(rRemoteHtmlBlocked.text.includes('SENHA DE ACESSO REMOTO'), 'Página remota sem cookie deve exibir tela de login');

    // Login com senha errada -> 401; senha certa -> 200 + Set-Cookie
    const rBadLogin = await httpRequest(port, 'POST', '/api/remote/login', { password: 'errada' }, { 'cf-ray': 'test-cf-1' });
    assert.strictEqual(rBadLogin.status, 401);

    const rGoodLogin = await httpRequest(port, 'POST', '/api/remote/login', { password: 'igreja2026' }, { 'cf-ray': 'test-cf-1' });
    assert.strictEqual(rGoodLogin.status, 200);
    const setCookie = (rGoodLogin.headers['set-cookie'] || [])[0] || '';
    const authCookie = setCookie.split(';')[0];
    assert(authCookie.startsWith('ui24r_remote_auth='), 'Login remoto deve emitir cookie de sessão');

    // Agora acesso remoto autenticado funciona!
    const rRemoteApiOk = await httpRequest(port, 'GET', '/api/bootstrap', null, { 'cf-ray': 'test-cf-1', cookie: authCookie });
    assert.strictEqual(rRemoteApiOk.status, 200, 'API remota autenticada deve retornar 200');

    // Revogar sessões derruba o cookie antigo na hora!
    await httpRequest(port, 'POST', '/api/remote/revoke', {});
    const rAfterRevoke = await httpRequest(port, 'GET', '/api/bootstrap', null, { 'cf-ray': 'test-cf-1', cookie: authCookie });
    assert.strictEqual(rAfterRevoke.status, 401, 'Cookie revogado deve ser bloqueado imediatamente');

    // P) Anti-eco de fader: cliente que arrasta fader NÃO recebe eco do próprio SETD^ (evita fader indo e voltando na internet!), mas 2º cliente recebe!
    const hs1 = await httpRequest(port, 'GET', '/socket.io/1/?profile=admin');
    const hs2 = await httpRequest(port, 'GET', '/socket.io/1/?profile=admin');
    const ws1 = await connectWebSocket(`ws://127.0.0.1:${port}/socket.io/1/websocket/${hs1.text.split(':')[0]}`);
    const ws2 = await connectWebSocket(`ws://127.0.0.1:${port}/socket.io/1/websocket/${hs2.text.split(':')[0]}`);
    const m1 = [], m2 = [];
    ws1.on('message', (m) => m1.push(m));
    ws2.on('message', (m) => m2.push(m));
    await sleep(150);
    m1.length = 0;
    m2.length = 0;

    ws1.send('3:::SETD^i.0.mix^0.6789');
    await sleep(100);
    assert(!m1.some((m) => m.includes('SETD^i.0.mix^0.6789')), 'Remetente NÃO deve receber eco do próprio fader');
    assert(m2.some((m) => m.includes('SETD^i.0.mix^0.6789')), 'Outro cliente conectado DEVE receber a atualização do fader');
    ws1.close();
    ws2.close();

    // Q) Presets Contextuais (Main/PA + Aux isolado para Músico) + Export/Import do Studio + Ping/Pong
    studio.bridge.setParam('i.0.aux.0.value', 0.66);
    // Músico Aux 1 PODE salvar e carregar preset no Aux 1 (index 0)
    const rMusSave = await httpRequest(
      port, 'POST', '/api/mix-presets/save',
      { scope: 'aux', auxIdx: 0, name: 'Mix Violao Culto' },
      { 'x-studio-profile': 'musico-aux1' }
    );
    assert.strictEqual(rMusSave.status, 200, 'Músico Aux 1 deve poder salvar preset do próprio Aux');
    // Músico Aux 1 NÃO pode salvar preset no Aux 2 nem no Main!
    const rMusBlockedAux = await httpRequest(
      port, 'POST', '/api/mix-presets/save',
      { scope: 'aux', auxIdx: 1, name: 'Hack Aux2' },
      { 'x-studio-profile': 'musico-aux1' }
    );
    assert.strictEqual(rMusBlockedAux.status, 403, 'Músico Aux 1 NÃO pode salvar preset em outro Aux');
    const rMusBlockedMain = await httpRequest(
      port, 'POST', '/api/mix-presets/save',
      { scope: 'main', name: 'Hack Main' },
      { 'x-studio-profile': 'musico-aux1' }
    );
    assert.strictEqual(rMusBlockedMain.status, 403, 'Músico NÃO pode salvar preset no Main');

    studio.bridge.setParam('i.0.aux.0.value', 0.12);
    const rMusLoad = await httpRequest(
      port, 'POST', '/api/mix-presets/load',
      { scope: 'aux', auxIdx: 0, id: rMusSave.json.preset.id },
      { 'x-studio-profile': 'musico-aux1' }
    );
    assert.strictEqual(rMusLoad.status, 200);
    assert(Math.abs(studio.bridge.getParam('i.0.aux.0.value') - 0.66) < 0.001, 'Preset do Aux do músico deve restaurar volume');

    // Exportar e importar configuração completa do Studio
    const rExp = await httpRequest(port, 'GET', '/api/studio/export');
    assert.strictEqual(rExp.status, 200);
    assert.strictEqual(rExp.json.format, 'ui24r-studio-export-v1');
    const rImp = await httpRequest(port, 'POST', '/api/studio/import', rExp.json);
    assert.strictEqual(rImp.status, 200);
    assert.strictEqual(rImp.json.ok, true);

    // R) Presets nativos via Socket.IO (chm + chaux_0 para músico isolado!)
    const hsM = await httpRequest(port, 'GET', '/socket.io/1/?profile=musico-aux1');
    const wsM = await connectWebSocket(`ws://127.0.0.1:${port}/socket.io/1/websocket/${hsM.text.split(':')[0]}`);
    const mMsgs = [];
    wsM.on('message', (m) => mMsgs.push(m));
    await sleep(120);
    mMsgs.length = 0;

    wsM.send('3:::WRITEPRESET^chaux_0^u:ViolaoNativo^{"__presetKind":"aux","__auxSends":{"i.0":{"value":0.73}}}');
    wsM.send('3:::WRITEPRESET^chaux_1^u:HackAux2^{"__presetKind":"aux"}');
    wsM.send('3:::WRITEPRESET^chm^u:HackMain^{"__presetKind":"main"}');
    await sleep(100);
    assert(mMsgs.some((m) => m.includes('PRESETLIST^chaux_0^u:ViolaoNativo')), 'Músico Aux 1 deve salvar na tela nativa PRESET_MENU2 (chaux_0)');
    assert(!studio.store.listNativePresets('chaux_1').includes('HackAux2'), 'Músico Aux 1 NÃO deve salvar em chaux_1');
    assert(!studio.store.listNativePresets('chm').includes('HackMain'), 'Músico Aux 1 NÃO deve salvar em chm');
    wsM.close();

    // S) Trava independente por Aux (safety.lockedAuxes)
    const rLockSet = await httpRequest(port, 'POST', '/api/settings', {
      safety: { lockedAuxes: [8, 2, 8, 99, -1] }
    });
    assert.strictEqual(rLockSet.status, 200);
    assert.deepStrictEqual(rLockSet.json.safety.lockedAuxes, [2, 8], 'lockedAuxes deve sanitizar, remover duplicatas e ordenar');
    const rBootLock = await httpRequest(port, 'GET', '/api/bootstrap');
    assert.deepStrictEqual(rBootLock.json.safety.lockedAuxes, [2, 8], 'lockedAuxes deve persistir no bootstrap');

    // T) Som Ambiente centralizado no servidor (sincronizado entre todas as instâncias!)
    studio.bridge.setParam('p.0.mix', 0.75);
    studio.bridge.setParam('p.0.mute', 0);
    await httpRequest(port, 'POST', '/api/settings', {
      ambientFade: { channels: ['p.0'], dimDb: -15, fadeMs: 400 }
    });
    const rAmbDim = await httpRequest(port, 'POST', '/api/ambient-fade/action', { mode: 'dim' });
    assert.strictEqual(rAmbDim.status, 200);
    assert.strictEqual(rAmbDim.json.ambientState.mode, 'dim');
    await sleep(480);
    assert(studio.bridge.getParam('p.0.mix') < 0.65 && studio.bridge.getParam('p.0.mute') === 0, 'BAIXAR SOM deve reduzir volume sem mutar');
    const rAmbRest = await httpRequest(port, 'POST', '/api/ambient-fade/action', { mode: 'normal' });
    assert.strictEqual(rAmbRest.status, 200);
    await sleep(480);
    assert(Math.abs(studio.bridge.getParam('p.0.mix') - 0.75) < 0.01, 'Voltar ao normal deve restaurar volume original exato');

    // U) Hardening: proteção contra NaN, prototype pollution, open-redirect, permissões e trava server-side
    assert.strictEqual(audioMath.clamp(NaN, 0, 1), 0, 'clamp(NaN) nunca pode retornar NaN');
    assert.strictEqual(audioMath.dbToFader(NaN), 0, 'dbToFader(NaN) nunca pode disparar +10 dB (1.0)!');
    assert.strictEqual(audioMath.attenuateFaderDb(0.5, NaN), 0.5, 'attenuateFaderDb com delta NaN deve manter posição');
    assert.strictEqual(audioMath.vuNormToDb(NaN), -80, 'vuNormToDb(NaN) deve retornar -80');

    // Bridge rejeita NaN e remove quebra de linha em SETS
    studio.bridge.setParam('i.4.mix', 0.5);
    studio.bridge.setParam('i.4.mix', NaN);
    assert.strictEqual(studio.bridge.getParam('i.4.mix'), 0.5, 'Bridge deve rejeitar SETD NaN');
    studio.bridge.setParam('i.4.name', 'TESTE\nSETD^m.mix^1');
    assert(!String(studio.bridge.getParam('i.4.name')).includes('\n'), 'Bridge deve sanitizar quebras de linha em SETS');

    // Permissões em endpoints críticos e rejeição de JSON não-objeto / prototype pollution / XSS nextUrl
    const rMusSettings = await httpRequest(port, 'POST', '/api/settings', { safety: { protectMasterFader: false } }, { 'x-studio-profile': 'musico-aux1' });
    assert.strictEqual(rMusSettings.status, 403, 'Músico NÃO pode alterar /api/settings');
    const rMusAmb = await httpRequest(port, 'POST', '/api/ambient-fade/action', { mode: 'muted' }, { 'x-studio-profile': 'musico-aux1' });
    assert.strictEqual(rMusAmb.status, 403, 'Músico NÃO pode acionar Som Ambiente');
    const rProto = await httpRequest(port, 'GET', '/api/native-presets?type=__proto__');
    assert.strictEqual(rProto.status, 400, 'Tipo de preset __proto__ deve retornar 400');
    const rXss = await httpRequest(port, 'GET', '/remote-login?next=javascript:alert(1)');
    assert.strictEqual(rXss.status, 200);
    assert(rXss.text.includes('const nextUrl = "/mixer.html";'), 'nextUrl malicioso deve cair em /mixer.html');
    const rBadCopy = await httpRequest(port, 'POST', '/api/copy/aux', { srcAux: 8 });
    assert(rBadCopy.status >= 400, 'copy/aux sem dstAux válido deve falhar');

    // Trava server-side de lockedAuxes sobre WebSocket (Aux 8 está em lockedAuxes=[2,8])
    studio.bridge.setParam('a.8.mix', 0.6);
    const hsAdm = await httpRequest(port, 'GET', '/socket.io/1/?profile=admin');
    const wsAdm = await connectWebSocket(`ws://127.0.0.1:${port}/socket.io/1/websocket/${hsAdm.text.split(':')[0]}`);
    await sleep(100);
    wsAdm.send('3:::SETD^a.8.mix^0.99');
    await sleep(80);
    assert(Math.abs(studio.bridge.getParam('a.8.mix') - 0.6) < 0.001, 'Aux 9 travado em lockedAuxes deve bloquear escrita via WS');
    wsAdm.close();

    // Autenticação com cookie assinado para perfil com PIN
    await httpRequest(port, 'POST', '/api/profiles', {
      id: 'tech-pin',
      name: 'Técnico PIN',
      pin: '4321',
      permissions: { mixLevels: true, allowedAuxes: [0, 8] }
    });
    const rNoPin = await httpRequest(port, 'POST', '/api/ambient-fade/action', { mode: 'dim' }, { 'x-studio-profile': 'tech-pin' });
    assert.strictEqual(rNoPin.status, 401, 'Perfil com PIN sem autenticação deve retornar 401');
    const rAuthPin = await httpRequest(port, 'POST', '/api/profiles/auth', { profileId: 'tech-pin', pin: '4321' });
    assert.strictEqual(rAuthPin.status, 200);
    assert(String(rAuthPin.headers['set-cookie'] || '').includes('ui24r_profile_auth='), 'Auth com PIN deve emitir cookie assinado');

    // Ducking: imunidade contra eco atrasado da Ui24R física durante rampa de ataque
    const baseVal = audioMath.ZERO_DB_POS;
    studio.bridge.setParam('i.5.aux.8.value', baseVal);
    await httpRequest(port, 'POST', '/api/ducking', {
      enabled: true,
      triggerChannels: ['i.23'],
      auxConfigs: {
        '8': { enabled: true, thresholdDb: -30, reductionDb: -12, attackMs: 80, holdMs: 60, releaseMs: 60, targetChannels: ['i.5'] }
      }
    });
    let tDk = Date.now();
    studio.ducking._lastTickAt = tDk;
    tDk += 30; studio.ducking.tick(tDk, -10);
    const step1Val = studio.bridge.getParam('i.5.aux.8.value');
    tDk += 30; studio.ducking.tick(tDk, -10);
    // Simula eco atrasado do hardware devolvendo step1Val quando ducking já está no step2!
    studio.bridge._applyLineToState(`SETD^i.5.aux.8.value^${step1Val}`, { source: 'upstream' });
    for (let k = 0; k < 10; k++) { tDk += 30; studio.ducking.tick(tDk, -70); }
    assert(Math.abs(studio.bridge.getParam('i.5.aux.8.value') - baseVal) < 0.002, 'Eco atrasado da mesa real NÃO pode rebaixar baseValue do Ducking!');
    await httpRequest(port, 'POST', '/api/ducking', { enabled: false });

    // Recuperação automática de studio-config.json corrompido via .bak
    const { StudioStore } = require('../lib/store');
    studio.store.save();
    studio.store.save(); // garante .bak
    fs.writeFileSync(studio.store.configPath, '{CORROMPIDO', 'utf8');
    const recoveredStore = new StudioStore(tmpData);
    assert(recoveredStore.getConfig().profiles.some((p) => p.id === 'tech-pin'), 'StudioStore deve recuperar automaticamente do .bak se JSON corromper');
  } finally {
    await studio.stop();
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('qrcode.js: conformidade ISO/IEC 18004 na faixa de formato inferior esquerda', () => {
  const vm = require('vm');
  const qrSrc = fs.readFileSync(path.join(ROOT, 'public', 'studio', 'qrcode.js'), 'utf8');
  const sandbox = { window: {}, TextEncoder };
  vm.runInNewContext(qrSrc, sandbox);
  const qr = sandbox.window.__STUDIO_QR__;
  assert(qr && typeof qr.buildMatrix === 'function', 'qrcode.js deve expor buildMatrix()');
  const { size, matrix: modules } = qr.buildMatrix('https://igreja.tail1234.ts.net/mixer.html?profile=musico');
  assert(size >= 21);
  // Verifica correspondência ISO/IEC 18004: bits 14..8 em row 8 cols [0..5,7] === col 8 rows [size-1..size-7]
  const topLeftCols = [0, 1, 2, 3, 4, 5, 7];
  for (let i = 0; i < 7; i++) {
    assert.strictEqual(
      modules[size - 1 - i][8],
      modules[8][topLeftCols[i]],
      `Format bit ${14 - i} na faixa inferior esquerda deve coincidir com o topo esquerdo`
    );
  }
});

// ==================== RUNNER ====================
(async () => {
  let passed = 0;
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`  [PASS] ${t.name}`);
      passed++;
    } catch (err) {
      console.error(`  [FAIL] ${t.name}`);
      console.error(err);
      failed++;
    }
  }
  console.log(`\nResultado: ${passed} passaram, ${failed} falharam.`);
  process.exit(failed > 0 ? 1 : 0);
})();
