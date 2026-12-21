'use strict';

const crypto = require('crypto');
const { EventEmitter } = require('events');

function constantTimeStrEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/**
 * ProfilesEngine: Perfis de usuário totalmente configuráveis com enforcement no servidor.
 *
 * Cada perfil define permissões combináveis:
 *  - all: acesso irrestrito
 *  - master: mexer no Master (m.*)
 *  - mixLevels: faders/mutes/pan/mgmask no PA
 *  - mixProc: EQ/Comp/Gate/De-esser/FX dos canais
 *  - gain: pré-amp (hw.*, *.gain, *.phantom, *.hiz, *.invert)
 *  - player: player/gravador USB (p.*, MEDIA_*, MTK_*, RECTOGGLE)
 *  - snapshots: shows/snapshots/cues
 *  - smartMutes: acionar Smart Mute Groups (e opcionalmente lista específica allowedSmartMutes)
 *  - ducking: controlar Talkback Ducking
 *  - presets: carregar/salvar Presets Locais
 *  - copyTools: usar Cópia Rápida
 *  - backups: criar/restaurar backups
 *  - allowedAuxes: array [0..9] de Auxes cujo volume/mute/pan o usuário pode controlar
 *  - allowedAuxProc: array [0..9] de Auxes cujo EQ/Comp/Gate/AFS o usuário pode mexer
 */
class ProfilesEngine extends EventEmitter {
  constructor({ store }) {
    super();
    this.store = store;
  }

  listProfiles({ includePin = false } = {}) {
    const list = this.store.getConfig().profiles || [];
    return list.map((p) => {
      const copy = { ...p, hasPin: Boolean(p.pin && p.pin.length > 0) };
      if (!includePin) delete copy.pin;
      return copy;
    });
  }

  getProfile(id) {
    const list = this.store.getConfig().profiles || [];
    return list.find((p) => p.id === id) || null;
  }

  verifyPin(profileId, pin) {
    const p = this.getProfile(profileId);
    if (!p) return false;
    if (!p.pin || p.pin.length === 0) return true;
    return constantTimeStrEqual(String(pin || ''), String(p.pin));
  }

  upsertProfile(input) {
    const cfg = this.store.getConfig();
    if (!Array.isArray(cfg.profiles)) cfg.profiles = [];

    const cleanName = String(input.name || 'Novo Perfil').trim().slice(0, 40);
    let id = input.id && String(input.id).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');

    // Se não veio ID mas já existe perfil com exatamente o mesmo nome, atualiza em vez de duplicar!
    if (!id && !input.forceNew) {
      const sameName = cfg.profiles.find((p) => p.name.trim().toLowerCase() === cleanName.toLowerCase());
      if (sameName) id = sameName.id;
    }
    if (!id) id = `prof-${Date.now().toString(36)}`;

    const existing = cfg.profiles.find((p) => p.id === id);
    const perms = input.permissions || {};

    const normalized = {
      id,
      name: cleanName,
      pin: input.pin !== undefined ? String(input.pin).trim().slice(0, 12) : existing ? existing.pin : '',
      color: String(input.color || '#29b6f6'),
      isAdmin: id === 'admin' ? true : !!input.isAdmin,
      permissions: {
        all: id === 'admin' ? true : !!perms.all,
        master: !!perms.master,
        mixLevels: !!perms.mixLevels,
        mixProc: !!perms.mixProc,
        gain: !!perms.gain,
        player: !!perms.player,
        snapshots: !!perms.snapshots,
        smartMutes: !!perms.smartMutes,
        ducking: !!perms.ducking,
        presets: !!perms.presets,
        copyTools: !!perms.copyTools,
        backups: !!perms.backups,
        allowedAuxes: [...new Set((perms.allowedAuxes || []).map(Number))]
          .filter((n) => n >= 0 && n <= 9)
          .sort((a, b) => a - b),
        allowedAuxProc: [...new Set((perms.allowedAuxProc || []).map(Number))]
          .filter((n) => n >= 0 && n <= 9)
          .sort((a, b) => a - b),
        allowedSmartMutes: [...new Set((perms.allowedSmartMutes || []).map(String))],
        // Ordem e filtro exato de canais visíveis (usado no Modo Músico Limpo!)
        visibleChannels: [...new Set((perms.visibleChannels || []).map(String).filter(Boolean))]
      }
    };

    const idx = cfg.profiles.findIndex((p) => p.id === id);
    if (idx >= 0) cfg.profiles[idx] = normalized;
    else cfg.profiles.push(normalized);

    this.lastSavedId = id;
    this.store.save();
    this.emit('update', this.listProfiles());
    return this.listProfiles();
  }

