/**
 * Ui24R Offline Mixer — Virtual Socket Shim + IndexedDB Audio Persistence + Studio/Reaper Presets + Transport Bar
 * 100% Zero-Servidor (roda direto em file:// no Edge/Chrome --app ou navegador comum).
 */
(function () {
  'use strict';

  var STORAGE_STATE_KEY = 'UI24R_OFFLINE_STATE_V1';
  var STORAGE_PRESETS_KEY = 'UI24R_OFFLINE_PRESETS_V1';
  var STORAGE_SCALE_KEY = 'UI24R_OFFLINE_SCALE_V1';
  var STORAGE_MON_KEY = 'UI24R_OFFLINE_MON_V1';

  var IDB_NAME = 'UI24R_OFFLINE_AUDIO_DB_V1';
  var IDB_STORE = 'tracks';

  var dspLib = window.Ui24ROfflineDSP;
  var dsp = new dspLib.Ui24ROfflineDSP();

  var stateSetd = {};
  var stateSets = {};
  var stateLists = {
    shows: ['Default'],
    snapshots: { Default: ['Mix Igreja (Offline)'] },
    cues: { Default: [] }
  };
  var userPresets = {};   // type ('ch', 'chm', 'chaux', etc.) -> { name: payload }
  var showPresets = [];   // [{ id, name, scope, paramCount, entries }]
  var receiveFn = null;
  var guiIsReady = false;
  var autosaveTimer = null;
  var uiTicker = null;
  var audioDiagTicker = null;
  var idbAvailable = true;

  // ---- IndexedDB Helper (persiste WAV/MP3/FLAC entre reinicializações!) ----
  function openAudioDB() {
    return new Promise(function (resolve, reject) {
      if (typeof indexedDB === 'undefined') {
        idbAvailable = false;
        return reject(new Error('IndexedDB indisponível'));
      }
      try {
        var req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = function (e) {
          var db = e.target.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE, { keyPath: 'id' });
          }
        };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () {
          idbAvailable = false;
          reject(req.error || new Error('Erro ao abrir IndexedDB'));
        };
      } catch (err) {
        idbAvailable = false;
        reject(err);
      }
    });
  }

  async function idbSaveTrack(record) {
    if (!idbAvailable) return;
    try {
      var db = await openAudioDB();
      await new Promise(function (resolve, reject) {
        var tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(record);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    } catch (e) {}
  }

  async function idbUpdateTargets(id, targets) {
    if (!idbAvailable) return;
    try {
      var db = await openAudioDB();
      await new Promise(function (resolve, reject) {
        var tx = db.transaction(IDB_STORE, 'readwrite');
        var store = tx.objectStore(IDB_STORE);
        var getReq = store.get(id);
        getReq.onsuccess = function () {
          var rec = getReq.result;
          if (rec) {
            rec.targets = targets.slice();
            store.put(rec);
          }
        };
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    } catch (e) {}
  }

  async function idbDeleteTrack(id) {
    if (!idbAvailable) return;
    try {
      var db = await openAudioDB();
      await new Promise(function (resolve, reject) {
        var tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(id);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    } catch (e) {}
  }

  async function idbClearTracks() {
    if (!idbAvailable) return;
    try {
      var db = await openAudioDB();
      await new Promise(function (resolve, reject) {
        var tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).clear();
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    } catch (e) {}
  }

  async function idbLoadAllTracks() {
    try {
      var db = await openAudioDB();
      return await new Promise(function (resolve, reject) {
        var tx = db.transaction(IDB_STORE, 'readonly');
        var req = tx.objectStore(IDB_STORE).getAll();
        req.onsuccess = function () { resolve(req.result || []); };
        req.onerror = function () { reject(req.error); };
      });
    } catch (e) {
      return [];
    }
  }

  // ---- Helpers ----
  function clamp(v, lo, hi) {
    var n = Number(v);
    if (!Number.isFinite(n)) return lo;
    return n < lo ? lo : n > hi ? hi : n;
  }

  function formatTime(sec) {
    sec = Math.max(0, Number(sec) || 0);
    var m = Math.floor(sec / 60);
    var s = Math.floor(sec % 60);
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showToast(msg, isWarn) {
    var el = document.getElementById('odToast');
    if (!el) return;
    el.textContent = msg;
    el.style.borderLeftColor = isWarn ? '#e0a938' : '#38b8c9';
    el.classList.add('is-visible');
    clearTimeout(el._t);
    el._t = setTimeout(function () {
      el.classList.remove('is-visible');
    }, 3800);
  }

  function getMergedState() {
    var merged = {};
    var k;
    for (k in stateSetd) if (stateSetd.hasOwnProperty(k)) merged[k] = stateSetd[k];
    for (k in stateSets) if (stateSets.hasOwnProperty(k)) merged[k] = stateSets[k];
    return merged;
  }

  function getChannelNamesMap() {
    var map = {};
    for (var i = 0; i < 24; i++) {
      var id = 'i.' + i;
      map[id] = stateSets[id + '.name'] || ('CH ' + (i + 1));
    }
    for (var l = 0; l < 2; l++) {
      map['l.' + l] = stateSets['l.' + l + '.name'] || ('LINE ' + (l === 0 ? 'L' : 'R'));
    }
    for (var p = 0; p < 2; p++) {
      map['p.' + p] = stateSets['p.' + p + '.name'] || ('PLAYER ' + (p === 0 ? 'L' : 'R'));
    }
    return map;
  }

  function stripMuteFromPreset(obj) {
    if (!obj || typeof obj !== 'object') return obj;
    var clean = {};
    for (var k in obj) {
      if (!obj.hasOwnProperty(k)) continue;
      if (k === '.mute' || k === 'mute' || k.endsWith('.mute') || k === '.forceunmute' || k.endsWith('.forceunmute')) continue;
      clean[k] = obj[k];
    }
    return clean;
  }

  // Carrega presets empacotados do Ui24R Studio (gerados dos áudios do Reaper) + presets locais salvos
  function mergeStudioPresetsBundle(bundle) {
    if (!bundle || typeof bundle !== 'object') return 0;
    var added = 0;
    var ncp = bundle.nativeChannelPresets || {};
    for (var pType in ncp) {
      if (!ncp.hasOwnProperty(pType) || !ncp[pType] || typeof ncp[pType] !== 'object') continue;
      if (!userPresets[pType]) userPresets[pType] = {};
      for (var pName in ncp[pType]) {
        if (!ncp[pType].hasOwnProperty(pName)) continue;
        if (!userPresets[pType][pName]) {
          userPresets[pType][pName] = ncp[pType][pName];
          added++;
        }
      }
    }

    if (Array.isArray(bundle.presets)) {
      var byId = {};
      for (var i = 0; i < showPresets.length; i++) byId[showPresets[i].id || showPresets[i].name] = true;
      for (var j = 0; j < bundle.presets.length; j++) {
        var sp = bundle.presets[j];
        var key = sp && (sp.id || sp.name);
        if (key && !byId[key]) {
          showPresets.push(sp);
          byId[key] = true;
          added++;
        }
      }
    }
    return added;
  }

  function normalizeSetdMap(obj) {
    var out = {};
    if (!obj || typeof obj !== 'object') return out;
    for (var k in obj) {
      if (!obj.hasOwnProperty(k)) continue;
      var n = Number(obj[k]);
      if (Number.isFinite(n)) out[k] = n;
    }
    return out;
  }

  function loadInitialStateData(forceFactory) {
    var init = window.__UI24R_INITIAL_STATE__ || { setd: {}, sets: {}, lists: {} };
    stateSetd = normalizeSetdMap(init.setd || {});
    stateSets = Object.assign({}, init.sets || {});
    if (init.lists && typeof init.lists === 'object') {
      stateLists = JSON.parse(JSON.stringify(init.lists));
    }

    stateSets['settings.block.pass'] = '';

    var loadedSaved = false;
    if (!forceFactory) {
      try {
        var savedRaw = localStorage.getItem(STORAGE_STATE_KEY);
        if (savedRaw) {
          var saved = JSON.parse(savedRaw);
          if (saved && saved.setd) Object.assign(stateSetd, normalizeSetdMap(saved.setd));
          if (saved && saved.sets) Object.assign(stateSets, saved.sets);
          loadedSaved = true;
        }
      } catch (e) {}
    }

    // Limpa MUTE GROUPS / MUTE ALL ativos na captura padrão da igreja (4194309) para sair som imediatamente ao dar PLAY
    if (!loadedSaved || Number(stateSetd.mgmask) === 4194309) {
      stateSetd.mgmask = 0;
    }

    // Carrega presets salvos no localStorage + faz merge dos presets prontos do Studio/Reaper!
    userPresets = {};
    showPresets = [];
    try {
      var pRaw = localStorage.getItem(STORAGE_PRESETS_KEY);
      if (pRaw) userPresets = JSON.parse(pRaw) || {};
    } catch (e) {
      userPresets = {};
    }
    if (window.__UI24R_STUDIO_PRESETS__) {
      mergeStudioPresetsBundle(window.__UI24R_STUDIO_PRESETS__);
    }
  }

  function scheduleAutosave() {
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(function () {
      try {
        localStorage.setItem(STORAGE_STATE_KEY, JSON.stringify({
          version: 1,
          updatedAt: Date.now(),
          setd: stateSetd,
          sets: stateSets
        }));
      } catch (e) {}
    }, 600);
  }

  function saveUserPresets() {
    try {
      localStorage.setItem(STORAGE_PRESETS_KEY, JSON.stringify(userPresets));
    } catch (e) {}
  }

  function pushFullStateToUI() {
    if (!receiveFn) return;
    var lines = [];
    lines.push('SERIAL^UI24R-OFFLINE-MIXER');
    var k;
    for (k in stateSets) {
      if (stateSets.hasOwnProperty(k)) lines.push('SETS^' + k + '^' + stateSets[k]);
    }
    for (k in stateSetd) {
      if (stateSetd.hasOwnProperty(k)) lines.push('SETD^' + k + '^' + stateSetd[k]);
    }
    var shows = (stateLists.shows && stateLists.shows.length) ? stateLists.shows : ['Default'];
    lines.push('SHOWLIST^' + shows.join('^'));
    var curShow = stateSets['var.currentShow'] || shows[0];
    var snaps = (stateLists.snapshots && stateLists.snapshots[curShow]) || ['Mix Atual'];
    lines.push('SNAPSHOTLIST^' + curShow + '^' + snaps.join('^'));
    receiveFn(lines.join('\n'));
  }

  // Aplica um dicionário de parâmetros absolutos ("i.1.eq.b1.gain": 0.45 ou { type:'SETD', value:0.45 }) na mesa toda
  function applyAbsoluteEntries(entriesObj, label, includeMuteEntries) {
    if (!entriesObj || typeof entriesObj !== 'object') return 0;
    var clean = includeMuteEntries ? entriesObj : stripMuteFromPreset(entriesObj);
    var lines = [];
    var count = 0;
    for (var k in clean) {
      if (!clean.hasOwnProperty(k) || k.startsWith('__')) continue;
      var rawVal = clean[k];
      var forcedType = null;
      if (rawVal && typeof rawVal === 'object' && 'value' in rawVal) {
        forcedType = rawVal.type || null;
        rawVal = rawVal.value;
      }
      if (forcedType === 'SETD' || (forcedType !== 'SETS' && typeof rawVal === 'number')) {
        var numV = Number(rawVal);
        if (Number.isFinite(numV)) {
          stateSetd[k] = numV;
          dsp.applyParam(k, numV);
          lines.push('SETD^' + k + '^' + numV);
          count++;
        }
      } else if (forcedType === 'SETS' || typeof rawVal === 'string') {
        var strV = String(rawVal);
        stateSets[k] = strV;
        dsp.applyParam(k, strV);
        lines.push('SETS^' + k + '^' + strV);
        count++;
      }
    }
    if (lines.length && receiveFn) {
      receiveFn(lines.join('\n'));
    }
    dsp.syncAllParams(getMergedState());
    scheduleAutosave();
    if (typeof window.drawAll === 'function') {
      try { window.drawAll('preset-apply'); } catch (e) {}
    }
    if (label) showToast('Preset "' + label + '" aplicado (' + count + ' parâmetros)!');
    return count;
  }

  // Aplica um preset de canal (".eq.b1.gain": 0.5...) em um canal alvo ("i.1")
  function applyChannelPresetToTarget(chId, presetObj, presetName) {
    if (!chId || !presetObj) return 0;
    var clean = stripMuteFromPreset(presetObj);
    var abs = {};
    for (var k in clean) {
      if (!clean.hasOwnProperty(k) || k.startsWith('__')) continue;
      var fullKey = k.startsWith('.') ? (chId + k) : (chId + '.' + k);
      abs[fullKey] = clean[k];
    }
    return applyAbsoluteEntries(abs, presetName + ' → ' + (stateSets[chId + '.name'] || chId.toUpperCase()));
  }

  // ---- Importação e Exportação de Backups / studio-config.json ----
  function parseAndApplyBackupJson(rawText) {
    var obj = typeof rawText === 'string' ? JSON.parse(rawText) : rawText;
    if (!obj || typeof obj !== 'object') throw new Error('Arquivo JSON inválido.');

    // Suporte direto a importar um studio-config.json do servidor da igreja!
    if (obj.nativeChannelPresets || (Array.isArray(obj.presets) && !obj.setd)) {
      var nPresets = mergeStudioPresetsBundle(obj);
      saveUserPresets();
      renderPresetsModal();
      return { type: 'presets', count: nPresets };
    }

    var newSetd = {};
    var newSets = {};
    var count = 0;

    if (obj.setd || obj.sets) {
      if (obj.setd && typeof obj.setd === 'object') {
        for (var kd in obj.setd) {
          if (obj.setd.hasOwnProperty(kd)) {
            var n = Number(obj.setd[kd]);
            if (Number.isFinite(n)) { newSetd[kd] = n; count++; }
          }
        }
      }
      if (obj.sets && typeof obj.sets === 'object') {
        for (var ks in obj.sets) {
          if (obj.sets.hasOwnProperty(ks)) { newSets[ks] = String(obj.sets[ks]); count++; }
        }
      }
    } else if (obj.mixerState && (obj.mixerState.setd || obj.mixerState.sets)) {
      return parseAndApplyBackupJson(obj.mixerState);
    } else {
      for (var kf in obj) {
        if (!obj.hasOwnProperty(kf) || kf === 'LOCAL') continue;
        var val = obj[kf];
        if (typeof val === 'number' && Number.isFinite(val)) { newSetd[kf] = val; count++; }
        else if (typeof val === 'string') { newSets[kf] = val; count++; }
      }
    }

    if (count < 10) throw new Error('Arquivo não contém parâmetros suficientes da Ui24R.');

    Object.assign(stateSetd, newSetd);
    Object.assign(stateSets, newSets);
    stateSets['settings.block.pass'] = '';

    dsp.loadState(getMergedState(), true);
    pushFullStateToUI();
    scheduleAutosave();
    if (typeof window.drawAll === 'function') {
      try { window.drawAll('offline-import'); } catch (e) {}
    }
    refreshAuxMonitorOptions();
    renderTrackMapperList();
    return { type: 'mix', count: count };
  }

  function buildBackupExportObject() {
    return {
      schema: 'ui24r-studio-backup-v1',
      source: 'ui24r-offline-mixer',
      exportedAt: new Date().toISOString(),
      setd: Object.assign({}, stateSetd),
      sets: Object.assign({}, stateSets)
    };
  }

  function downloadBackupForChurch() {
    var data = buildBackupExportObject();
    var now = new Date();
    var stamp = now.getFullYear() + '-' +
      String(now.getMonth() + 1).padStart(2, '0') + '-' +
      String(now.getDate()).padStart(2, '0') + '_' +
      String(now.getHours()).padStart(2, '0') + 'h' +
      String(now.getMinutes()).padStart(2, '0');
    var fileName = 'ui24r-backup_' + stamp + '_offline-mix.json';
    var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 500);
    showToast('Mix exportada! Carregue "' + fileName + '" no Ui24R Studio da igreja.');
  }

  function handleOutgoingMessage(raw) {
    if (!raw || typeof raw !== 'string') return;
    if (raw === 'ALIVE' || raw === '3:::ALIVE' || raw.startsWith('USERTIME^') || raw === 'SERIAL') {
      if (raw === 'SERIAL' && receiveFn) receiveFn('SERIAL^UI24R-OFFLINE-MIXER');
      return;
    }

    if (raw.startsWith('SETD^')) {
      var p = raw.split('^');
      if (p.length >= 3) {
        var key = p[1];
        var val = parseFloat(p[2]);
        if (Number.isFinite(val)) {
          stateSetd[key] = val;
          dsp.applyParam(key, val);
          scheduleAutosave();
        }
      }
      return;
    }

    if (raw.startsWith('SETS^')) {
      var ps = raw.split('^');
      if (ps.length >= 3) {
        var skey = ps[1];
        var sval = ps.slice(2).join('^');
        stateSets[skey] = sval;
        dsp.applyParam(skey, sval);
        scheduleAutosave();
        if (skey.endsWith('.name')) refreshAuxMonitorOptions();
      }
      return;
    }

    if (raw === 'INIT') {
      pushFullStateToUI();
      return;
    }

    if (raw.startsWith('PRESETLIST^')) {
      var pl = raw.split('^');
      var pType = pl[1] || 'ch';
      var bucket = userPresets[pType] || {};
      var names = Object.keys(bucket).map(function (n) { return 'u_' + n; });
      if (receiveFn) receiveFn('PRESETLIST^' + pType + '^' + names.join('^'));
      return;
    }

    if (raw.startsWith('WRITEPRESET^')) {
      var wp = raw.split('^');
      var wType = wp[1] || 'ch';
      var wName = (wp[2] || '').replace(/^u_/, '');
      var wJson = wp.slice(3).join('^');
      try {
        var parsed = stripMuteFromPreset(JSON.parse(wJson));
        if (!userPresets[wType]) userPresets[wType] = {};
        userPresets[wType][wName] = parsed;
        saveUserPresets();
        showToast('Preset "' + wName + '" salvo localmente!');
      } catch (e) {}
      return;
    }

    if (raw.startsWith('READPRESET^')) {
      var rp = raw.split('^');
      var rType = rp[1] || 'ch';
      var rRawName = rp[2] || '';
      var rName = rRawName.replace(/^u_/, '');
      var item = userPresets[rType] && userPresets[rType][rName];
      if (item) {
        // Suporte especial aos Show Presets do Studio (chm com __mainMix)
        if (item.__mainMix && typeof item.__mainMix === 'object') {
          applyAbsoluteEntries(item.__mainMix, rName);
          if (receiveFn) receiveFn('READPRESET^' + rType + '^' + rRawName + '^{}');
        } else if (receiveFn) {
          receiveFn('READPRESET^' + rType + '^' + rRawName + '^' + JSON.stringify(stripMuteFromPreset(item)));
        }
      }
      return;
    }

    if (raw.startsWith('DELETEPRESET^')) {
      var dp = raw.split('^');
      var dType = dp[1] || 'ch';
      var dName = (dp[2] || '').replace(/^u_/, '');
      if (userPresets[dType] && userPresets[dType][dName]) {
        delete userPresets[dType][dName];
        saveUserPresets();
      }
      return;
    }

    if (raw.startsWith('SNAPLIST^')) {
      var showN = raw.split('^')[1] || 'Default';
      var sList = (stateLists.snapshots && stateLists.snapshots[showN]) || ['Mix Atual'];
      if (receiveFn) receiveFn('SNAPSHOTLIST^' + showN + '^' + sList.join('^'));
      return;
    }

    if (raw.startsWith('CUELIST^')) {
      var showC = raw.split('^')[1] || 'Default';
      var cList = (stateLists.cues && stateLists.cues[showC]) || [];
      if (receiveFn) receiveFn('CUELIST^' + showC + '^' + cList.join('^'));
    }
  }

  window.__UI24R_OFFLINE_CONNECT__ = function (onReceive) {
    receiveFn = onReceive;
    loadInitialStateData(false);
    dsp.loadState(getMergedState(), true);
    dsp.setCallbacks({
      onTelemetry: function (line) {
        if (guiIsReady && receiveFn) receiveFn(line);
      },
      onTransportChange: function () {
        updateTransportUI();
      }
    });

    if (guiIsReady) {
      setTimeout(pushFullStateToUI, 20);
    }

    return {
      socket: {
        connected: true,
        options: { host: 'offline', port: 'local' },
        reconnect: function () {}
      },
      send: function (msg) {
        handleOutgoingMessage(msg);
      },
      on: function () {},
      disconnect: function () {},
      removeAllListeners: function () {}
    };
  };

  // ---- Zoom persistente ----
  function applyScale(scale) {
    var clamped = clamp(Math.round(scale * 100) / 100, 0.45, 1.5);
    window.__OFFLINE_SCALE__ = clamped;
    try { localStorage.setItem(STORAGE_SCALE_KEY, String(clamped)); } catch (e) {}
    var lbl = document.getElementById('odZoomVal');
    if (lbl) lbl.textContent = Math.round(clamped * 100) + '%';
    if (typeof window.resize === 'function') {
      try { window.resize(); } catch (e) {}
    }
  }

  function initScale() {
    var saved = 1;
    try {
      var v = parseFloat(localStorage.getItem(STORAGE_SCALE_KEY));
      if (Number.isFinite(v) && v >= 0.45 && v <= 1.5) saved = v;
    } catch (e) {}
    window.__OFFLINE_BOTTOM_DOCK_PX__ = 48;
    window.__OFFLINE_SCALE__ = saved;
  }
  initScale();

  // ---- UI da Barra Inferior + Modais ----
  function refreshAuxMonitorOptions() {
    var sel = document.getElementById('odMonitorSel');
    if (!sel) return;
    var cur = dsp.monitorBus || 'master';
    var opts = [
      { value: 'master', label: 'PA (MAIN L+R)' },
      { value: 'live', label: 'LIVE (AUX 9+10 ST)' }
    ];
    for (var a = 0; a < 10; a++) {
      var nm = stateSets['a.' + a + '.name'] || ('AUX ' + (a + 1));
      opts.push({ value: 'aux:' + a, label: 'AUX ' + (a + 1) + ' — ' + nm });
    }
    sel.innerHTML = opts.map(function (o) {
      return '<option value="' + o.value + '"' + (o.value === cur ? ' selected' : '') + '>' + escapeHtml(o.label) + '</option>';
    }).join('');
  }

  function updateTransportUI() {
    var st = dsp.getTransportState();
    var playBtn = document.getElementById('odBtnPlay');
    var timeEl = document.getElementById('odTimeLed');
    var fillEl = document.getElementById('odSeekFill');
    var loopEl = document.getElementById('odSeekLoop');
    var badgeEl = document.getElementById('odTrackCount');
    var loopBtn = document.getElementById('odBtnLoop');
    var meterFill = document.getElementById('odOutMeterFill');

    if (playBtn) {
      playBtn.textContent = st.isPlaying ? '⏸ PAUSAR' : '▶ PLAY';
      playBtn.classList.toggle('is-playing', st.isPlaying);
    }
    if (timeEl) {
      timeEl.textContent = formatTime(st.currentTime) + ' / ' + formatTime(st.duration);
    }
    if (fillEl) {
      var pct = st.duration > 0 ? clamp((st.currentTime / st.duration) * 100, 0, 100) : 0;
      fillEl.style.width = pct.toFixed(2) + '%';
    }
    if (loopEl) {
      if (st.loopEnabled && st.duration > 0 && st.loopB > st.loopA) {
        loopEl.style.display = 'block';
        loopEl.style.left = ((st.loopA / st.duration) * 100).toFixed(2) + '%';
        loopEl.style.width = (((st.loopB - st.loopA) / st.duration) * 100).toFixed(2) + '%';
      } else {
        loopEl.style.display = 'none';
      }
    }
    if (loopBtn) {
      loopBtn.classList.toggle('od-btn-active', !!st.loopEnabled);
    }
    if (badgeEl) {
      var label = st.trackCount + ' ARQ';
      if (st.patchedChannelCount && st.patchedChannelCount !== st.trackCount) {
        label += ' · ' + st.patchedChannelCount + ' CH';
      }
      badgeEl.textContent = label;
    }
    if (meterFill) {
      var db = st.outputDb != null ? st.outputDb : -100;
      var mPct = clamp(((db + 60) / 60) * 100, 0, 100);
      meterFill.style.width = mPct.toFixed(0) + '%';
    }
  }

  function renderTrackMapperList() {
    var tbody = document.getElementById('odTrackTableBody');
    var empty = document.getElementById('odTrackEmpty');
    if (!tbody || !empty) return;

    var chNames = getChannelNamesMap();
    var sources = dsp.sources || [];

    if (!sources.length) {
      tbody.innerHTML = '';
      empty.style.display = 'block';
      return;
    }
    empty.style.display = 'none';

    var allTargets = [];
    var targetLabelMap = {};
    for (var i = 0; i < 24; i++) {
      var id = 'i.' + i;
      var lbl = 'CH ' + (i + 1) + ' — ' + (chNames[id] || ('CH ' + (i + 1)));
      allTargets.push({ id: id, label: lbl });
      targetLabelMap[id] = lbl;
    }
    var extras = [
      { id: 'l.0', label: 'LINE IN L — ' + (chNames['l.0'] || 'LINE L') },
      { id: 'l.1', label: 'LINE IN R — ' + (chNames['l.1'] || 'LINE R') },
      { id: 'p.0', label: 'PLAYER L' },
      { id: 'p.1', label: 'PLAYER R' }
    ];
    for (var e = 0; e < extras.length; e++) {
      allTargets.push(extras[e]);
      targetLabelMap[extras[e].id] = extras[e].label;
    }

    tbody.innerHTML = sources.map(function (src) {
      var tgts = src.targets || [];
      var chipsHtml = tgts.map(function (chId) {
        return '<span class="od-patch-chip">' +
          escapeHtml(targetLabelMap[chId] || chId) +
          '<button type="button" class="od-patch-chip-del" data-unpatch-src="' + src.id + '" data-unpatch-ch="' + chId + '" title="Desconectar deste canal">×</button>' +
        '</span>';
      }).join('');

      var availableOpts = '<option value="">+ PATCH CANAL...</option>' + allTargets.filter(function (t) {
        return tgts.indexOf(t.id) === -1;
      }).map(function (t) {
        return '<option value="' + t.id + '">' + escapeHtml(t.label) + '</option>';
      }).join('');

      return '<tr>' +
        '<td>' +
          '<div class="od-patch-cell">' +
            chipsHtml +
            '<select class="od-ch-select" data-add-patch="' + src.id + '">' + availableOpts + '</select>' +
          '</div>' +
        '</td>' +
        '<td>' + escapeHtml(src.fileName) + (src.isDemo ? ' <span class="od-badge">DEMO</span>' : '') + '</td>' +
        '<td style="font-family:monospace;color:#8ad8e3;">' + formatTime(src.duration) + '</td>' +
        '<td>' + (src.channels > 1 ? 'Estéreo' : 'Mono') + ' · ' + Math.round((src.sampleRate || 44100) / 1000) + 'kHz</td>' +
        '<td style="text-align:right;"><button class="od-btn od-btn-danger" data-remove-src="' + src.id + '" style="height:26px;padding:0 8px;font-size:11px;">REMOVER</button></td>' +
        '</tr>';
    }).join('');
  }

  function renderPresetsModal() {
    var showBox = document.getElementById('odShowPresetsGrid');
    var chBox = document.getElementById('odChannelPresetsGrid');
    var chTargetSel = document.getElementById('odPresetTargetCh');
    if (!showBox || !chBox || !chTargetSel) return;

    var chNames = getChannelNamesMap();
    var currentSelCh = (window.selectedStrip && window.selectedStrip.name && window.selectedStrip.name.startsWith('i.'))
      ? window.selectedStrip.name.slice(0, -1)
      : 'i.0';
    var opts = [];
    for (var i = 0; i < 24; i++) {
      var id = 'i.' + i;
      opts.push('<option value="' + id + '"' + (id === currentSelCh ? ' selected' : '') + '>CH ' + (i + 1) + ' — ' + escapeHtml(chNames[id]) + '</option>');
    }
    chTargetSel.innerHTML = opts.join('');

    // Presets de Show Completo (Reaper / Studio)
    if (showPresets.length) {
      showBox.innerHTML = showPresets.map(function (sp, idx) {
        return '<div class="od-preset-card">' +
          '<div class="od-preset-card-title">' + escapeHtml(sp.name) + '</div>' +
          '<div class="od-preset-card-meta">' + (sp.paramCount || Object.keys(sp.entries || {}).length) + ' parâmetros · Sem alterar mutes</div>' +
          '<button class="od-btn od-btn-gold" data-apply-show="' + idx + '" style="height:28px;font-size:12px;">APLICAR NA MESA</button>' +
        '</div>';
      }).join('');
    } else {
      showBox.innerHTML = '<div class="od-empty-state">Nenhum preset de show encontrado.</div>';
    }

    // Presets de Canal (13 presets gerados do Reaper)
    var chBucket = userPresets.ch || {};
    var chKeys = Object.keys(chBucket);
    if (chKeys.length) {
      chBox.innerHTML = chKeys.map(function (name) {
        var count = Object.keys(chBucket[name] || {}).length;
        return '<div class="od-preset-card">' +
          '<div class="od-preset-card-title">' + escapeHtml(name) + '</div>' +
          '<div class="od-preset-card-meta">Canal (EQ + Comp + Gate) · ' + count + ' parâmetros</div>' +
          '<button class="od-btn od-btn-accent" data-apply-ch-preset="' + escapeHtml(name) + '" style="height:28px;font-size:12px;">APLICAR NO CANAL</button>' +
        '</div>';
      }).join('');
    } else {
      chBox.innerHTML = '<div class="od-empty-state">Nenhum preset de canal encontrado.</div>';
    }
  }

  function openTrackMapper() {
    renderTrackMapperList();
    var m = document.getElementById('odMapperModal');
    if (m) m.classList.add('is-open');
  }

  function closeTrackMapper() {
    var m = document.getElementById('odMapperModal');
    if (m) m.classList.remove('is-open');
  }

  function openPresetsModal() {
    renderPresetsModal();
    var m = document.getElementById('odPresetsModal');
    if (m) m.classList.add('is-open');
  }

  function closePresetsModal() {
    var m = document.getElementById('odPresetsModal');
    if (m) m.classList.remove('is-open');
  }

  function closeAudioModal() {
    var m = document.getElementById('odAudioModal');
    if (m) m.classList.remove('is-open');
    if (audioDiagTicker) {
      clearInterval(audioDiagTicker);
      audioDiagTicker = null;
    }
  }

  async function refreshAudioOutputDevices() {
    var sel = document.getElementById('odSinkSelect');
    if (!sel) return;
    var opts = ['<option value="">Padrão do Windows</option>'];
    try {
      if (navigator.mediaDevices && typeof navigator.mediaDevices.enumerateDevices === 'function') {
        var devs = await navigator.mediaDevices.enumerateDevices();
        var outs = devs.filter(function (d) { return d.kind === 'audiooutput' && d.deviceId && d.deviceId !== 'default'; });
        for (var i = 0; i < outs.length; i++) {
          var lbl = outs[i].label || ('Saída de Áudio ' + (i + 1));
          opts.push('<option value="' + escapeHtml(outs[i].deviceId) + '">' + escapeHtml(lbl) + '</option>');
        }
      }
    } catch (e) {}
    sel.innerHTML = opts.join('');
    var selectedSink = dsp.monitor && dsp.monitor.audioEl && typeof dsp.monitor.audioEl.sinkId === 'string'
      ? dsp.monitor.audioEl.sinkId
      : (dsp.ctx && typeof dsp.ctx.sinkId === 'string' ? dsp.ctx.sinkId : '');
    if (selectedSink) sel.value = selectedSink;
  }

  function updateAudioDiagView() {
    var box = document.getElementById('odAudioDiagBox');
    if (!box) return;
    var d = dsp.getAudioDiagnostics();
    var hasOutput = d.outputDb > -95;
    var hasMaster = d.masterDb > -95;
    var statusColor = (d.silenceReason || d.outputError || !hasOutput) ? '#f0a63b' : '#4ee076';
    var outputRoute = d.outputMode === 'media-element'
      ? 'Elemento de mídia do Brave (rota de áudio do navegador)'
      : (d.outputMode === 'direct' ? 'Saída direta Web Audio' : d.outputMode);
    var statusMessage = d.silenceReason || d.outputError ||
      (d.isPlaying && !hasMaster ? 'PLAY está ativo, mas não há sinal chegando ao Master.' :
      (d.isPlaying && hasMaster && !hasOutput ? 'O Master tem sinal, mas o monitor não recebe áudio.' :
      (!hasOutput ? 'Nenhum sinal foi detectado agora. O diagnóstico acompanha o áudio em tempo real.' :
      'Sinal detectado no monitor. Se não chegar ao VoiceMeeter, escolha VB-Audio Cable B em “Selecionar dispositivo de saída”.')));
    var latencyDetails = [];
    if (d.baseLatencyMs != null) latencyDetails.push('base ' + d.baseLatencyMs + ' ms');
    if (d.outputLatencyMs != null) latencyDetails.push('saída ' + d.outputLatencyMs + ' ms');
    var rateDetails = 'Fonte ' + Number(d.sourcePlaybackRate || 1).toFixed(2) + '×';
    if (d.mediaPlaybackRate != null) rateDetails += ' · saída HTML ' + Number(d.mediaPlaybackRate).toFixed(2) + '×';
    if (d.contextClockDriftMs != null) {
      rateDetails += ' · relógio Web Audio ' +
        (d.contextClockDriftMs > 0 ? '+' : '') + d.contextClockDriftMs + ' ms';
    }
    box.innerHTML =
      '<div><strong>Motor Web Audio:</strong> ' + escapeHtml(d.ctxState) + ' · ' + (d.sampleRate ? (d.sampleRate / 1000) + ' kHz' : '--') +
        (latencyDetails.length ? ' · Latência: ' + escapeHtml(latencyDetails.join(' / ')) : '') + '</div>' +
      '<div><strong>Rota de saída:</strong> ' + escapeHtml(outputRoute) + '</div>' +
      '<div><strong>Transporte:</strong> ' + (d.isPlaying ? 'tocando' : 'parado') + '</div>' +
      '<div><strong>Velocidade:</strong> ' + escapeHtml(rateDetails) + '</div>' +
      '<div><strong>Nível real na saída:</strong> ' + (d.outputDb <= -95 ? '-∞ (silêncio)' : d.outputDb + ' dBFS') + ' · <strong>Master:</strong> ' + (d.masterDb <= -95 ? '-∞' : d.masterDb + ' dBFS') + '</div>' +
      '<div><strong>Canais com áudio:</strong> ' + d.patchedChannels + ' (' + d.openChannels + ' abertos, ' + d.mutedChannels + ' mutados) · <strong>mgmask:</strong> ' + d.mgmask + '</div>' +
      '<div style="margin-top:6px;color:' + statusColor + ';font-weight:700;">' +
        escapeHtml(statusMessage) +
      '</div>';
  }

  async function openAudioModal() {
    dsp.ensureAudioContext();
    var m = document.getElementById('odAudioModal');
    if (m) m.classList.add('is-open');
    await refreshAudioOutputDevices();
    updateAudioDiagView();
    if (!audioDiagTicker) audioDiagTicker = setInterval(updateAudioDiagView, 100);
  }

  async function handleMultitrackFiles(fileList) {
    if (!fileList || !fileList.length) return;
    var audioFiles = Array.prototype.slice.call(fileList).filter(function (f) {
      return /\.(wav|mp3|flac|ogg|m4a|aac|aif|aiff)$/i.test(f.name);
    });
    if (!audioFiles.length) {
      showToast('Nenhum arquivo de áudio (.wav/.mp3/.flac) encontrado.', true);
      return;
    }

    var prog = document.getElementById('odDecodeProgress');
    if (prog) {
      prog.style.display = 'block';
      prog.textContent = 'Decodificando 0 / ' + audioFiles.length + ' faixas...';
    }

    var results = await dsp.decodeAndLoadFiles(
      audioFiles,
      getChannelNamesMap(),
      function (idx, total, name) {
        if (prog) prog.textContent = 'Decodificando e salvando ' + idx + ' / ' + total + ': ' + name + ' ...';
      },
      async function (srcObj, rawBuffer) {
        await idbSaveTrack({
          id: srcObj.id,
          fileName: srcObj.fileName,
          targets: srcObj.targets.slice(),
          rawBuffer: rawBuffer,
          savedAt: Date.now()
        });
      }
    );

    if (prog) prog.style.display = 'none';
    var okCount = results.filter(function (r) { return !r.error; }).length;
    var errCount = results.length - okCount;
    renderTrackMapperList();
    updateTransportUI();
    if (errCount > 0) {
      showToast(okCount + ' faixas carregadas e salvas (' + errCount + ' com erro).', true);
    } else {
      showToast(okCount + ' faixas carregadas e salvas automaticamente!');
    }
  }

  async function restoreSavedAudioTracks() {
    var recs = await idbLoadAllTracks();
    if (!recs || !recs.length) return;
    var badgeEl = document.getElementById('odTrackCount');
    if (badgeEl) badgeEl.textContent = 'RESTAURANDO...';
    var ok = 0;
    for (var i = 0; i < recs.length; i++) {
      try {
        if (recs[i] && recs[i].rawBuffer) {
          await dsp.restoreSourceFromArrayBuffer(recs[i]);
          ok++;
        }
      } catch (e) {}
    }
    renderTrackMapperList();
    updateTransportUI();
    if (ok > 0) {
      showToast(ok + ' áudios multitrack restaurados automaticamente! Aperte ▶ PLAY.');
    }
  }

  function mountOfflineUI() {
    if (document.getElementById('offlineDock')) return;

    var dock = document.createElement('div');
    dock.id = 'offlineDock';
    dock.innerHTML =
      '<div class="od-group">' +
        '<button id="odBtnTracks" class="od-btn od-btn-accent" title="Carregar, salvar e fazer patch dos arquivos WAV/MP3">MULTITRACKS <span id="odTrackCount" class="od-badge">0 ARQ</span></button>' +
      '</div>' +
      '<div class="od-sep"></div>' +
      '<div class="od-group">' +
        '<button id="odBtnRew" class="od-btn od-btn-icon" title="Voltar ao início">⏮</button>' +
        '<button id="odBtnPlay" class="od-btn od-btn-play" title="Play / Pausar (Barra de Espaço)">▶ PLAY</button>' +
        '<button id="odBtnStop" class="od-btn od-btn-icon" title="Parar">⏹</button>' +
      '</div>' +
      '<div class="od-timeline-wrap">' +
        '<div id="odTimeLed" class="od-time-led">00:00 / 00:00</div>' +
        '<div id="odSeekBox" class="od-seek-box" title="Clique ou arraste para avançar/voltar">' +
          '<div class="od-seek-track">' +
            '<div id="odSeekLoop" class="od-seek-loop"></div>' +
            '<div id="odSeekFill" class="od-seek-fill"></div>' +
          '</div>' +
        '</div>' +
        '<div class="od-group od-hide-md">' +
          '<button id="odBtnLoopA" class="od-btn" style="padding:0 7px;" title="Ponto A do Loop">A</button>' +
          '<button id="odBtnLoopB" class="od-btn" style="padding:0 7px;" title="Ponto B do Loop">B</button>' +
          '<button id="odBtnLoop" class="od-btn" style="padding:0 8px;" title="Ativar/desativar Loop A-B">LOOP</button>' +
        '</div>' +
      '</div>' +
      '<div class="od-sep"></div>' +
      '<div class="od-group">' +
        '<button id="odBtnTestSound" class="od-btn od-btn-icon" title="Tocar som de teste direto no fone/caixa e diagnosticar áudio">🔊</button>' +
        '<div class="od-out-meter" title="Nível real saindo para o seu fone/caixa"><div id="odOutMeterFill" class="od-out-meter-fill"></div></div>' +
        '<select id="odMonitorSel" class="od-select" title="Escolha o que ouvir no fone (PA, Live ou Aux)"></select>' +
        '<input id="odMonitorVol" class="od-vol" type="range" min="0" max="125" value="90" title="Volume do fone de ouvido">' +
      '</div>' +
      '<div class="od-sep"></div>' +
      '<div class="od-group">' +
        '<button id="odBtnPresets" class="od-btn od-btn-accent" title="Aplicar presets do Studio / Reaper (Show Completo e 13 Canais)">PRESETS</button>' +
        '<button id="odBtnLoadMix" class="od-btn" title="Carregar Backup JSON ou studio-config.json">IMPORTAR</button>' +
        '<button id="odBtnSaveMix" class="od-btn od-btn-gold" title="Exportar Backup JSON pronto para restaurar na Ui24R da igreja">SALVAR P/ MESA</button>' +
        '<button id="odBtnResetMix" class="od-btn od-hide-md" title="Voltar para o estado inicial da igreja">RESET</button>' +
      '</div>' +
      '<div class="od-sep"></div>' +
      '<div class="od-group">' +
        '<button id="odZoomOut" class="od-btn od-btn-icon" title="Diminuir zoom">−</button>' +
        '<span id="odZoomVal" class="od-zoom-val">100%</span>' +
        '<button id="odZoomIn" class="od-btn od-btn-icon" title="Aumentar zoom">+</button>' +
      '</div>' +
      '<input id="odMixFileInput" type="file" accept=".json" style="display:none;">' +
      '<input id="odAudioFileInput" type="file" multiple accept=".wav,.mp3,.flac,.ogg,.m4a,.aac,.aif,.aiff" style="display:none;">' +
      '<input id="odAudioFolderInput" type="file" webkitdirectory directory multiple style="display:none;">';

    document.body.appendChild(dock);

    // Modal Track Mapper
    var modal = document.createElement('div');
    modal.id = 'odMapperModal';
    modal.className = 'od-modal-backdrop';
    modal.innerHTML =
      '<div class="od-modal">' +
        '<div class="od-modal-header">' +
          '<div>' +
            '<div class="od-modal-title">Multitracks — Patch de Canais Ui24R (Salvo Automaticamente)</div>' +
            '<div class="od-modal-sub">Os áudios carregados ficam salvos no app. Use "+ PATCH CANAL" para enviar 1 fonte para vários canais (ex.: IN-15 → Tons, Tons 2 e Pratos).</div>' +
          '</div>' +
          '<button id="odMapperClose" class="od-btn od-btn-danger">FECHAR</button>' +
        '</div>' +
        '<div class="od-modal-body">' +
          '<div id="odDropzone" class="od-dropzone">' +
            '<div class="od-dropzone-text">' +
              '<strong>Arraste os arquivos WAV/MP3 aqui</strong> ou adicione quantas vezes quiser.<br>' +
              'Canais com a mesma entrada física da mesa (ex.: IN-15, IN-16, IN-17) recebem o patch automático!' +
            '</div>' +
            '<div class="od-group">' +
              '<button id="odPickFiles" class="od-btn od-btn-accent">ADICIONAR ARQUIVOS</button>' +
              '<button id="odPickFolder" class="od-btn">ABRIR PASTA</button>' +
              '<button id="odLoadDemo" class="od-btn od-btn-gold" title="Gera Bumbo, Caixa, Baixo, Teclado e Voz para testar agora">BANDA TESTE</button>' +
            '</div>' +
          '</div>' +
          '<div id="odDecodeProgress" class="od-progress"></div>' +
          '<table class="od-track-table">' +
            '<thead><tr><th>Canais Conectados (Patch)</th><th>Arquivo de Áudio</th><th>Duração</th><th>Formato</th><th style="text-align:right;">Ação</th></tr></thead>' +
            '<tbody id="odTrackTableBody"></tbody>' +
          '</table>' +
          '<div id="odTrackEmpty" class="od-empty-state">' +
            'Nenhuma faixa carregada ainda. Clique em <strong>ADICIONAR ARQUIVOS</strong>, <strong>ABRIR PASTA</strong> ou <strong>BANDA TESTE</strong> acima.' +
          '</div>' +
        '</div>' +
        '<div class="od-modal-footer">' +
          '<button id="odClearTracks" class="od-btn od-btn-danger">APAGAR TODAS AS FAIXAS</button>' +
          '<div class="od-group">' +
            '<button id="odMapperPlay" class="od-btn od-btn-play">▶ OUVIR MIX</button>' +
            '<button id="odMapperDone" class="od-btn od-btn-accent">CONCLUIR</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    document.body.appendChild(modal);

    // Modal Presets do Studio / Reaper
    var pModal = document.createElement('div');
    pModal.id = 'odPresetsModal';
    pModal.className = 'od-modal-backdrop';
    pModal.innerHTML =
      '<div class="od-modal">' +
        '<div class="od-modal-header">' +
          '<div>' +
            '<div class="od-modal-title">Presets do Studio / Reaper — Carregamento Rápido</div>' +
            '<div class="od-modal-sub">Todos estes presets também estão disponíveis nativamente em "Channel Presets → User" dentro da mesa.</div>' +
          '</div>' +
          '<button id="odPresetsClose" class="od-btn od-btn-danger">FECHAR</button>' +
        '</div>' +
        '<div class="od-modal-body">' +
          '<div class="od-preset-section">' +
            '<div class="od-preset-section-title">Show Completo (Processamento + 4 FX + Mix PA)</div>' +
            '<div style="margin-bottom:10px;display:flex;gap:8px;flex-wrap:wrap;">' +
              '<button id="odApplyAllShow" class="od-btn od-btn-gold">⚡ APLICAR SHOW COMPLETO (PROCESSAMENTO + MIX PA)</button>' +
            '</div>' +
            '<div id="odShowPresetsGrid" class="od-preset-grid"></div>' +
          '</div>' +
          '<div class="od-preset-section">' +
            '<div class="od-preset-section-title" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">' +
              '<span>Presets de Canal Individuais (Reaper)</span>' +
              '<span style="display:inline-flex;align-items:center;gap:6px;font-weight:400;color:#c7cdd8;">Aplicar no canal: <select id="odPresetTargetCh" class="od-ch-select"></select></span>' +
            '</div>' +
            '<div id="odChannelPresetsGrid" class="od-preset-grid"></div>' +
          '</div>' +
        '</div>' +
        '<div class="od-modal-footer">' +
          '<span style="font-family:Segoe UI,Arial,sans-serif;font-size:12px;color:#939ba8;">Dica: você também pode importar um studio-config.json atualizado pelo botão IMPORTAR.</span>' +
          '<button id="odPresetsDone" class="od-btn od-btn-accent">CONCLUIR</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(pModal);

    // Modal Áudio & Saída (Diagnóstico + Seletor de Placa/Fone + Destravar Mutes)
    var aModal = document.createElement('div');
    aModal.id = 'odAudioModal';
    aModal.className = 'od-modal-backdrop';
    aModal.innerHTML =
      '<div class="od-modal" style="width:min(560px,95vw);">' +
        '<div class="od-modal-header">' +
          '<div>' +
            '<div class="od-modal-title">Áudio &amp; Saída do Fone</div>' +
            '<div class="od-modal-sub">Escolha a placa/fone de saída, teste o som direto e veja o diagnóstico em tempo real.</div>' +
          '</div>' +
          '<button id="odAudioClose" class="od-btn od-btn-danger">FECHAR</button>' +
        '</div>' +
        '<div class="od-modal-body" style="display:flex;flex-direction:column;gap:12px;font-family:Segoe UI,Arial,sans-serif;font-size:13px;">' +
          '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
            '<label for="odSinkSelect" style="font-weight:700;color:#d6dce6;">Saída de Áudio:</label>' +
            '<select id="odSinkSelect" class="od-ch-select" style="flex:1;min-width:220px;"><option value="">Padrão do Windows</option></select>' +
            '<button id="odChooseOutputBtn" class="od-btn">SELECIONAR DISPOSITIVO</button>' +
          '</div>' +
          '<div id="odAudioDiagBox" style="background:#12141a;border:1px solid #383d48;border-radius:2px;padding:10px;line-height:1.6;"></div>' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
            '<button id="odAudioBeepBtn" class="od-btn od-btn-accent">🔔 TOCAR SOM DE TESTE</button>' +
            '<button id="odAudioUnmuteAllBtn" class="od-btn od-btn-gold">🔓 DESTRAVAR TODOS OS MUTES</button>' +
          '</div>' +
        '</div>' +
        '<div class="od-modal-footer">' +
          '<span style="font-family:Segoe UI,Arial,sans-serif;font-size:12px;color:#939ba8;">Dica: se o som de teste não sair, selecione outra saída acima ou verifique o Mixer de Volume do Windows.</span>' +
          '<button id="odAudioDone" class="od-btn od-btn-accent">OK</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(aModal);

    // Toast
    var toast = document.createElement('div');
    toast.id = 'odToast';
    toast.className = 'od-toast';
    document.body.appendChild(toast);

    try {
      var savedMon = localStorage.getItem(STORAGE_MON_KEY);
      if (savedMon) dsp.setMonitorBus(savedMon);
    } catch (e) {}
    refreshAuxMonitorOptions();

    var zVal = document.getElementById('odZoomVal');
    if (zVal) zVal.textContent = Math.round((window.__OFFLINE_SCALE__ || 1) * 100) + '%';

    // ---- Eventos ----
    document.getElementById('odBtnTracks').onclick = openTrackMapper;
    document.getElementById('odMapperClose').onclick = closeTrackMapper;
    document.getElementById('odMapperDone').onclick = closeTrackMapper;
    modal.onclick = function (e) { if (e.target === modal) closeTrackMapper(); };

    document.getElementById('odBtnPresets').onclick = openPresetsModal;
    document.getElementById('odPresetsClose').onclick = closePresetsModal;
    document.getElementById('odPresetsDone').onclick = closePresetsModal;
    pModal.onclick = function (e) { if (e.target === pModal) closePresetsModal(); };

    document.getElementById('odApplyAllShow').onclick = function () {
      var total = 0;
      for (var i = 0; i < showPresets.length; i++) {
        if (showPresets[i] && showPresets[i].entries) {
          total += applyAbsoluteEntries(showPresets[i].entries);
        }
      }
      closePresetsModal();
      showToast('Show Completo aplicado (Processamento + 4 FX + Mix PA: ' + total + ' parâmetros)!');
    };

    pModal.addEventListener('click', function (e) {
      var sBtn = e.target && e.target.closest ? e.target.closest('button[data-apply-show]') : null;
      if (sBtn) {
        var idx = parseInt(sBtn.getAttribute('data-apply-show'), 10);
        var sp = showPresets[idx];
        if (sp && sp.entries) {
          applyAbsoluteEntries(sp.entries, sp.name);
          closePresetsModal();
        }
        return;
      }
      var cBtn = e.target && e.target.closest ? e.target.closest('button[data-apply-ch-preset]') : null;
      if (cBtn) {
        var pName = cBtn.getAttribute('data-apply-ch-preset');
        var chSel = document.getElementById('odPresetTargetCh');
        var targetCh = chSel ? chSel.value : 'i.0';
        var payload = userPresets.ch && userPresets.ch[pName];
        if (payload) {
          applyChannelPresetToTarget(targetCh, payload, pName);
        }
      }
    });

    document.getElementById('odBtnTestSound').onclick = async function () {
      await openAudioModal();
      await dsp.playTestTone();
      updateAudioDiagView();
    };

    document.getElementById('odAudioClose').onclick = closeAudioModal;
    document.getElementById('odAudioDone').onclick = closeAudioModal;
    aModal.onclick = function (e) { if (e.target === aModal) closeAudioModal(); };

    document.getElementById('odSinkSelect').onchange = async function () {
      var res = await dsp.setOutputDevice(this.value);
      if (res.ok) {
        showToast('Saída de áudio alterada!');
        await dsp.playTestTone();
      } else {
        showToast(res.reason || 'Não foi possível trocar a saída.', true);
      }
      updateAudioDiagView();
    };

    document.getElementById('odChooseOutputBtn').onclick = async function () {
      var devices = navigator.mediaDevices;
      if (!devices || typeof devices.selectAudioOutput !== 'function') {
        showToast('Este Brave não oferece seleção direta de saída. Atualize o Brave e tente novamente.', true);
        return;
      }
      try {
        var selected = await devices.selectAudioOutput();
        await refreshAudioOutputDevices();
        var sel = document.getElementById('odSinkSelect');
        var optionExists = false;
        for (var i = 0; i < sel.options.length; i++) {
          if (sel.options[i].value === selected.deviceId) optionExists = true;
        }
        if (!optionExists) {
          var option = document.createElement('option');
          option.value = selected.deviceId;
          option.textContent = selected.label || 'Dispositivo selecionado';
          sel.appendChild(option);
        }
        sel.value = selected.deviceId;

        var res = await dsp.setOutputDevice(selected.deviceId);
        if (!res.ok) throw new Error(res.reason || 'Não foi possível aplicar a saída selecionada.');
        updateAudioDiagView();
        showToast('Saída selecionada: ' + (selected.label || 'dispositivo de áudio'));
        await dsp.playTestTone();
      } catch (err) {
        showToast(err && err.message ? err.message : 'Não foi possível selecionar o dispositivo de saída.', true);
      }
    };

    document.getElementById('odAudioBeepBtn').onclick = async function () {
      var info = await dsp.playTestTone();
      updateAudioDiagView();
      showToast('Som de teste enviado (' + info.ctxState + ' · ' + Math.round(info.sampleRate / 1000) + ' kHz).');
    };

    document.getElementById('odAudioUnmuteAllBtn').onclick = function () {
      var updates = { mgmask: 0, 'm.mute': 0 };
      var muteGroups = { i: 24, l: 2, p: 2, s: 6, f: 4, a: 10, v: 6 };
      Object.keys(muteGroups).forEach(function (prefix) {
        for (var i = 0; i < muteGroups[prefix]; i++) {
          updates[prefix + '.' + i + '.mute'] = 0;
        }
      });
      applyAbsoluteEntries(updates, 'Todos os Mutes Destravados', true);
      updateAudioDiagView();
    };

    document.getElementById('odBtnPlay').onclick = function () {
      if (!dsp.sources || dsp.sources.length === 0) {
        openTrackMapper();
        showToast('Carregue suas multitracks ou clique em "BANDA TESTE".', true);
        return;
      }
      if (dsp.isPlaying) {
        dsp.pause();
      } else {
        dsp.play();
        setTimeout(function () {
          if (dsp.isPlaying) {
            var diag = dsp.diagnoseSilence();
            if (diag) showToast(diag, true);
          }
        }, 400);
      }
    };

    document.getElementById('odMapperPlay').onclick = function () {
      if (!dsp.sources || dsp.sources.length === 0) {
        showToast('Nenhuma faixa carregada ainda.', true);
        return;
      }
      closeTrackMapper();
      dsp.play();
      setTimeout(function () {
        if (dsp.isPlaying) {
          var diag = dsp.diagnoseSilence();
          if (diag) showToast(diag, true);
        }
      }, 400);
    };

    document.getElementById('odBtnStop').onclick = function () { dsp.stop(); };
    document.getElementById('odBtnRew').onclick = function () { dsp.seek(0); };

    // Timeline scrub
    var seekBox = document.getElementById('odSeekBox');
    var draggingSeek = false;
    function seekFromEvent(e) {
      if (dsp.durationSec <= 0) return;
      var r = seekBox.getBoundingClientRect();
      var frac = clamp((e.clientX - r.left) / Math.max(1, r.width), 0, 1);
      dsp.seek(frac * dsp.durationSec);
    }
    seekBox.onmousedown = function (e) { draggingSeek = true; seekFromEvent(e); };
    window.addEventListener('mousemove', function (e) { if (draggingSeek) seekFromEvent(e); });
    window.addEventListener('mouseup', function () { draggingSeek = false; });

    // Loop A-B
    document.getElementById('odBtnLoopA').onclick = function () {
      if (dsp.durationSec <= 0) return;
      dsp.setLoop(dsp.loopEnabled, dsp.getCurrentTime(), Math.max(dsp.loopB, dsp.getCurrentTime() + 1));
      showToast('Ponto A do Loop definido em ' + formatTime(dsp.loopA));
    };
    document.getElementById('odBtnLoopB').onclick = function () {
      if (dsp.durationSec <= 0) return;
      var cur = dsp.getCurrentTime();
      if (cur <= dsp.loopA + 0.2) { showToast('Ponto B deve ser depois do ponto A.', true); return; }
      dsp.setLoop(true, dsp.loopA, cur);
      showToast('Loop A-B ativado: ' + formatTime(dsp.loopA) + ' → ' + formatTime(dsp.loopB));
    };
    document.getElementById('odBtnLoop').onclick = function () {
      if (dsp.durationSec <= 0) return;
      if (!dsp.loopEnabled && dsp.loopB <= dsp.loopA + 0.2) dsp.setLoop(true, 0, dsp.durationSec);
      else dsp.setLoop(!dsp.loopEnabled);
    };

    // Monitor (Fone)
    document.getElementById('odMonitorSel').onchange = function () {
      dsp.setMonitorBus(this.value);
      try { localStorage.setItem(STORAGE_MON_KEY, this.value); } catch (e) {}
      var label = this.options[this.selectedIndex] ? this.options[this.selectedIndex].text : this.value;
      var diag = dsp.diagnoseSilence();
      showToast('Escuta: ' + label + (diag ? ' — ' + diag : ''), !!diag);
    };
    document.getElementById('odMonitorVol').oninput = function () {
      dsp.setMonitorVolume(Number(this.value) / 100);
    };

    // Import / Export / Reset
    var mixFileInput = document.getElementById('odMixFileInput');
    document.getElementById('odBtnLoadMix').onclick = function () {
      mixFileInput.value = '';
      mixFileInput.click();
    };
    mixFileInput.onchange = function () {
      var file = this.files && this.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        try {
          var res = parseAndApplyBackupJson(reader.result);
          if (res.type === 'presets') {
            showToast(res.count + ' presets importados do studio-config.json!');
          } else {
            showToast('Mix carregada com sucesso! (' + res.count + ' parâmetros restaurados)');
          }
        } catch (err) {
          showToast('Erro ao carregar JSON: ' + (err.message || err), true);
        }
      };
      reader.readAsText(file);
    };

    document.getElementById('odBtnSaveMix').onclick = downloadBackupForChurch;

    document.getElementById('odBtnResetMix').onclick = function () {
      if (!confirm('Restaurar a mix para o estado inicial salvo da igreja?')) return;
      try { localStorage.removeItem(STORAGE_STATE_KEY); } catch (e) {}
      loadInitialStateData(true);
      dsp.loadState(getMergedState(), true);
      pushFullStateToUI();
      if (typeof window.drawAll === 'function') {
        try { window.drawAll('offline-reset'); } catch (e) {}
      }
      refreshAuxMonitorOptions();
      renderTrackMapperList();
      showToast('Mix restaurada para o padrão inicial da igreja.');
    };

    // Zoom
    document.getElementById('odZoomOut').onclick = function () { applyScale((window.__OFFLINE_SCALE__ || 1) - 0.08); };
    document.getElementById('odZoomIn').onclick = function () { applyScale((window.__OFFLINE_SCALE__ || 1) + 0.08); };

    // Track Mapper File Pickers & Drag-and-Drop
    var audioFileInput = document.getElementById('odAudioFileInput');
    var audioFolderInput = document.getElementById('odAudioFolderInput');
    document.getElementById('odPickFiles').onclick = function () { audioFileInput.value = ''; audioFileInput.click(); };
    document.getElementById('odPickFolder').onclick = function () { audioFolderInput.value = ''; audioFolderInput.click(); };
    audioFileInput.onchange = function () { handleMultitrackFiles(this.files); };
    audioFolderInput.onchange = function () { handleMultitrackFiles(this.files); };

    var dz = document.getElementById('odDropzone');
    dz.ondragover = function (e) { e.preventDefault(); dz.classList.add('is-dragover'); };
    dz.ondragleave = function () { dz.classList.remove('is-dragover'); };
    dz.ondrop = function (e) {
      e.preventDefault();
      dz.classList.remove('is-dragover');
      if (e.dataTransfer && e.dataTransfer.files) handleMultitrackFiles(e.dataTransfer.files);
    };

    document.getElementById('odLoadDemo').onclick = function () {
      var mapped = dsp.loadDemoMultitracks(getChannelNamesMap());
      renderTrackMapperList();
      updateTransportUI();
      showToast('Banda teste carregada em ' + mapped.length + ' canais (Loop 8s)! Aperte ▶ OUVIR MIX.');
    };

    document.getElementById('odClearTracks').onclick = async function () {
      dsp.clearAllTracks();
      await idbClearTracks();
      renderTrackMapperList();
      updateTransportUI();
      showToast('Todas as faixas foram removidas da memória e do armazenamento salvo.');
    };

    document.getElementById('odTrackTableBody').addEventListener('change', function (e) {
      if (e.target && e.target.hasAttribute('data-add-patch')) {
        var srcId = e.target.getAttribute('data-add-patch');
        var chId = e.target.value;
        if (chId) {
          var updated = dsp.addSourceTarget(srcId, chId);
          if (updated && !updated.isDemo) idbUpdateTargets(srcId, updated.targets);
          renderTrackMapperList();
          updateTransportUI();
        }
      }
    });

    document.getElementById('odTrackTableBody').addEventListener('click', function (e) {
      var unpatchBtn = e.target && e.target.closest ? e.target.closest('button[data-unpatch-src]') : null;
      if (unpatchBtn) {
        var sid = unpatchBtn.getAttribute('data-unpatch-src');
        var cid = unpatchBtn.getAttribute('data-unpatch-ch');
        var updated = dsp.removeSourceTarget(sid, cid);
        if (updated && !updated.isDemo) idbUpdateTargets(sid, updated.targets);
        renderTrackMapperList();
        updateTransportUI();
        return;
      }
      var remBtn = e.target && e.target.closest ? e.target.closest('button[data-remove-src]') : null;
      if (remBtn) {
        var rsid = remBtn.getAttribute('data-remove-src');
        dsp.removeSource(rsid);
        idbDeleteTrack(rsid);
        renderTrackMapperList();
        updateTransportUI();
      }
    });

    if (!uiTicker) {
      uiTicker = setInterval(function () {
        if (dsp.isPlaying || (dsp.lastOutputDb && dsp.lastOutputDb > -80)) updateTransportUI();
      }, 100);
    }

    // Desbloqueio automático do AudioContext no primeiro clique do usuário
    window.addEventListener('pointerdown', function () {
      if (dsp.ctx && dsp.ctx.state === 'suspended') {
        try { dsp.ctx.resume(); } catch (e) {}
      }
    }, { passive: true });

    window.addEventListener('keydown', function (e) {
      var tag = (e.target && e.target.tagName) ? e.target.tagName.toUpperCase() : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        e.stopImmediatePropagation();
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        e.stopImmediatePropagation();
        document.getElementById('odBtnPlay').click();
        return;
      }
      if (e.code === 'Escape') {
        closeTrackMapper();
        closePresetsModal();
        closeAudioModal();
      }
    }, true);

    updateTransportUI();
  }

  window.__OFFLINE_ON_GUI_READY__ = function () {
    guiIsReady = true;
    mountOfflineUI();
    if (typeof settings !== 'undefined') {
      settings.drawRate = Math.max(2, Number(settings.drawRate) || 1);
      settings.disableShadows = true;
      settings.disableVUghost = true;
      settings.disableVUpeak = true;
    }
    window.__OFFLINE_FRAME_INTERVAL_MS__ = 1000 / 30;
    applyScale(window.__OFFLINE_SCALE__ || 1);
    if (receiveFn) {
      pushFullStateToUI();
      if (typeof window.drawAll === 'function') {
        try { window.drawAll('offline-boot'); } catch (e) {}
      }
    }
    refreshAuxMonitorOptions();
    restoreSavedAudioTracks();
  };

  window.__UI24R_OFFLINE_API__ = {
    dsp: dsp,
    parseAndApplyBackupJson: parseAndApplyBackupJson,
    buildBackupExportObject: buildBackupExportObject,
    openTrackMapper: openTrackMapper,
    openPresetsModal: openPresetsModal,
    applyAbsoluteEntries: applyAbsoluteEntries,
    applyChannelPresetToTarget: applyChannelPresetToTarget
  };
})();
