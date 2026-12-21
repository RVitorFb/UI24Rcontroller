'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function defaultNativeMuteTargets() {
  return {
    '0': { master: true, auxes: [] },
    '1': { master: true, auxes: [] },
    '2': { master: true, auxes: [] },
    '3': { master: true, auxes: [] },
    '4': { master: true, auxes: [] },
    '5': { master: true, auxes: [] }
  };
}

function defaultConfig() {
  return {
    version: 2,
    connection: {
      mode: 'simulator', // 'simulator' | 'live'
      mixerHost: '192.168.1.10',
      mixerPort: 80,
      autoBackupOnLiveConnect: true
    },
    performance: {
      filterRtaByDefault: true,
      vuThrottleMs: 45,
      rtaThrottleMs: 65
    },
    liveHud: {
      enabled: true,
      buttonName: 'MIX LIVE', // Nome personalizado do botão de acesso rápido à Mix da Live
      liveMixAux: 8,          // Aux aberto pelo botão (0-based, padrão AUX 9 = LIVE L)
      auxLeft: 8,             // AUX 9 (0-based)
      auxRight: 9,            // AUX 10 (0-based)
      label: 'LIVE',
      silenceThresholdDb: -55,
      silenceSeconds: 8,
      clipThreshold: 0.99
    },
    safety: {
      confirmMuteAll: true,
      confirmPhantom: true,
      confirmLoadSnapshot: true,
      protectMasterFader: true,
      lockedAuxes: []
    },
    ambientFade: {
      channels: ['p.0', 'p.1'],
      dimDb: -15,
      fadeMs: 2200
    },
    vipMic: {
      channel: 'i.8',       // padrão: PASTOR
      includeMaster: true,
      auxes: [8, 9],        // padrão: LIVE L e LIVE R
      stepDb: 2
    },
    talkbackPtt: {
      channel: 'i.4',       // padrão: TALK JULIO
      auxes: [0, 1, 2, 3, 4, 5, 6] // padrão: retornos de palco (sem Sub e sem Live!)
    },
    remoteAccess: {
      password: '',
      requirePasswordRemote: true,
      sessionSecret: crypto.randomBytes(24).toString('hex')
    },
    // Destinos configuráveis diretamente na tela MUTES original para os 6 Mute Groups da barra azul!
    nativeMuteTargets: defaultNativeMuteTargets(),
    // Mantido para compatibilidade / grupos extras via API
    smartMutes: [],
    ducking: {
      enabled: false,
      triggerChannel: 'i.4',
      // Suporte nativo a MÚLTIPLOS canais de Talkback como gatilho simultâneo!
      triggerChannels: ['i.4', 'i.12', 'i.17'],
      auxConfigs: {
        '0': { enabled: false, thresholdDb: -32, reductionDb: -12, attackMs: 60, holdMs: 350, releaseMs: 600, targetChannels: [] },
        '1': { enabled: false, thresholdDb: -32, reductionDb: -12, attackMs: 60, holdMs: 350, releaseMs: 600, targetChannels: [] },
        '2': { enabled: false, thresholdDb: -32, reductionDb: -12, attackMs: 60, holdMs: 350, releaseMs: 600, targetChannels: [] },
        '3': { enabled: false, thresholdDb: -32, reductionDb: -12, attackMs: 60, holdMs: 350, releaseMs: 600, targetChannels: [] },
        '4': { enabled: false, thresholdDb: -32, reductionDb: -12, attackMs: 60, holdMs: 350, releaseMs: 600, targetChannels: [] },
        '5': { enabled: false, thresholdDb: -32, reductionDb: -12, attackMs: 60, holdMs: 350, releaseMs: 600, targetChannels: [] },
        '6': { enabled: false, thresholdDb: -32, reductionDb: -12, attackMs: 60, holdMs: 350, releaseMs: 600, targetChannels: [] },
        '7': { enabled: false, thresholdDb: -32, reductionDb: -12, attackMs: 60, holdMs: 350, releaseMs: 600, targetChannels: [] },
        '8': { enabled: true,  thresholdDb: -32, reductionDb: -12, attackMs: 50, holdMs: 350, releaseMs: 650, targetChannels: ['i.1', 'i.2', 'i.3', 'i.6', 'i.7'] },
        '9': { enabled: true,  thresholdDb: -32, reductionDb: -12, attackMs: 50, holdMs: 350, releaseMs: 650, targetChannels: ['i.1', 'i.2', 'i.3', 'i.6', 'i.7'] }
      }
    },
    // Presets nativos de canal/Aux salvos no servidor (corrigindo o bug da CPU da mesa!)
    // Estrutura: { ch: { "Nome": { ...json } }, chaux: { "Nome": { ...json } } }
    nativeChannelPresets: {
      ch: {},
      chaux: {}
    },
    // Presets contextuais rápidos (Main/PA e por Aux — acessíveis na barra lateral e no Modo Músico!)
    mixPresets: {
      main: [],
      aux: {}
    },
    presets: [],
    profiles: [
      {
        id: 'admin',
        name: 'Técnico / Admin',
        pin: '',
        color: '#29b6f6',
        isAdmin: true,
        permissions: {
          all: true,
          master: true,
          mixLevels: true,
          mixProc: true,
          gain: true,
          player: true,
          snapshots: true,
          smartMutes: true,
          ducking: true,
          presets: true,
          copyTools: true,
          backups: true,
          allowedAuxes: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
          allowedAuxProc: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
          allowedSmartMutes: []
        }
      },
      {
        id: 'live',
        name: 'Operador de Live',
        pin: '1234',
        color: '#ab47bc',
        isAdmin: false,
        permissions: {
          all: false,
          master: false,
          mixLevels: false,
          mixProc: false,
          gain: false,
          player: false,
          snapshots: false,
          smartMutes: true,
          ducking: true,
          presets: true,
          copyTools: true,
          backups: false,
          allowedAuxes: [8, 9],
          allowedAuxProc: [8, 9],
          allowedSmartMutes: []
        }
      },
      {
        id: 'musico-aux1',
        name: 'Músico (Aux 1)',
        pin: '',
        color: '#66bb6a',
        isAdmin: false,
        permissions: {
          all: false,
          master: false,
          mixLevels: false,
          mixProc: false,
          gain: false,
          player: false,
          snapshots: false,
          smartMutes: false,
          ducking: false,
          presets: false,
          copyTools: false,
          backups: false,
          allowedAuxes: [0],
          allowedAuxProc: [],
          allowedSmartMutes: []
        }
      }
    ]
  };
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_NATIVE_PRESET_TYPE = /^ch(?:m|aux(?:_[0-9])?)?$/;
const VALID_BACKUP_FILENAME = /^[a-zA-Z0-9._-]+\.json$/;

class StudioStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.configPath = path.join(dataDir, 'studio-config.json');
    this.backupConfigPath = path.join(dataDir, 'studio-config.json.bak');
    this.backupsDir = path.join(dataDir, 'backups');
    this._backupMetaCache = new Map();
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.backupsDir, { recursive: true });
    this.data = this._load();
  }

  normalizeConfig(loaded) {
    const def = defaultConfig();
    if (!loaded || typeof loaded !== 'object') return def;
    const mergedTargets = defaultNativeMuteTargets();
    if (loaded.nativeMuteTargets && typeof loaded.nativeMuteTargets === 'object') {
      for (let i = 0; i < 6; i++) {
        const k = String(i);
        if (loaded.nativeMuteTargets[k] && typeof loaded.nativeMuteTargets[k] === 'object') {
          mergedTargets[k] = {
            master: !!loaded.nativeMuteTargets[k].master,
            auxes: Array.isArray(loaded.nativeMuteTargets[k].auxes)
              ? [...new Set(loaded.nativeMuteTargets[k].auxes.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 9))].sort((a, b) => a - b)
              : []
          };
        }
      }
    }

    const mergedAuxConfigs = {};
    for (let i = 0; i < 10; i++) {
      const k = String(i);
      const src = (loaded.ducking && loaded.ducking.auxConfigs && loaded.ducking.auxConfigs[k]) || {};
      mergedAuxConfigs[k] = {
        ...def.ducking.auxConfigs[k],
        ...(src && typeof src === 'object' ? src : {}),
        targetChannels: Array.isArray(src && src.targetChannels)
          ? [...new Set(src.targetChannels.map(String).filter(Boolean))]
          : def.ducking.auxConfigs[k].targetChannels
      };
    }

    const cleanNativePresets = { ch: {}, chaux: {}, chm: {} };
    if (loaded.nativeChannelPresets && typeof loaded.nativeChannelPresets === 'object') {
      for (const [k, v] of Object.entries(loaded.nativeChannelPresets)) {
        if (VALID_NATIVE_PRESET_TYPE.test(k) && v && typeof v === 'object' && !Array.isArray(v)) {
          const safeBucket = {};
          for (const [pk, pv] of Object.entries(v)) {
            if (!FORBIDDEN_KEYS.has(pk) && pv && typeof pv === 'object') safeBucket[pk] = pv;
          }
          cleanNativePresets[k] = safeBucket;
        }
      }
    }

    const rawProfiles = Array.isArray(loaded.profiles) && loaded.profiles.length ? loaded.profiles : def.profiles;
    const hasAdmin = rawProfiles.some((p) => p && p.id === 'admin');
    const safeProfiles = (hasAdmin ? rawProfiles : [def.profiles[0], ...rawProfiles])
      .filter((p) => p && typeof p === 'object' && p.id)
      .map((p) => ({
        ...p,
        isAdmin: p.id === 'admin' ? true : !!p.isAdmin,
        permissions: {
          all: p.id === 'admin',
          master: false,
          mixLevels: false,
          mixProc: false,
          gain: false,
          player: false,
          snapshots: false,
          smartMutes: false,
          ducking: false,
          presets: false,
          copyTools: false,
          backups: false,
          allowedAuxes: [],
          allowedAuxProc: [],
          allowedSmartMutes: [],
          visibleChannels: [],
          ...(p.permissions && typeof p.permissions === 'object' ? p.permissions : {})
        }
      }));

    return {
      ...def,
      ...loaded,
      connection: { ...def.connection, ...(loaded.connection || {}) },
      performance: { ...def.performance, ...(loaded.performance || {}) },
      liveHud: { ...def.liveHud, ...(loaded.liveHud || {}) },
      safety: {
        ...def.safety,
        ...(loaded.safety || {}),
        lockedAuxes: Array.isArray(loaded.safety && loaded.safety.lockedAuxes)
          ? [...new Set(loaded.safety.lockedAuxes.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n < 10))].sort((a, b) => a - b)
          : []
      },
      ambientFade: {
        ...def.ambientFade,
        ...(loaded.ambientFade || {}),
        channels: Array.isArray(loaded.ambientFade && loaded.ambientFade.channels) && loaded.ambientFade.channels.length
          ? loaded.ambientFade.channels
          : def.ambientFade.channels
      },
      vipMic: {
        ...def.vipMic,
        ...(loaded.vipMic || {}),
        auxes: Array.isArray(loaded.vipMic && loaded.vipMic.auxes)
          ? [...new Set(loaded.vipMic.auxes.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n < 10))].sort((a, b) => a - b)
          : def.vipMic.auxes
      },
      talkbackPtt: {
        ...def.talkbackPtt,
        ...(loaded.talkbackPtt || {}),
        auxes: Array.isArray(loaded.talkbackPtt && loaded.talkbackPtt.auxes)
          ? [...new Set(loaded.talkbackPtt.auxes.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n < 10))].sort((a, b) => a - b)
          : def.talkbackPtt.auxes
      },
      remoteAccess: {
        ...def.remoteAccess,
        ...(loaded.remoteAccess || {}),
        sessionSecret: (loaded.remoteAccess && loaded.remoteAccess.sessionSecret) || def.remoteAccess.sessionSecret
      },
      nativeMuteTargets: mergedTargets,
      nativeChannelPresets: cleanNativePresets,
      mixPresets: {
        main: Array.isArray(loaded.mixPresets && loaded.mixPresets.main) ? loaded.mixPresets.main : [],
        aux: (loaded.mixPresets && loaded.mixPresets.aux && typeof loaded.mixPresets.aux === 'object') ? loaded.mixPresets.aux : {}
      },
      ducking: {
        ...def.ducking,
        ...(loaded.ducking || {}),
        triggerChannels: Array.isArray(loaded.ducking && loaded.ducking.triggerChannels)
          ? loaded.ducking.triggerChannels
          : def.ducking.triggerChannels,
        auxConfigs: mergedAuxConfigs
      },
      smartMutes: Array.isArray(loaded.smartMutes) ? loaded.smartMutes : def.smartMutes,
      presets: Array.isArray(loaded.presets) ? loaded.presets : def.presets,
      profiles: safeProfiles
    };
  }

  _load() {
    const def = defaultConfig();
    if (!fs.existsSync(this.configPath)) {
      if (fs.existsSync(this.backupConfigPath)) {
        try {
          const recovered = JSON.parse(fs.readFileSync(this.backupConfigPath, 'utf8'));
          const norm = this.normalizeConfig(recovered);
          this._writeAtomic(this.configPath, norm, { keepBackup: false });
          return norm;
        } catch {}
      }
      this._writeAtomic(this.configPath, def, { keepBackup: false });
      return def;
    }
    try {
      const loaded = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
      return this.normalizeConfig(loaded);
    } catch {
      // Preserva arquivo corrompido para diagnóstico e tenta recuperar do .bak
      try {
        fs.renameSync(this.configPath, `${this.configPath}.corrupt-${Date.now()}`);
      } catch {}
      if (fs.existsSync(this.backupConfigPath)) {
        try {
          const recovered = JSON.parse(fs.readFileSync(this.backupConfigPath, 'utf8'));
          const norm = this.normalizeConfig(recovered);
          this._writeAtomic(this.configPath, norm, { keepBackup: false });
          return norm;
        } catch {}
      }
      return def;
    }
  }

  _writeAtomic(filePath, obj, { keepBackup = false } = {}) {
    const json = JSON.stringify(obj, null, 2);
    const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeSync(fd, json, 0, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }

    if (keepBackup && fs.existsSync(filePath)) {
      try {
        fs.copyFileSync(filePath, `${filePath}.bak`);
      } catch {}
    }

    let lastErr = null;
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        fs.renameSync(tmp, filePath);
        return;
      } catch (err) {
        lastErr = err;
        if (err && (err.code === 'EPERM' || err.code === 'EBUSY')) {
          // Windows AV/indexer transient lock — breve pausa síncrona
          const end = Date.now() + 25 * (attempt + 1);
          while (Date.now() < end) {}
          continue;
        }
        break;
      }
    }
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
    if (lastErr) throw lastErr;
  }

  save() {
    this._writeAtomic(this.configPath, this.data, { keepBackup: true });
  }

  getConfig() {
    return this.data;
  }

  // ==================== NATIVE CHANNEL PRESETS (armazenamento local) ====================
  _assertPresetType(type) {
    const t = String(type || '');
    if (!VALID_NATIVE_PRESET_TYPE.test(t) || FORBIDDEN_KEYS.has(t)) {
      throw new Error('Tipo de preset inválido');
    }
    return t;
  }

  _cleanPresetName(name) {
    const clean = String(name || '').replace(/^u:/, '').trim().slice(0, 64);
    if (!clean || FORBIDDEN_KEYS.has(clean)) return '';
    return clean;
  }

  listNativePresets(type) {
    if (!VALID_NATIVE_PRESET_TYPE.test(String(type || ''))) return [];
    const bucket = Object.prototype.hasOwnProperty.call(this.data.nativeChannelPresets, type)
      ? this.data.nativeChannelPresets[type]
      : null;
    if (!bucket || typeof bucket !== 'object') return [];
    return Object.keys(bucket).filter((k) => !FORBIDDEN_KEYS.has(k)).sort((a, b) => a.localeCompare(b));
  }

  readNativePreset(type, name) {
    if (!VALID_NATIVE_PRESET_TYPE.test(String(type || ''))) return null;
    const clean = this._cleanPresetName(name);
    if (!clean) return null;
    const bucket = Object.prototype.hasOwnProperty.call(this.data.nativeChannelPresets, type)
      ? this.data.nativeChannelPresets[type]
      : null;
    if (!bucket || !Object.prototype.hasOwnProperty.call(bucket, clean)) return null;
    return bucket[clean] || null;
  }

  writeNativePreset(type, name, payloadObj) {
    const t = this._assertPresetType(type);
    const clean = this._cleanPresetName(name);
    if (!clean) throw new Error('Nome do preset inválido');
    if (!Object.prototype.hasOwnProperty.call(this.data.nativeChannelPresets, t)) {
      this.data.nativeChannelPresets[t] = {};
    }
    this.data.nativeChannelPresets[t][clean] = payloadObj;
    this.save();
    return this.listNativePresets(t);
  }

  deleteNativePreset(type, name) {
    const t = this._assertPresetType(type);
    const clean = this._cleanPresetName(name);
    const bucket = Object.prototype.hasOwnProperty.call(this.data.nativeChannelPresets, t)
      ? this.data.nativeChannelPresets[t]
      : null;
    if (bucket && clean && Object.prototype.hasOwnProperty.call(bucket, clean)) {
      delete bucket[clean];
      this.save();
    }
    return this.listNativePresets(t);
  }

  renameNativePreset(type, oldName, newName) {
    const t = this._assertPresetType(type);
    const oldClean = this._cleanPresetName(oldName);
    const newClean = this._cleanPresetName(newName);
    const bucket = Object.prototype.hasOwnProperty.call(this.data.nativeChannelPresets, t)
      ? this.data.nativeChannelPresets[t]
      : null;
    if (bucket && oldClean && newClean && Object.prototype.hasOwnProperty.call(bucket, oldClean) && oldClean !== newClean) {
      bucket[newClean] = bucket[oldClean];
      delete bucket[oldClean];
      this.save();
    }
    return this.listNativePresets(t);
  }

  saveBackup(stateSnapshot, label = 'manual') {
    const now = new Date();
    const pad = (n, len = 2) => String(n).padStart(len, '0');
    const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}-${pad(now.getMilliseconds(), 3)}`;
    const safeLabel = String(label || 'manual').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32);
    const filename = `ui24r-backup_${stamp}_${safeLabel}.json`;
    const fullPath = path.join(this.backupsDir, filename);
    const payload = {
      createdAt: now.toISOString(),
      label: safeLabel,
      show: stateSnapshot.sets['var.currentShow'] || '',
      snapshot: stateSnapshot.sets['var.currentSnapshot'] || '',
      keyCount: Object.keys(stateSnapshot.setd).length + Object.keys(stateSnapshot.sets).length,
      setd: stateSnapshot.setd,
      sets: stateSnapshot.sets
    };
    this._writeAtomic(fullPath, payload);

    // Retenção automática para auto-live (mantém no máximo os 20 mais recentes)
    if (safeLabel === 'auto-live') {
      try {
        const autoFiles = fs
          .readdirSync(this.backupsDir)
          .filter((f) => f.endsWith('_auto-live.json'))
          .sort()
          .reverse();
        for (const oldFile of autoFiles.slice(20)) {
          try {
            fs.unlinkSync(path.join(this.backupsDir, oldFile));
            this._backupMetaCache.delete(oldFile);
          } catch {}
        }
      } catch {}
    }

    try {
      const st = fs.statSync(fullPath);
      this._backupMetaCache.set(filename, {
        mtimeMs: st.mtimeMs,
        size: st.size,
        meta: {
          filename,
          size: st.size,
          createdAt: payload.createdAt,
          label: payload.label,
          show: payload.show,
          snapshot: payload.snapshot,
          keyCount: payload.keyCount
        }
      });
    } catch {}

    return {
      filename,
      createdAt: payload.createdAt,
      label: payload.label,
      show: payload.show,
      snapshot: payload.snapshot,
      keyCount: payload.keyCount
    };
  }

  listBackups() {
    if (!fs.existsSync(this.backupsDir)) return [];
    const files = fs.readdirSync(this.backupsDir).filter((f) => VALID_BACKUP_FILENAME.test(f)).sort().reverse();
    const present = new Set(files);
    for (const k of this._backupMetaCache.keys()) {
      if (!present.has(k)) this._backupMetaCache.delete(k);
    }

    return files.map((filename) => {
      const fullPath = path.join(this.backupsDir, filename);
      try {
        const stat = fs.statSync(fullPath);
        const cached = this._backupMetaCache.get(filename);
        if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
          return cached.meta;
        }
        const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
        const meta = {
          filename,
          size: stat.size,
          createdAt: parsed.createdAt || stat.mtime.toISOString(),
          label: parsed.label || '',
          show: parsed.show || '',
          snapshot: parsed.snapshot || '',
          keyCount: parsed.keyCount || 0
        };
        this._backupMetaCache.set(filename, { mtimeMs: stat.mtimeMs, size: stat.size, meta });
        return meta;
      } catch {
        return { filename, size: 0, createdAt: '', label: 'corrompido', keyCount: 0 };
      }
    });
  }

  readBackup(filename) {
    const base = path.basename(String(filename || ''));
    if (!VALID_BACKUP_FILENAME.test(base)) return null;
    const fullPath = path.join(this.backupsDir, base);
    if (!fs.existsSync(fullPath)) return null;
    try {
      return JSON.parse(fs.readFileSync(fullPath, 'utf8'));
    } catch {
      return null;
    }
  }

  deleteBackup(filename) {
    const base = path.basename(String(filename || ''));
    if (!VALID_BACKUP_FILENAME.test(base)) return false;
    const fullPath = path.join(this.backupsDir, base);
    if (fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
      this._backupMetaCache.delete(base);
      return true;
    }
    return false;
  }
}

module.exports = { StudioStore, defaultConfig, defaultNativeMuteTargets };
