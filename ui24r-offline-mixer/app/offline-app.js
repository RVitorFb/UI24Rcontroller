/**
 * Ui24R Offline Mixer — Virtual Socket Shim + IndexedDB Audio Persistence + Studio/Reaper Presets + Transport Bar
 * 100% Zero-Servidor (roda direto em file:// no Edge/Chrome --app ou navegador comum).
 */
(function () {
  'use strict';

  var STORAGE_STATE_KEY = 'UI24R_OFFLINE_STATE_V1';
  var STORAGE_PRESETS_KEY = 'UI24R_OFFLINE_PRESETS_V1';
  var STORAGE_SHOW_PRESETS_KEY = 'UI24R_OFFLINE_SHOW_PRESETS_V1';
  var STORAGE_SNAPSHOTS_KEY = 'UI24R_OFFLINE_SNAPSHOTS_V1';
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
  var showPresets = [];   // [{ id, name, scope, paramCount, entries, isUser }]
  var snapshotsData = {}; // showName -> { snapName: { setd, sets } }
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

  function stripPresetPrefix(name) {
    return String(name == null ? '' : name).replace(/^(?:u:|u_|f:|f_)+/i, '').trim();
  }

  function sanitizeUserPresetsMap(rawObj) {
    var out = {};
    if (!rawObj || typeof rawObj !== 'object') return out;
    for (var pType in rawObj) {
      if (!rawObj.hasOwnProperty(pType) || !rawObj[pType] || typeof rawObj[pType] !== 'object') continue;
      var cleanBucket = {};
      for (var rawName in rawObj[pType]) {
        if (!rawObj[pType].hasOwnProperty(rawName)) continue;
        var cleanName = stripPresetPrefix(rawName);
        if (!cleanName) continue;
        cleanBucket[cleanName] = rawObj[pType][rawName];
      }
      out[pType] = cleanBucket;
    }
    return out;
  }

  function upsertShowPreset(sp, overwrite) {
    if (!sp || typeof sp !== 'object' || !sp.name || !sp.entries || typeof sp.entries !== 'object') return false;
    var cleanName = stripPresetPrefix(sp.name);
    if (!cleanName) return false;
    var normalized = {
      id: sp.id || ('show_' + cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '_')),
      name: cleanName,
      scope: sp.scope || 'show',
      paramCount: sp.paramCount || Object.keys(sp.entries).length,
      entries: sp.entries,
      isUser: !!sp.isUser
    };
    var existingIdx = -1;
    for (var i = 0; i < showPresets.length; i++) {
      if (showPresets[i].name === cleanName || (sp.id && showPresets[i].id === sp.id)) {
        existingIdx = i;
        break;
      }
    }
    if (existingIdx >= 0) {
      if (!overwrite) return false;
      showPresets[existingIdx] = normalized;
    } else {
      showPresets.push(normalized);
    }
    // Espelha em Master Presets -> User (chm) para aparecer também dentro da mesa nativa
    if (!userPresets.chm) userPresets.chm = {};
    if (overwrite || !userPresets.chm[cleanName]) {
      userPresets.chm[cleanName] = {
        __presetKind: 'show',
        __mainMix: sp.entries
      };
    }
    return true;
  }

  // Carrega presets empacotados do Ui24R Studio (gerados dos áudios do Reaper) + presets locais/importados
  function mergeStudioPresetsBundle(bundle, overwrite) {
    if (!bundle || typeof bundle !== 'object') return 0;
    var added = 0;
    var presetBuckets = [bundle.nativeChannelPresets, bundle.userPresets];
    for (var bIdx = 0; bIdx < presetBuckets.length; bIdx++) {
      var ncp = presetBuckets[bIdx];
      if (!ncp || typeof ncp !== 'object') continue;
      for (var pType in ncp) {
        if (!ncp.hasOwnProperty(pType) || !ncp[pType] || typeof ncp[pType] !== 'object') continue;
        if (!userPresets[pType]) userPresets[pType] = {};
        for (var rawName in ncp[pType]) {
          if (!ncp[pType].hasOwnProperty(rawName)) continue;
          var pName = stripPresetPrefix(rawName);
          if (!pName) continue;
          if (overwrite || !userPresets[pType][pName]) {
            userPresets[pType][pName] = ncp[pType][rawName];
            added++;
          }
        }
      }
    }

    var showLists = [];
    if (Array.isArray(bundle.presets)) showLists.push(bundle.presets);
    if (Array.isArray(bundle.showPresets)) showLists.push(bundle.showPresets);
    for (var sIdx = 0; sIdx < showLists.length; sIdx++) {
      var list = showLists[sIdx];
      for (var j = 0; j < list.length; j++) {
        var sp = list[j];
        if (sp && sp.entries && sp.name) {
          var item = Object.assign({}, sp, overwrite ? { isUser: true } : {});
          if (upsertShowPreset(item, !!overwrite)) added++;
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

  function saveUserPresets() {
    try {
      localStorage.setItem(STORAGE_PRESETS_KEY, JSON.stringify(userPresets));
    } catch (e) {}
  }

  function saveShowPresets() {
    try {
      localStorage.setItem(STORAGE_SHOW_PRESETS_KEY, JSON.stringify(showPresets));
    } catch (e) {}
  }

  function saveSnapshotsStore() {
    try {
      localStorage.setItem(STORAGE_SNAPSHOTS_KEY, JSON.stringify({
        lists: stateLists,
        data: snapshotsData
      }));
    } catch (e) {}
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

    // Restaura Shows e Snapshots salvos localmente
    snapshotsData = {};
    try {
      var snapRaw = localStorage.getItem(STORAGE_SNAPSHOTS_KEY);
      if (snapRaw) {
        var snapParsed = JSON.parse(snapRaw);
        if (snapParsed && snapParsed.lists) stateLists = snapParsed.lists;
        if (snapParsed && snapParsed.data) snapshotsData = snapParsed.data;
      }
    } catch (e) {}

    // Limpa MUTE GROUPS / MUTE ALL ativos na captura padrão da igreja (4194309) para sair som imediatamente ao dar PLAY
    if (!loadedSaved || Number(stateSetd.mgmask) === 4194309) {
      stateSetd.mgmask = 0;
    }

    // Carrega presets salvos no localStorage (migrando chaves antigas com prefixo "u:" ou "u_") + merge dos presets do Studio/Reaper
    userPresets = {};
    showPresets = [];
    try {
      var pRaw = localStorage.getItem(STORAGE_PRESETS_KEY);
      if (pRaw) userPresets = sanitizeUserPresetsMap(JSON.parse(pRaw));
    } catch (e) {
      userPresets = {};
    }
    try {
      var spRaw = localStorage.getItem(STORAGE_SHOW_PRESETS_KEY);
      if (spRaw) {
        var parsedShows = JSON.parse(spRaw);
        if (Array.isArray(parsedShows)) {
          for (var si = 0; si < parsedShows.length; si++) {
            upsertShowPreset(parsedShows[si], true);
          }
        }
      }
    } catch (e) {}
    if (window.__UI24R_STUDIO_PRESETS__) {
      mergeStudioPresetsBundle(window.__UI24R_STUDIO_PRESETS__, false);
    }
    // Persiste migração limpa (caso existissem chaves antigas "u:Nome" que ficavam invisíveis)
    saveUserPresets();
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
          lines.push('SETD^' + k + '^' + numV);
          count++;
        }
      } else if (forcedType === 'SETS' || typeof rawVal === 'string') {
        var strV = String(rawVal);
        stateSets[k] = strV;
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

  function captureCurrentChannelPreset(chId) {
    var out = {};
    var prefix = chId + '.';
    var k;
    for (k in stateSetd) {
      if (!stateSetd.hasOwnProperty(k) || !k.startsWith(prefix)) continue;
      var rel = k.slice(chId.length); // começa com '.'
      if (
        rel.startsWith('.eq.') ||
        rel.startsWith('.dyn.') ||
        rel.startsWith('.gate.') ||
        rel.startsWith('.deesser.') ||
        rel === '.delay' ||
        /^\.fx\.[0-3]\.(value|post)$/.test(rel)
      ) {
        out[rel] = stateSetd[k];
      }
    }
    return stripMuteFromPreset(out);
  }

  function captureCurrentShowEntries() {
    var entries = {};
    var k;
    for (k in stateSetd) {
      if (!stateSetd.hasOwnProperty(k)) continue;
      if (k === 'mgmask' || k.endsWith('.mute') || k.endsWith('.forceunmute') || k.endsWith('.solo')) continue;
      if (/^(?:i|l|p|s|f|a|m)\./.test(k)) {
        entries[k] = { type: 'SETD', value: stateSetd[k] };
      }
    }
    for (k in stateSets) {
      if (!stateSets.hasOwnProperty(k)) continue;
      if (/^f\.[0-3]\.(prname|name)$/.test(k)) {
        entries[k] = { type: 'SETS', value: stateSets[k] };
      }
    }
    return entries;
  }

  function detectRelativePresetType(payload, explicitType) {
    if (explicitType && typeof explicitType === 'string') return explicitType;
    var keys = Object.keys(payload || {});
    var hasEq = false, hasDyn = false, hasGate = false, hasFxPar = false, hasMasterEq = false;
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k.indexOf('.eq.peak.l.') === 0 || k.indexOf('.dyn.l.') === 0) hasMasterEq = true;
      if (k.indexOf('.eq.') === 0) hasEq = true;
      if (k.indexOf('.dyn.') === 0) hasDyn = true;
      if (k.indexOf('.gate.') === 0) hasGate = true;
      if (/^\.par[1-6]$/.test(k)) hasFxPar = true;
    }
    if (hasFxPar) return 'fxrev';
    if (hasMasterEq) return 'chm';
    if (hasGate && !hasEq && !hasDyn) return 'gate';
    if (hasDyn && !hasEq && !hasGate) return 'dynch';
    if (hasEq && !hasDyn && !hasGate) return 'eqch';
    return 'ch';
  }

  function cleanFileNameToPresetName(fileName, fallback) {
    var raw = String(fileName || '').replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();
    return stripPresetPrefix(raw) || fallback || 'Preset Importado';
  }

  // ---- Importação e Exportação de Backups / Presets / studio-config.json ----
  function parseAndApplyBackupJson(rawText, fileName) {
    var obj = typeof rawText === 'string' ? JSON.parse(rawText) : rawText;
    if (!obj || typeof obj !== 'object') throw new Error('Arquivo JSON inválido.');

    // 1. Pacote de presets (studio-config.json ou exportação de presets do app offline)
    if (
      obj.nativeChannelPresets ||
      obj.userPresets ||
      Array.isArray(obj.showPresets) ||
      (Array.isArray(obj.presets) && !obj.setd)
    ) {
      var nPresets = mergeStudioPresetsBundle(obj, true);
      saveUserPresets();
      saveShowPresets();
      renderPresetsModal();
      return { type: 'presets', count: nPresets };
    }

    // 2. Preset único de Show ({ name, entries } ou { __mainMix })
    if ((obj.entries && typeof obj.entries === 'object' && !obj.setd) || (obj.__mainMix && typeof obj.__mainMix === 'object')) {
      var showEntries = obj.entries || obj.__mainMix;
      var spName = stripPresetPrefix(obj.name) || cleanFileNameToPresetName(fileName, 'Show Importado');
      upsertShowPreset({
        name: spName,
        entries: showEntries,
        paramCount: Object.keys(showEntries).length,
        isUser: true
      }, true);
      saveUserPresets();
      saveShowPresets();
      renderPresetsModal();
      var appliedCount = applyAbsoluteEntries(showEntries, null);
      return { type: 'show-preset', name: spName, count: appliedCount };
    }

    // 3. Preset único de Canal / EQ / Comp / Gate / FX (chaves relativas começando com ".")
    var wrappedPayload = (obj.preset && typeof obj.preset === 'object')
      ? obj.preset
      : ((obj.data && typeof obj.data === 'object' && !obj.data.setd) ? obj.data : obj);
    var relKeys = Object.keys(wrappedPayload).filter(function (k) { return k.startsWith('.') && !k.startsWith('__'); });
    if (relKeys.length >= 2 && !obj.setd && !obj.sets && !obj.mixerState) {
      var pType = detectRelativePresetType(wrappedPayload, obj.presetType || obj.type);
      var pName = stripPresetPrefix(obj.name) || cleanFileNameToPresetName(fileName, 'Preset Importado');
      var cleanPayload = stripMuteFromPreset(wrappedPayload);
      if (!userPresets[pType]) userPresets[pType] = {};
      userPresets[pType][pName] = cleanPayload;
      saveUserPresets();
      renderPresetsModal();
      return { type: 'single-preset', presetType: pType, name: pName, count: relKeys.length };
    }

    // 4. Backup / Mix completa ({ setd, sets } ou { mixerState } ou mapa plano de parâmetros)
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
      return parseAndApplyBackupJson(obj.mixerState, fileName);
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

    // Também registra a mix importada na lista de PRESETS (Show) se vier de um arquivo nomeado
    var savedPresetName = '';
    if (fileName || obj.name) {
      savedPresetName = stripPresetPrefix(obj.name) || cleanFileNameToPresetName(fileName, 'Mix Importada');
      var mixEntries = {};
      var ek;
      for (ek in newSetd) {
        if (!newSetd.hasOwnProperty(ek)) continue;
        if (ek === 'mgmask' || ek.endsWith('.mute') || ek.endsWith('.forceunmute') || ek.endsWith('.solo')) continue;
        mixEntries[ek] = { type: 'SETD', value: newSetd[ek] };
      }
      for (ek in newSets) {
        if (!newSets.hasOwnProperty(ek)) continue;
        if (ek === 'settings.block.pass') continue;
        mixEntries[ek] = { type: 'SETS', value: newSets[ek] };
      }
      if (Object.keys(mixEntries).length >= 10) {
        upsertShowPreset({
          name: savedPresetName,
          entries: mixEntries,
          paramCount: Object.keys(mixEntries).length,
          isUser: true
        }, true);
        saveUserPresets();
        saveShowPresets();
      }
    }

    dsp.loadState(getMergedState(), true);
    pushFullStateToUI();
    scheduleAutosave();
    if (typeof window.drawAll === 'function') {
      try { window.drawAll('offline-import'); } catch (e) {}
    }
    refreshAuxMonitorOptions();
    renderTrackMapperList();
    renderPresetsModal();
    return { type: 'mix', count: count, savedPresetName: savedPresetName };
  }

  function isProcessingSetdKey(k) {
    // Canais de entrada, Line, Player e Subgrupos: SOMENTE EQ, Comp/Dyn, Gate, De-esser, Delay e envios FX (value/post)
    if (/^(?:i|l|p|s)\.\d+\.(?:eq\.|dyn\.|gate\.|deesser\.|delay$|fx\.[0-3]\.(?:value|post)$)/.test(k)) {
      return true;
    }
    // 4 máquinas de FX (f.0..3): tipo da máquina, BPM, bypass, parâmetros par1..6 e EQ do retorno (sem fader/pan/mute/aux)
    if (/^f\.[0-3]\.(?:fxtype|bpm|bypass|par[1-6]|prmod|eq\..+)$/.test(k)) {
      return true;
    }
    return false;
  }

  function isProcessingSetsKey(k) {
    if (/^(?:i|l|p|s)\.\d+\.(?:eq|dyn|gate)\.prname$/.test(k)) return true;
    if (/^f\.[0-3]\.(?:prname|eq\.prname)$/.test(k)) return true;
    return false;
  }

  function buildProcessingExportObject() {
    var procSetd = {};
    var procSets = {};
    var k;
    for (k in stateSetd) {
      if (stateSetd.hasOwnProperty(k) && isProcessingSetdKey(k)) {
        procSetd[k] = stateSetd[k];
      }
    }
    for (k in stateSets) {
      if (stateSets.hasOwnProperty(k) && isProcessingSetsKey(k)) {
        procSets[k] = stateSets[k];
      }
    }
    return {
      schema: 'ui24r-studio-backup-v1',
      source: 'ui24r-offline-mixer',
      exportScope: 'processing-only',
      exportedAt: new Date().toISOString(),
      setd: procSetd,
      sets: procSets
    };
  }

  function buildBackupExportObject() {
    return {
      schema: 'ui24r-studio-backup-v1',
      source: 'ui24r-offline-mixer',
      exportScope: 'full-backup',
      exportedAt: new Date().toISOString(),
      setd: Object.assign({}, stateSetd),
      sets: Object.assign({}, stateSets)
    };
  }

  function triggerJsonDownload(dataObj, fileName) {
    var blob = new Blob([JSON.stringify(dataObj, null, 2)], { type: 'application/json' });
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
  }

  function makeDateStamp() {
    var now = new Date();
    return now.getFullYear() + '-' +
      String(now.getMonth() + 1).padStart(2, '0') + '-' +
      String(now.getDate()).padStart(2, '0') + '_' +
      String(now.getHours()).padStart(2, '0') + 'h' +
      String(now.getMinutes()).padStart(2, '0');
  }

  function downloadProcessingForChurch() {
    var data = buildProcessingExportObject();
    var totalParams = Object.keys(data.setd).length + Object.keys(data.sets).length;
    var fileName = 'ui24r-processamento_' + makeDateStamp() + '_so-proc.json';
    triggerJsonDownload(data, fileName);
    showToast('Só processamento exportado (' + totalParams + ' params: EQ, Gate, Comp e FX — sem ganhos, faders nem Auxes)!');
  }

  function downloadBackupForChurch() {
    var data = buildBackupExportObject();
    var fileName = 'ui24r-backup_' + makeDateStamp() + '_offline-mix.json';
    triggerJsonDownload(data, fileName);
    showToast('Backup COMPLETO exportado! Atenção: ao restaurar no Ui24R Studio inclui ganhos, faders e Auxes.', true);
  }

  function downloadPresetsJson() {
    var data = {
      schema: 'ui24r-offline-presets-v1',
      source: 'ui24r-offline-mixer',
      exportedAt: new Date().toISOString(),
      nativeChannelPresets: userPresets,
      presets: showPresets
    };
    var fileName = 'ui24r-presets_' + makeDateStamp() + '.json';
    triggerJsonDownload(data, fileName);
    showToast('Presets exportados em "' + fileName + '"! Importe pelo botão IMPORTAR em qualquer PC.');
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

    function emitPresetList(pType) {
      if (!receiveFn) return;
      var list = [];
      var factoryBucket = (typeof E_FACTORY_PRESETS !== 'undefined' && E_FACTORY_PRESETS && E_FACTORY_PRESETS[pType])
        ? E_FACTORY_PRESETS[pType]
        : null;
      if (factoryBucket) {
        var fKeys = Object.keys(factoryBucket);
        for (var fi = 0; fi < fKeys.length; fi++) list.push('f:' + fKeys[fi]);
      }
      var uBucket = userPresets[pType] || {};
      var uKeys = Object.keys(uBucket);
      for (var ui = 0; ui < uKeys.length; ui++) {
        list.push('u:' + stripPresetPrefix(uKeys[ui]));
      }
      receiveFn('PRESETLIST^' + pType + '^' + list.join('^'));
    }

    function emitShowLists(targetShow) {
      if (!receiveFn) return;
      var shows = (stateLists.shows && stateLists.shows.length) ? stateLists.shows : ['Default'];
      receiveFn('SHOWLIST^' + shows.join('^'));
      var sName = targetShow || stateSets['var.currentShow'] || shows[0];
      var snaps = (stateLists.snapshots && stateLists.snapshots[sName]) || ['Mix Igreja (Offline)'];
      receiveFn('SNAPSHOTLIST^' + sName + '^' + snaps.join('^'));
      var cues = (stateLists.cues && stateLists.cues[sName]) || [];
      receiveFn('CUELIST^' + sName + '^' + cues.join('^'));
    }

    if (raw.startsWith('PRESETLIST^')) {
      var pl = raw.split('^');
      emitPresetList(pl[1] || 'ch');
      return;
    }

    if (raw.startsWith('WRITEPRESET^')) {
      var wp = raw.split('^');
      var wType = wp[1] || 'ch';
      var wName = stripPresetPrefix(wp[2] || '');
      var wJson = wp.slice(3).join('^');
      if (!wName) return;
      try {
        var parsed = stripMuteFromPreset(JSON.parse(wJson));
        if (!userPresets[wType]) userPresets[wType] = {};
        userPresets[wType][wName] = parsed;
        saveUserPresets();
        renderPresetsModal();
        emitPresetList(wType);
        showToast('Preset "' + wName + '" salvo em USER (' + wType.toUpperCase() + ')!');
      } catch (e) {}
      return;
    }

    if (raw.startsWith('READPRESET^')) {
      var rp = raw.split('^');
      var rType = rp[1] || 'ch';
      var rRawName = rp[2] || '';
      var isFactory = /^f[:_]/i.test(rRawName);
      var rName = stripPresetPrefix(rRawName);
      var prefixedResp = (isFactory ? 'f:' : 'u:') + rName;
      var item = null;
      if (isFactory) {
        item = (typeof E_FACTORY_PRESETS !== 'undefined' && E_FACTORY_PRESETS && E_FACTORY_PRESETS[rType])
          ? E_FACTORY_PRESETS[rType][rName]
          : null;
      } else {
        item = (userPresets[rType] && userPresets[rType][rName]) || null;
      }
      if (item) {
        // Suporte especial aos Show Presets do Studio (chm com __mainMix)
        if (item.__mainMix && typeof item.__mainMix === 'object') {
          applyAbsoluteEntries(item.__mainMix, rName);
          if (receiveFn) receiveFn('READPRESET^' + rType + '^' + prefixedResp + '^{}');
        } else if (receiveFn) {
          receiveFn('READPRESET^' + rType + '^' + prefixedResp + '^' + JSON.stringify(stripMuteFromPreset(item)));
        }
      }
      return;
    }

    if (raw.startsWith('DELETEPRESET^')) {
      var dp = raw.split('^');
      var dType = dp[1] || 'ch';
      var dName = stripPresetPrefix(dp[2] || '');
      if (userPresets[dType] && userPresets[dType][dName]) {
        delete userPresets[dType][dName];
        saveUserPresets();
        renderPresetsModal();
        emitPresetList(dType);
        showToast('Preset "' + dName + '" removido.');
      }
      return;
    }

    if (raw.startsWith('RENAMEPRESET^')) {
      var rnp = raw.split('^');
      var rnType = rnp[1] || 'ch';
      var rnOld = stripPresetPrefix(rnp[2] || '');
      var rnNew = stripPresetPrefix(rnp[3] || '');
      if (rnOld && rnNew && userPresets[rnType] && userPresets[rnType][rnOld]) {
        userPresets[rnType][rnNew] = userPresets[rnType][rnOld];
        delete userPresets[rnType][rnOld];
        saveUserPresets();
        renderPresetsModal();
        emitPresetList(rnType);
        showToast('Preset renomeado para "' + rnNew + '".');
      }
      return;
    }

    if (raw === 'SHOWLIST') {
      emitShowLists();
      return;
    }

    if (raw.startsWith('SNAPSHOTLIST^') || raw.startsWith('SNAPLIST^')) {
      var showN = raw.split('^')[1] || stateSets['var.currentShow'] || 'Default';
      var sList = (stateLists.snapshots && stateLists.snapshots[showN]) || ['Mix Igreja (Offline)'];
      if (receiveFn) receiveFn('SNAPSHOTLIST^' + showN + '^' + sList.join('^'));
      return;
    }

    if (raw.startsWith('CUELIST^')) {
      var showC = raw.split('^')[1] || stateSets['var.currentShow'] || 'Default';
      var cList = (stateLists.cues && stateLists.cues[showC]) || [];
      if (receiveFn) receiveFn('CUELIST^' + showC + '^' + cList.join('^'));
      return;
    }

    if (raw.startsWith('CREATESHOW^')) {
      var csName = raw.split('^')[1] || '';
      if (csName) {
        if (!Array.isArray(stateLists.shows)) stateLists.shows = ['Default'];
        if (stateLists.shows.indexOf(csName) === -1) stateLists.shows.push(csName);
        if (!stateLists.snapshots) stateLists.snapshots = {};
        if (!stateLists.snapshots[csName]) stateLists.snapshots[csName] = ['* Init *'];
        if (!snapshotsData[csName]) snapshotsData[csName] = {};
        snapshotsData[csName]['* Init *'] = { setd: Object.assign({}, stateSetd), sets: Object.assign({}, stateSets) };
        saveSnapshotsStore();
        emitShowLists(csName);
        showToast('Show "' + csName + '" criado!');
      }
      return;
    }

    if (raw.startsWith('LOADSHOW^')) {
      var lsName = raw.split('^')[1] || 'Default';
      stateSets['var.currentShow'] = lsName;
      if (receiveFn) receiveFn('SETS^var.currentShow^' + lsName);
      emitShowLists(lsName);
      scheduleAutosave();
      return;
    }

    if (raw.startsWith('SAVESHOW^')) {
      var svShow = raw.split('^')[1] || stateSets['var.currentShow'] || 'Default';
      if (!snapshotsData[svShow]) snapshotsData[svShow] = {};
      snapshotsData[svShow]['__show__'] = { setd: Object.assign({}, stateSetd), sets: Object.assign({}, stateSets) };
      saveSnapshotsStore();
      scheduleAutosave();
      showToast('Show "' + svShow + '" salvo localmente!');
      return;
    }

    if (raw.startsWith('SAVESNAPSHOT^')) {
      var ssp = raw.split('^');
      var ssShow = ssp[1] || stateSets['var.currentShow'] || 'Default';
      var ssName = ssp[2] || '';
      if (ssName) {
        if (!stateLists.snapshots) stateLists.snapshots = {};
        if (!Array.isArray(stateLists.snapshots[ssShow])) stateLists.snapshots[ssShow] = [];
        if (stateLists.snapshots[ssShow].indexOf(ssName) === -1) stateLists.snapshots[ssShow].push(ssName);
        if (!snapshotsData[ssShow]) snapshotsData[ssShow] = {};
        snapshotsData[ssShow][ssName] = { setd: Object.assign({}, stateSetd), sets: Object.assign({}, stateSets) };
        stateSets['var.currentShow'] = ssShow;
        stateSets['var.currentSnapshot'] = ssName;
        saveSnapshotsStore();
        if (receiveFn) {
          receiveFn('SETS^var.currentSnapshot^' + ssName);
          receiveFn('SNAPSHOTLIST^' + ssShow + '^' + stateLists.snapshots[ssShow].join('^'));
        }
        showToast('Snapshot "' + ssName + '" salvo em "' + ssShow + '"!');
      }
      return;
    }

    if (raw.startsWith('LOADSNAPSHOT^')) {
      var lsp = raw.split('^');
      var lsShow = lsp[1] || stateSets['var.currentShow'] || 'Default';
      var lsSnap = lsp[2] || '';
      var snapObj = snapshotsData[lsShow] && snapshotsData[lsShow][lsSnap];
      if (snapObj && snapObj.setd) {
        Object.assign(stateSetd, normalizeSetdMap(snapObj.setd));
        if (snapObj.sets) Object.assign(stateSets, snapObj.sets);
        stateSets['var.currentShow'] = lsShow;
        stateSets['var.currentSnapshot'] = lsSnap;
        dsp.loadState(getMergedState(), true);
        pushFullStateToUI();
        scheduleAutosave();
        if (typeof window.drawAll === 'function') {
          try { window.drawAll('snapshot-load'); } catch (e) {}
        }
        showToast('Snapshot "' + lsSnap + '" carregado!');
      } else {
        showToast('Snapshot "' + lsSnap + '" não possui dados gravados ainda.', true);
      }
      return;
    }

    if (raw.startsWith('DELETESNAPSHOT^')) {
      var dspCmd = raw.split('^');
      var dsShow = dspCmd[1] || 'Default';
      var dsName = dspCmd[2] || '';
      if (stateLists.snapshots && Array.isArray(stateLists.snapshots[dsShow])) {
        stateLists.snapshots[dsShow] = stateLists.snapshots[dsShow].filter(function (x) { return x !== dsName; });
      }
      if (snapshotsData[dsShow]) delete snapshotsData[dsShow][dsName];
      saveSnapshotsStore();
      emitShowLists(dsShow);
      return;
    }

    if (raw === 'USBMOUNTS') {
      if (receiveFn) receiveFn('USBMOUNTS^LOCAL-PC');
      return;
    }

    if (raw === 'IMPORTPRESETS') {
      var impInput = document.getElementById('odMixFileInput');
      if (impInput) { impInput.value = ''; impInput.click(); }
      return;
    }

    if (raw.startsWith('EXPORTPRESETS^')) {
      downloadPresetsJson();
      return;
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
    var bypassBtn = document.getElementById('odBtnBypassAll');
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
    if (bypassBtn) {
      var isByp = !!st.globalBypass;
      bypassBtn.textContent = isByp ? '🔇 SEM PROC' : '⚡ PROC ON';
      bypassBtn.classList.toggle('is-bypassed', isByp);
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
    var otherSec = document.getElementById('odOtherPresetsSection');
    var otherBox = document.getElementById('odOtherPresetsGrid');
    var chTargetSel = document.getElementById('odPresetTargetCh');
    if (!showBox || !chBox || !chTargetSel) return;

    var chNames = getChannelNamesMap();
    var prevVal = chTargetSel.value;
    var currentSelCh = (window.selectedStrip && window.selectedStrip.name && window.selectedStrip.name.startsWith('i.'))
      ? window.selectedStrip.name.slice(0, -1)
      : (prevVal || 'i.0');
    var opts = [];
    for (var i = 0; i < 24; i++) {
      var id = 'i.' + i;
      opts.push('<option value="' + id + '"' + (id === currentSelCh ? ' selected' : '') + '>CH ' + (i + 1) + ' — ' + escapeHtml(chNames[id]) + '</option>');
    }
    chTargetSel.innerHTML = opts.join('');

    // 1. Presets de Show Completo (Studio/Reaper + Salvos/Importados)
    if (showPresets.length) {
      showBox.innerHTML = showPresets.map(function (sp, idx) {
        var pCount = sp.paramCount || Object.keys(sp.entries || {}).length;
        var badge = sp.isUser ? ' <span class="od-badge">SALVO</span>' : '';
        var delBtn = sp.isUser
          ? '<button class="od-btn od-btn-danger od-preset-del" data-del-show="' + idx + '" title="Apagar este preset">×</button>'
          : '';
        return '<div class="od-preset-card">' +
          '<div class="od-preset-card-head">' +
            '<div class="od-preset-card-title">' + escapeHtml(sp.name) + badge + '</div>' +
            delBtn +
          '</div>' +
          '<div class="od-preset-card-meta">' + pCount + ' parâmetros · Sem alterar mutes</div>' +
          '<button class="od-btn od-btn-gold" data-apply-show="' + idx + '" style="height:28px;font-size:12px;">APLICAR NA MESA</button>' +
        '</div>';
      }).join('');
    } else {
      showBox.innerHTML = '<div class="od-empty-state">Nenhum preset de show encontrado.</div>';
    }

    // 2. Presets de Canal Individuais (Reaper + Salvos na mesa/modal)
    var chBucket = userPresets.ch || {};
    var chKeys = Object.keys(chBucket);
    if (chKeys.length) {
      chBox.innerHTML = chKeys.map(function (name) {
        var count = Object.keys(chBucket[name] || {}).length;
        return '<div class="od-preset-card">' +
          '<div class="od-preset-card-head">' +
            '<div class="od-preset-card-title">' + escapeHtml(name) + '</div>' +
            '<button class="od-btn od-btn-danger od-preset-del" data-del-user-type="ch" data-del-user-name="' + escapeHtml(name) + '" title="Apagar preset">×</button>' +
          '</div>' +
          '<div class="od-preset-card-meta">Canal (EQ + Comp + Gate) · ' + count + ' parâmetros</div>' +
          '<button class="od-btn od-btn-accent" data-apply-ch-preset="' + escapeHtml(name) + '" style="height:28px;font-size:12px;">APLICAR NO CANAL</button>' +
        '</div>';
      }).join('');
    } else {
      chBox.innerHTML = '<div class="od-empty-state">Nenhum preset de canal encontrado.</div>';
    }

    // 3. Outros presets salvos na mesa nativa (EQ, Comp, Gate, FX, Master, Aux)
    if (otherSec && otherBox) {
      var typeLabels = {
        eqch: 'EQ Canal', eqaux: 'EQ Aux', eqm: 'EQ Master',
        dynch: 'Comp Canal', dynaux: 'Comp Aux', dynm: 'Comp Master',
        gate: 'Gate', fxrev: 'FX Reverb', fxdel: 'FX Delay', fxcho: 'FX Chorus', fxroom: 'FX Room',
        chm: 'Master / Show', chaux: 'Aux'
      };
      var otherCards = [];
      for (var tKey in userPresets) {
        if (!userPresets.hasOwnProperty(tKey) || tKey === 'ch') continue;
        var bucket = userPresets[tKey] || {};
        var names = Object.keys(bucket);
        for (var ni = 0; ni < names.length; ni++) {
          var oName = names[ni];
          var oPayload = bucket[oName];
          if (!oPayload || typeof oPayload !== 'object') continue;
          // Evita duplicar os Show Presets que já estão na 1ª seção
          if (tKey === 'chm' && oPayload.__presetKind === 'show') continue;
          var oCount = Object.keys(oPayload).length;
          var canApplyToCh = (tKey === 'eqch' || tKey === 'dynch' || tKey === 'gate');
          var canApplyMaster = (tKey === 'chm' || tKey === 'eqm' || tKey === 'dynm');
          var applyBtnHtml = '';
          if (canApplyToCh) {
            applyBtnHtml = '<button class="od-btn od-btn-accent" data-apply-other-type="' + escapeHtml(tKey) + '" data-apply-other-name="' + escapeHtml(oName) + '" style="height:26px;font-size:11px;">APLICAR NO CANAL</button>';
          } else if (canApplyMaster) {
            applyBtnHtml = '<button class="od-btn od-btn-gold" data-apply-other-type="' + escapeHtml(tKey) + '" data-apply-other-name="' + escapeHtml(oName) + '" style="height:26px;font-size:11px;">APLICAR NO MASTER</button>';
          } else {
            applyBtnHtml = '<div class="od-preset-card-meta" style="color:#7fc8d6;">Disponível na aba USER da mesa (' + escapeHtml(typeLabels[tKey] || tKey) + ')</div>';
          }
          otherCards.push(
            '<div class="od-preset-card">' +
              '<div class="od-preset-card-head">' +
                '<div class="od-preset-card-title">' + escapeHtml(oName) + ' <span class="od-badge">' + escapeHtml(typeLabels[tKey] || tKey.toUpperCase()) + '</span></div>' +
                '<button class="od-btn od-btn-danger od-preset-del" data-del-user-type="' + escapeHtml(tKey) + '" data-del-user-name="' + escapeHtml(oName) + '" title="Apagar preset">×</button>' +
              '</div>' +
              '<div class="od-preset-card-meta">' + oCount + ' parâmetros</div>' +
              applyBtnHtml +
            '</div>'
          );
        }
      }
      if (otherCards.length) {
        otherSec.style.display = 'block';
        otherBox.innerHTML = otherCards.join('');
      } else {
        otherSec.style.display = 'none';
        otherBox.innerHTML = '';
      }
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
        '<button id="odBtnBypassAll" class="od-btn od-btn-proc" title="Liga/desliga TODO o processamento (EQ, Gate, Comp, De-esser, Delay e FX) de todos os canais para comparar Antes/Depois (Atalho: tecla B)">⚡ PROC ON</button>' +
        '<button id="odBtnPresets" class="od-btn od-btn-accent" title="Aplicar presets do Studio / Reaper (Show Completo e 13 Canais)">PRESETS</button>' +
        '<button id="odBtnLoadMix" class="od-btn" title="Carregar Backup JSON, Preset ou studio-config.json">IMPORTAR</button>' +
        '<button id="odBtnSaveProc" class="od-btn od-btn-safe" title="Exportar JSON SEGURO somente com processamento (EQ, Gate, Comp, De-esser e FX) — NÃO mexe em ganhos, +48V, faders, mutes, Auxes nem Master">SÓ PROC ⬇</button>' +
        '<button id="odBtnSaveMix" class="od-btn od-btn-gold" title="Exportar Backup COMPLETO da mesa (inclui ganhos, +48V, faders, mutes e Auxes)">SALVAR P/ MESA</button>' +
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

    // Modal Presets do Studio / Reaper + Presets do Usuário
    var pModal = document.createElement('div');
    pModal.id = 'odPresetsModal';
    pModal.className = 'od-modal-backdrop';
    pModal.innerHTML =
      '<div class="od-modal">' +
        '<div class="od-modal-header">' +
          '<div>' +
            '<div class="od-modal-title">Presets — Studio / Reaper &amp; Meus Presets</div>' +
            '<div class="od-modal-sub">Todos os presets salvos e importados também aparecem nativamente na aba <strong>USER</strong> dentro dos menus de Preset da mesa.</div>' +
          '</div>' +
          '<button id="odPresetsClose" class="od-btn od-btn-danger">FECHAR</button>' +
        '</div>' +
        '<div class="od-modal-body">' +
          '<div class="od-preset-section">' +
            '<div class="od-preset-section-title">Show Completo (Processamento + 4 FX + Mix PA)</div>' +
            '<div style="margin-bottom:10px;display:flex;gap:8px;flex-wrap:wrap;">' +
              '<button id="odApplyAllShow" class="od-btn od-btn-gold">⚡ APLICAR SHOW COMPLETO</button>' +
              '<button id="odSaveCurrentShowPreset" class="od-btn od-btn-accent">💾 SALVAR MIX ATUAL COMO PRESET</button>' +
              '<button id="odModalImportPreset" class="od-btn">📥 IMPORTAR JSON</button>' +
              '<button id="odModalExportProc" class="od-btn od-btn-safe" title="Exporta EQ, Gate, Comp e FX sem mexer em ganhos, faders ou Auxes">🎛️ EXPORTAR SÓ PROC</button>' +
              '<button id="odModalExportPresets" class="od-btn">📤 EXPORTAR PRESETS</button>' +
            '</div>' +
            '<div id="odShowPresetsGrid" class="od-preset-grid"></div>' +
          '</div>' +
          '<div class="od-preset-section">' +
            '<div class="od-preset-section-title" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">' +
              '<span>Presets de Canal Individuais</span>' +
              '<span style="display:inline-flex;align-items:center;gap:6px;font-weight:400;color:#c7cdd8;">' +
                'Canal: <select id="odPresetTargetCh" class="od-ch-select"></select>' +
                '<button id="odSaveCurrentChPreset" class="od-btn od-btn-accent" style="height:28px;font-size:11px;">💾 SALVAR CANAL</button>' +
              '</span>' +
            '</div>' +
            '<div id="odChannelPresetsGrid" class="od-preset-grid"></div>' +
          '</div>' +
          '<div id="odOtherPresetsSection" class="od-preset-section" style="display:none;">' +
            '<div class="od-preset-section-title">Outros Presets Salvos na Mesa (EQ / Comp / Gate / FX / Master)</div>' +
            '<div id="odOtherPresetsGrid" class="od-preset-grid"></div>' +
          '</div>' +
        '</div>' +
        '<div class="od-modal-footer">' +
          '<span style="font-family:Segoe UI,Arial,sans-serif;font-size:12px;color:#939ba8;">Dica: presets salvos na mesa (menu Presets → USER) ou importados via JSON aparecem automaticamente aqui.</span>' +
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

    document.getElementById('odBtnBypassAll').onclick = function () {
      var nowBypassed = dsp.setGlobalBypass(!dsp.globalBypass);
      updateTransportUI();
      if (nowBypassed) {
        showToast('🔇 BYPASS TOTAL ATIVO — Áudio cru (sem EQ, Gate, Comp, De-esser, Delay e FX). Aperte B ou clique novamente para voltar.', true);
      } else {
        showToast('⚡ PROCESSAMENTO LIGADO — EQ, Gate, Comp, De-esser, Delay e FX restaurados!');
      }
    };

    document.getElementById('odBtnPresets').onclick = openPresetsModal;
    document.getElementById('odPresetsClose').onclick = closePresetsModal;
    document.getElementById('odPresetsDone').onclick = closePresetsModal;
    pModal.onclick = function (e) { if (e.target === pModal) closePresetsModal(); };

    document.getElementById('odApplyAllShow').onclick = function () {
      var total = 0;
      for (var i = 0; i < showPresets.length; i++) {
        if (showPresets[i] && !showPresets[i].isUser && showPresets[i].entries) {
          total += applyAbsoluteEntries(showPresets[i].entries);
        }
      }
      closePresetsModal();
      showToast('Show Completo aplicado (Processamento + 4 FX + Mix PA: ' + total + ' parâmetros)!');
    };

    document.getElementById('odSaveCurrentShowPreset').onclick = function () {
      var name = prompt('Nome do novo Preset de Show / Mix:');
      if (!name || !name.trim()) return;
      var clean = stripPresetPrefix(name);
      var entries = captureCurrentShowEntries();
      upsertShowPreset({
        name: clean,
        entries: entries,
        paramCount: Object.keys(entries).length,
        isUser: true
      }, true);
      saveUserPresets();
      saveShowPresets();
      renderPresetsModal();
      showToast('Preset de Show "' + clean + '" salvo (' + Object.keys(entries).length + ' parâmetros)!');
    };

    document.getElementById('odSaveCurrentChPreset').onclick = function () {
      var chSel = document.getElementById('odPresetTargetCh');
      var targetCh = chSel ? chSel.value : 'i.0';
      var chLabel = stateSets[targetCh + '.name'] || targetCh.toUpperCase();
      var name = prompt('Nome do Preset para o canal ' + chLabel + ':', chLabel + ' (Custom)');
      if (!name || !name.trim()) return;
      var clean = stripPresetPrefix(name);
      var payload = captureCurrentChannelPreset(targetCh);
      if (!userPresets.ch) userPresets.ch = {};
      userPresets.ch[clean] = payload;
      saveUserPresets();
      renderPresetsModal();
      showToast('Preset de Canal "' + clean + '" salvo em USER e neste painel!');
    };

    document.getElementById('odModalImportPreset').onclick = function () {
      var inp = document.getElementById('odMixFileInput');
      if (inp) { inp.value = ''; inp.click(); }
    };

    document.getElementById('odModalExportProc').onclick = downloadProcessingForChurch;
    document.getElementById('odModalExportPresets').onclick = downloadPresetsJson;

    pModal.addEventListener('click', function (e) {
      var delShowBtn = e.target && e.target.closest ? e.target.closest('button[data-del-show]') : null;
      if (delShowBtn) {
        var dIdx = parseInt(delShowBtn.getAttribute('data-del-show'), 10);
        var targetSp = showPresets[dIdx];
        if (targetSp && confirm('Apagar o preset de show "' + targetSp.name + '"?')) {
          showPresets.splice(dIdx, 1);
          if (userPresets.chm && userPresets.chm[targetSp.name]) delete userPresets.chm[targetSp.name];
          saveUserPresets();
          saveShowPresets();
          renderPresetsModal();
          showToast('Preset "' + targetSp.name + '" removido.');
        }
        return;
      }
      var delUserBtn = e.target && e.target.closest ? e.target.closest('button[data-del-user-type]') : null;
      if (delUserBtn) {
        var duType = delUserBtn.getAttribute('data-del-user-type');
        var duName = delUserBtn.getAttribute('data-del-user-name');
        if (duType && duName && userPresets[duType] && userPresets[duType][duName]) {
          if (confirm('Apagar o preset "' + duName + '"?')) {
            delete userPresets[duType][duName];
            saveUserPresets();
            renderPresetsModal();
            showToast('Preset "' + duName + '" removido.');
          }
        }
        return;
      }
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
        return;
      }
      var oBtn = e.target && e.target.closest ? e.target.closest('button[data-apply-other-type]') : null;
      if (oBtn) {
        var oType = oBtn.getAttribute('data-apply-other-type');
        var oName = oBtn.getAttribute('data-apply-other-name');
        var oPayload = userPresets[oType] && userPresets[oType][oName];
        if (oPayload) {
          if (oPayload.__mainMix && typeof oPayload.__mainMix === 'object') {
            applyAbsoluteEntries(oPayload.__mainMix, oName);
            closePresetsModal();
          } else if (oType === 'chm' || oType === 'eqm' || oType === 'dynm') {
            applyChannelPresetToTarget('m', oPayload, oName);
          } else {
            var chSel2 = document.getElementById('odPresetTargetCh');
            var targetCh2 = chSel2 ? chSel2.value : 'i.0';
            applyChannelPresetToTarget(targetCh2, oPayload, oName);
          }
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
          var res = parseAndApplyBackupJson(reader.result, file.name);
          if (res.type === 'presets') {
            openPresetsModal();
            showToast(res.count + ' preset(s) importado(s)! Veja abaixo em PRESETS e na aba USER da mesa.');
          } else if (res.type === 'show-preset') {
            openPresetsModal();
            showToast('Show Preset "' + res.name + '" importado, salvo em PRESETS e aplicado (' + res.count + ' parâmetros)!');
          } else if (res.type === 'single-preset') {
            openPresetsModal();
            showToast('Preset "' + res.name + '" importado e salvo em PRESETS (' + res.presetType.toUpperCase() + ' / USER)!');
          } else {
            var extraMsg = res.savedPresetName ? (' e salvo em PRESETS como "' + res.savedPresetName + '"') : '';
            showToast('Mix carregada (' + res.count + ' parâmetros)' + extraMsg + '!');
          }
        } catch (err) {
          showToast('Erro ao carregar JSON: ' + (err.message || err), true);
        }
      };
      reader.readAsText(file);
    };

    document.getElementById('odBtnSaveProc').onclick = downloadProcessingForChurch;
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
        if (document.hidden) return;
        if (dsp.isPlaying || (dsp.lastOutputDb && dsp.lastOutputDb > -80)) updateTransportUI();
      }, 200);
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
      if (e.code === 'KeyB' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        e.stopImmediatePropagation();
        var bBtn = document.getElementById('odBtnBypassAll');
        if (bBtn) bBtn.click();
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
      settings.drawRate = Math.max(2, Number(settings.drawRate) || 2);
      settings.disableShadows = true;
      settings.disableVUghost = true;
      settings.disableVUpeak = true;
    }

    // Corrige bug original da Ui24R: evita 480+ setTimeout/regTick em VUMeters ocultos e aplica disableVUghost de verdade
    if (typeof VUMeter !== 'undefined' && VUMeter.prototype && !VUMeter.prototype.__offlinePatched) {
      var origSetValueExt = VUMeter.prototype.setValueExt;
      VUMeter.prototype.disableVUghost = true;
      VUMeter.prototype.setValueExt = function (a, b) {
        if (settings.disableVUs) return;
        if (!this.globalEnabled()) {
          this.value = this.valueBg = b < 0 ? 0 : (b > 4 ? 4 : b);
          this.ghostValue = this.ghostValueBg = 0;
          if (this.ptimer) { clearTimeout(this.ptimer); this.ptimer = null; }
          return;
        }
        return origSetValueExt.call(this, a, b);
      };
      VUMeter.prototype.__offlinePatched = true;
    }

    window.__OFFLINE_FRAME_INTERVAL_MS__ = 1000 / 20;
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
    buildProcessingExportObject: buildProcessingExportObject,
    downloadProcessingForChurch: downloadProcessingForChurch,
    openTrackMapper: openTrackMapper,
    openPresetsModal: openPresetsModal,
    applyAbsoluteEntries: applyAbsoluteEntries,
    applyChannelPresetToTarget: applyChannelPresetToTarget,
    setGlobalBypass: function (v) { return dsp.setGlobalBypass(v); }
  };
})();