  deleteProfile(id) {
    if (id === 'admin') throw new Error('O perfil Admin não pode ser removido');
    const cfg = this.store.getConfig();
    cfg.profiles = (cfg.profiles || []).filter((p) => p.id !== id);
    this.store.save();
    this.emit('update', this.listProfiles());
    return this.listProfiles();
  }

  /**
   * Valida se um perfil pode executar uma ação do Studio (API REST).
   */
  canUseFeature(profileId, feature, extra = {}) {
    const p = this.getProfile(profileId);
    if (!p) return false;
    if (p.isAdmin || p.permissions.all) return true;

    if (feature === 'admin') return false;
    if (feature === 'auxPreset') {
      const auxIdx = Number(extra.auxIdx);
      return Number.isInteger(auxIdx) && auxIdx >= 0 && auxIdx <= 9 && (p.permissions.allowedAuxes || []).includes(auxIdx);
    }
    if (feature === 'smartMutes') {
      if (!p.permissions.smartMutes) return false;
      if (extra.groupId && Array.isArray(p.permissions.allowedSmartMutes) && p.permissions.allowedSmartMutes.length > 0) {
        return p.permissions.allowedSmartMutes.includes(extra.groupId);
      }
      return true;
    }
    return !!p.permissions[feature];
  }

  /**
   * Valida se um perfil pode enviar um comando WebSocket da Ui24R (SETD^..., SETS^..., LOADSNAPSHOT^..., etc.).
   * Retorna { allowed: boolean, reason?: string }.
   */
  checkMixerCommand(profileId, line) {
    const p = this.getProfile(profileId);
    if (!p) return { allowed: false, reason: 'Perfil inválido' };
    if (p.isAdmin || p.permissions.all) return { allowed: true };

    const perms = p.permissions || {};
    const allowedAuxes = Array.isArray(perms.allowedAuxes) ? perms.allowedAuxes : [];
    const allowedAuxProc = Array.isArray(perms.allowedAuxProc) ? perms.allowedAuxProc : [];

    // Comandos de leitura/keepalive sempre permitidos
    if (
      line === 'ALIVE' ||
      line === 'SERIAL' ||
      line === 'SHOWLIST' ||
      line === 'MEDIA_GET_PLISTS' ||
      line.startsWith('USERTIME^') ||
      line.startsWith('SNAPSHOTLIST^') ||
      line.startsWith('CUELIST^') ||
      line.startsWith('PRESETLIST^') ||
      line.startsWith('MTK_GET_') ||
      line.startsWith('DYN^') ||
      line.startsWith('RTA^')
    ) {
      return { allowed: true };
    }

    // Comandos de Presets nativos (permite músicos gerenciarem presets chaux_<auxIdx> do próprio Aux!)
    if (
      line.startsWith('WRITEPRESET^') ||
      line.startsWith('READPRESET^') ||
      line.startsWith('DELETEPRESET^') ||
      line.startsWith('RENAMEPRESET^')
    ) {
      const pType = line.split('^')[1] || '';
      const auxPrMatch = /^chaux_(\d+)$/.exec(pType);
      if (auxPrMatch) {
        const auxIdx = Number(auxPrMatch[1]);
        if ((perms.allowedAuxes || []).includes(auxIdx)) {
          return { allowed: true };
        }
        return { allowed: false, reason: `Perfil sem permissão para Presets do AUX ${auxIdx + 1}` };
      }
      return perms.presets
        ? { allowed: true }
        : { allowed: false, reason: 'Perfil sem permissão para Presets' };
    }

    // Comandos de Snapshot / Show / Cue
    if (
      line.startsWith('LOADSNAPSHOT^') ||
      line.startsWith('SAVESNAPSHOT^') ||
      line.startsWith('DELETESNAPSHOT^') ||
      line.startsWith('LOADSHOW^') ||
      line.startsWith('SAVESHOW') ||
      line.startsWith('LOADCUE^') ||
      line.startsWith('MIXER_RESET')
    ) {
      return perms.snapshots
        ? { allowed: true }
        : { allowed: false, reason: 'Perfil sem permissão para Shows/Snapshots' };
    }

    // Comandos de Player / Gravador
    if (line.startsWith('MEDIA_') || line.startsWith('MTK_') || line === 'RECTOGGLE') {
      return perms.player
        ? { allowed: true }
        : { allowed: false, reason: 'Perfil sem permissão para Player/Gravação' };
    }

    // Comandos SETD / SETS
    if (line.startsWith('SETD^') || line.startsWith('SETS^')) {
      const idx1 = line.indexOf('^', 5);
      if (idx1 <= 5) return { allowed: false, reason: 'Comando malformado' };
      const key = line.slice(5, idx1);

      // Leitura de RTA no canal selecionado (var.rta) sempre permitido
      if (key === 'var.rta') return { allowed: true };

      // 1) Envio de canal para Aux: i.X.aux.Y.* / l.X.aux.Y.* / p.X.aux.Y.* / f.X.aux.Y.*
      const auxSendMatch = /^[ilpf]\.\d+\.aux\.(\d+)\.(.+)$/.exec(key);
      if (auxSendMatch) {
        const auxIdx = Number(auxSendMatch[1]);
        const prop = auxSendMatch[2];
        if (!allowedAuxes.includes(auxIdx)) {
          return { allowed: false, reason: `Perfil não pode mexer no AUX ${auxIdx + 1}` };
        }
        // No Modo Músico (sem acesso ao PA/EQ), bloqueia PRE/POST e PRE/POST PROC para evitar toques acidentais!
        const isMusician = !perms.mixLevels && !perms.master && !perms.mixProc && !allowedAuxProc.includes(auxIdx);
        if (isMusician && (prop === 'post' || prop === 'postproc')) {
          return { allowed: false, reason: 'PRE/POST bloqueado no modo músico' };
        }
        return { allowed: true };
      }

      // 2) Master do Aux ou processamento do Aux: a.Y.*
      const auxMasterMatch = /^a\.(\d+)\.(.+)$/.exec(key);
      if (auxMasterMatch) {
        const auxIdx = Number(auxMasterMatch[1]);
        const rest = auxMasterMatch[2];
        const isMusician = !perms.mixLevels && !perms.master && !perms.mixProc && !allowedAuxProc.includes(auxIdx);
        if (isMusician && (rest === 'solo' || rest === 'mute')) {
          return { allowed: false, reason: 'MUTE e SOLO do master do Aux bloqueados no modo músico' };
        }
        const isLevel = rest === 'mix' || rest === 'mute' || rest === 'pan' || rest === 'solo';
        if (isLevel && allowedAuxes.includes(auxIdx)) return { allowed: true };
        if (!isLevel && allowedAuxProc.includes(auxIdx)) return { allowed: true };
        return { allowed: false, reason: `Perfil não pode editar o AUX ${auxIdx + 1}` };
      }

      // 3) Pré-amp / Gain / Phantom
      if (
        key.startsWith('hw.') ||
        key.endsWith('.gain') && !key.includes('.eq.') && !key.includes('.dyn.') ||
        key.endsWith('.phantom') ||
        key.endsWith('.hiz') ||
        key.endsWith('.invert')
      ) {
        return perms.gain
          ? { allowed: true }
          : { allowed: false, reason: 'Perfil sem permissão para Ganho / Phantom' };
      }

      // 4) Master (m.*)
      if (key.startsWith('m.')) {
        return perms.master
          ? { allowed: true }
          : { allowed: false, reason: 'Perfil sem permissão para o Master' };
      }

      // 5) Mute groups da mesa
      if (key === 'mgmask' || key.endsWith('.mgmask')) {
        return perms.mixLevels
          ? { allowed: true }
          : { allowed: false, reason: 'Perfil sem permissão para Mute Groups da mesa' };
      }

      // 6) Player (p.*) no Master
      const pMatch = /^p\.\d+\.(.+)$/.exec(key);
      if (pMatch) {
        const rest = pMatch[1];
        const isLevel = rest === 'mix' || rest === 'mute' || rest === 'pan' || rest === 'solo' || rest === 'forceunmute';
        if (isLevel) {
          return perms.player || perms.mixLevels
            ? { allowed: true }
            : { allowed: false, reason: 'Perfil sem permissão para o Player' };
        }
        return perms.player || perms.mixProc
          ? { allowed: true }
          : { allowed: false, reason: 'Perfil sem permissão para EQ/Dinâmica do Player' };
      }

      // 7) Canais no PA (i.*, l.*, f.*, s.*, v.*)
      const chMatch = /^[ilfsv]\.\d+\.(.+)$/.exec(key);
      if (chMatch) {
        const rest = chMatch[1];
        const isLevel = rest === 'mix' || rest === 'mute' || rest === 'pan' || rest === 'solo' || rest === 'forceunmute';
        if (isLevel) {
          return perms.mixLevels
            ? { allowed: true }
            : { allowed: false, reason: 'Perfil sem permissão para níveis do PA' };
        }
        return perms.mixProc
          ? { allowed: true }
          : { allowed: false, reason: 'Perfil sem permissão para EQ/Dinâmica dos canais' };
      }

      // Configurações globais da mesa só para Admin
      if (key.startsWith('settings.')) {
        return { allowed: false, reason: 'Configurações globais restritas ao Admin' };
      }
    }

    return { allowed: false, reason: 'Ação bloqueada pelo perfil atual' };
  }
}

module.exports = { ProfilesEngine };
