'use strict';

const { EventEmitter } = require('events');

/**
 * SmartMutesEngine:
 * Opera tanto nos 6 MUTE GROUPS NATIVOS DA MESA (índices 0..5, configurados na tela MUTES
 * original e acionados na barra lateral azul!) quanto em grupos customizados adicionais.
 *
 * Para cada Mute Group nativo 0..5:
 * - Os canais vêm diretamente dos bits `mgmask` da própria mesa (incluindo expansão de VCAs!),
 *   configurados clicando normalmente na grade da tela MUTES original.
 * - Os destinos (`targets = { master: boolean, auxes: [0..9] }`) são configurados na própria
 *   tela MUTES original (botões MASTER + nomes reais dos 10 Auxes!).
 * - Usa contagem de referência por chave (`i.X.mute`, `i.X.aux.Y.mute`), garantindo que dois
 *   grupos sobrepostos nunca desmutem um canal/aux antes que ambos sejam desativados.
 */
class SmartMutesEngine extends EventEmitter {
  constructor({ bridge, store, undo }) {
    super();
    this.bridge = bridge;
    this.store = store;
    this.undo = undo;
    this.activeIds = new Set(); // 'mg-0'..'mg-5' ou ids customizados
    // key -> { prevValue: number, holders: Set<id> }
    this._locks = new Map();
    // mgIdx -> array de chaves efetivamente travadas quando ativado
    this._activeKeysById = new Map();
    this._syncBitsTimer = null;

    // Sempre que a mesa conectar (ou um Snapshot restaurar mgmask), aguarda o burst inicial
    // de *.mgmask terminar antes de sincronizar os bits customizados para nunca desmutar canais!
    this.bridge.on('connected', () => this._scheduleSyncCustomRoutedBits());
    this.bridge.on('change', ({ key }) => {
      if (key === 'mgmask' || key.endsWith('.mgmask')) this._scheduleSyncCustomRoutedBits();
    });
  }

  stop() {
    if (this._syncBitsTimer) {
      clearTimeout(this._syncBitsTimer);
      this._syncBitsTimer = null;
    }
  }

  _scheduleSyncCustomRoutedBits() {
    if (this._syncBitsTimer) clearTimeout(this._syncBitsTimer);
    this._syncBitsTimer = setTimeout(() => {
      this._syncBitsTimer = null;
      this.syncCustomRoutedBits();
    }, 250);
    if (typeof this._syncBitsTimer.unref === 'function') this._syncBitsTimer.unref();
  }

  syncCustomRoutedBits() {
    const targets = this.store.getConfig().nativeMuteTargets || {};
    const curGlobalMask = parseInt(this.bridge.getParam('mgmask') ?? 0, 10) || 0;
    if (!curGlobalMask) return;

    let nextMask = curGlobalMask;
    const toActivate = [];
    for (let i = 0; i < 6; i++) {
      const t = targets[String(i)] || { master: true, auxes: [] };
      const isCustom = !t.master || (Array.isArray(t.auxes) && t.auxes.length > 0);
      if (!isCustom) continue;
      const bit = 1 << i;
      if (nextMask & bit) {
        nextMask &= ~bit;
        if (!this.activeIds.has(`mg-${i}`)) toActivate.push(i);
      }
    }

    if (nextMask !== curGlobalMask) {
      this.bridge.setParam('mgmask', nextMask, { source: 'smart-mute' });
      for (const idx of toActivate) {
        this.setNativeActive(idx, true);
      }
    }
  }

  // ==================== MUTE GROUPS NATIVOS (0..5) ====================
  getNativeState() {
    const targets = this.store.getConfig().nativeMuteTargets || {};
    const groups = [];
    for (let i = 0; i < 6; i++) {
      const k = String(i);
      const t = targets[k] || { master: true, auxes: [] };
      const id = `mg-${i}`;
      groups.push({
        index: i,
        id,
        name: this.bridge.getParam(`mg.${i}.name`) || `MUTE ${i + 1}`,
        targets: { master: !!t.master, auxes: [...(t.auxes || [])] },
        active: this.activeIds.has(id),
        isCustomRouted: !t.master || (t.auxes && t.auxes.length > 0)
      });
    }
    return groups;
  }

  setNativeTargets(idx, targets) {
    const i = Number(idx);
    if (!Number.isInteger(i) || i < 0 || i > 5) throw new Error('Índice de Mute Group inválido (0..5)');
    const id = `mg-${i}`;
    const wasActive = this.activeIds.has(id);
    if (wasActive) this.setNativeActive(i, false);

    // Limpa o bit antigo no mgmask global da mesa para nunca conflitar com o roteamento customizado!
    const curGlobalMask = parseInt(this.bridge.getParam('mgmask') ?? 0, 10) || 0;
    const bit = 1 << i;
    if (curGlobalMask & bit) {
      this.bridge.setParam('mgmask', curGlobalMask & ~bit, { source: 'smart-mute' });
    }

    const cfg = this.store.getConfig();
    if (!cfg.nativeMuteTargets) cfg.nativeMuteTargets = {};
    const nextTarget = {
      master: !!(targets && targets.master),
      auxes: [...new Set(((targets && targets.auxes) || []).map(Number))]
        .filter((n) => Number.isInteger(n) && n >= 0 && n <= 9)
        .sort((a, b) => a - b)
    };
    cfg.nativeMuteTargets[String(i)] = nextTarget;
    this.store.save();

    if (wasActive) {
      const isNowCustom = !nextTarget.master || nextTarget.auxes.length > 0;
      if (isNowCustom) {
        this.setNativeActive(i, true);
      } else {
        const maskNow = parseInt(this.bridge.getParam('mgmask') ?? 0, 10) || 0;
        this.bridge.setParam('mgmask', maskNow | bit, { source: 'smart-mute' });
      }
    }
    const state = this.getNativeState();
    this.emit('nativeUpdate', state);
    return state;
  }

  /**
   * Coleta todos os canais marcados para o Mute Group nativo `idx` (0..5) lendo `*.mgmask`
   * do estado real da mesa (inclusive expandindo VCAs marcados!).
   */
  getNativeAssignedChannels(idx) {
    const bit = 1 << Number(idx);
    const snap = this.bridge.getSnapshot().setd;
    const channels = new Set();
    const vcasMarked = new Set();

    for (const [k, rawVal] of Object.entries(snap)) {
      if (!k.endsWith('.mgmask')) continue;
      const mask = parseInt(rawVal, 10) || 0;
      if ((mask & bit) === 0) continue;
      const ch = k.slice(0, -7); // remove '.mgmask'
      if (ch.startsWith('v.')) {
        vcasMarked.add(parseInt(ch.slice(2), 10));
      } else {
        channels.add(ch);
      }
    }

    // Expande canais atribuídos a VCAs marcados no Mute Group
    if (vcasMarked.size > 0) {
      for (const [k, rawVal] of Object.entries(snap)) {
        if (!k.endsWith('.vca')) continue;
        const vcaId = parseInt(rawVal, 10);
        if (vcasMarked.has(vcaId)) {
          channels.add(k.slice(0, -4));
        }
      }
    }

    return [...channels];
  }

  setNativeActive(idx, active, explicitChannels = null) {
    const i = Number(idx);
    if (!Number.isInteger(i) || i < 0 || i > 5) throw new Error('Índice de Mute Group inválido (0..5)');
    const id = `mg-${i}`;
    const wantActive = !!active;
    const isActive = this.activeIds.has(id);
    if (wantActive === isActive) return this.getNativeState();

    const targets = (this.store.getConfig().nativeMuteTargets || {})[String(i)] || { master: true, auxes: [] };
    const name = this.bridge.getParam(`mg.${i}.name`) || `MUTE ${i + 1}`;

    if (wantActive) {
      // Garante que o bit nativo no mgmask da mesa não esteja conflitando
      const curGlobalMask = parseInt(this.bridge.getParam('mgmask') ?? 0, 10) || 0;
      const bit = 1 << i;
      if (curGlobalMask & bit) {
        this.bridge.setParam('mgmask', curGlobalMask & ~bit, { source: 'smart-mute' });
      }
      const channels = Array.isArray(explicitChannels) && explicitChannels.length
        ? explicitChannels
        : this.getNativeAssignedChannels(i);
      const keys = this._resolveMuteKeys({ channels, targets });
      this._activateById(id, name, keys);
    } else {
      const curGlobalMask = parseInt(this.bridge.getParam('mgmask') ?? 0, 10) || 0;
      const bit = 1 << i;
      if (curGlobalMask & bit) {
        this.bridge.setParam('mgmask', curGlobalMask & ~bit, { source: 'smart-mute' });
      }
      const keys = this._activeKeysById.get(id) || this._resolveMuteKeys({
        channels: this.getNativeAssignedChannels(i),
        targets
      });
      this._deactivateById(id, name, keys);
    }

    const state = this.getNativeState();
    this.emit('nativeUpdate', state);
    return state;
  }

  toggleNative(idx, explicitChannels = null) {
    const id = `mg-${Number(idx)}`;
    return this.setNativeActive(idx, !this.activeIds.has(id), explicitChannels);
  }

  clearAllActive() {
    for (const id of [...this.activeIds]) {
      if (id.startsWith('mg-')) {
        this.setNativeActive(Number(id.slice(3)), false);
      } else {
        this.setActive(id, false);
      }
    }
    // Garante que nenhum bit residual de Mute Group (0..5) fique preso no mgmask global
    const curGlobalMask = parseInt(this.bridge.getParam('mgmask') ?? 0, 10) || 0;
    const cleaned = curGlobalMask & ~0x3f;
    if (cleaned !== curGlobalMask) {
      this.bridge.setParam('mgmask', cleaned, { source: 'smart-mute' });
      this.emit('nativeUpdate', this.getNativeState());
    }
  }

  // ==================== GRUPOS CUSTOMIZADOS (API/COMPAT) ====================
  getGroups() {
    const groups = this.store.getConfig().smartMutes || [];
    return groups.map((g) => ({
      ...g,
      active: this.activeIds.has(g.id)
    }));
  }

  getGroupById(id) {
    return (this.store.getConfig().smartMutes || []).find((g) => g.id === id) || null;
  }

  _resolveMuteKeys(group) {
    const keys = [];
    const channels = Array.isArray(group.channels) ? group.channels : [];
    const targets = group.targets || {};
    const auxes = Array.isArray(targets.auxes) ? targets.auxes : [];

    for (const ch of channels) {
      const prefix = ch.split('.')[0];
      if (targets.master) {
        keys.push(`${ch}.mute`);
      }
      if (['i', 'l', 'p', 'f'].includes(prefix)) {
        for (const auxIdx of auxes) {
          const n = Number(auxIdx);
          if (n >= 0 && n <= 9) {
            keys.push(`${ch}.aux.${n}.mute`);
          }
        }
      }
    }
    return [...new Set(keys)];
  }

  _activateById(id, label, keys) {
    this.activeIds.add(id);
    this._activeKeysById.set(id, keys);
    const changes = [];
    for (const key of keys) {
      let lock = this._locks.get(key);
      const curVal = Number(this.bridge.getParam(key) ?? 0);
      if (!lock) {
        lock = { prevValue: curVal, holders: new Set() };
        this._locks.set(key, lock);
      }
      lock.holders.add(id);
      if (!key.includes('.aux.') && !key.includes('.fx.') && key.endsWith('.mute')) {
        const fuKey = key.slice(0, -5) + '.forceunmute';
        if (Number(this.bridge.getParam(fuKey) ?? 0) !== 0) {
          this.bridge.setParam(fuKey, 0, { source: 'smart-mute' });
        }
      }
      if (curVal !== 1) {
        changes.push({ key, before: curVal, after: 1, type: 'SETD' });
        this.bridge.setParam(key, 1, { source: 'smart-mute' });
      }
    }
    if (this.undo && changes.length > 0) {
      this.undo.recordBatch(`Ativar Mute Group "${label}"`, changes);
    }
  }

  _deactivateById(id, label, keys) {
    this.activeIds.delete(id);
    this._activeKeysById.delete(id);
    const changes = [];
    for (const key of keys) {
      const lock = this._locks.get(key);
      if (lock) {
        lock.holders.delete(id);
        if (lock.holders.size > 0) continue;
        this._locks.delete(key);
      }
      // Ao liberar o último Mute Group ativo sobre a chave, desmuta de fato (0),
      // mesmo se o canal tiver vindo mutado de um Preset carregado antes!
      const curVal = Number(this.bridge.getParam(key) ?? 1);
      const targetVal = 0;
      if (curVal !== targetVal) {
        changes.push({ key, before: curVal, after: targetVal, type: 'SETD' });
        this.bridge.setParam(key, targetVal, { source: 'smart-mute' });
      }
      if (!key.includes('.aux.') && !key.includes('.fx.') && key.endsWith('.mute')) {
        const fuKey = key.slice(0, -5) + '.forceunmute';
        if (Number(this.bridge.getParam(fuKey) ?? 0) !== 0) {
          this.bridge.setParam(fuKey, 0, { source: 'smart-mute' });
        }
      }
    }
    if (this.undo && changes.length > 0) {
      this.undo.recordBatch(`Desativar Mute Group "${label}"`, changes);
    }
  }

  setActive(groupId, active) {
    const group = this.getGroupById(groupId);
    if (!group) throw new Error(`Smart Mute Group não encontrado: ${groupId}`);

    const wantActive = !!active;
    const isActive = this.activeIds.has(groupId);
    if (wantActive === isActive) return this.getGroups();

    if (wantActive) {
      this._activateById(groupId, group.name, this._resolveMuteKeys(group));
    } else {
      this._deactivateById(groupId, group.name, this._activeKeysById.get(groupId) || this._resolveMuteKeys(group));
    }

    const updated = this.getGroups();
    this.emit('update', updated);
    return updated;
  }

  toggle(groupId) {
    return this.setActive(groupId, !this.activeIds.has(groupId));
  }

  upsertGroup(groupInput) {
    const cfg = this.store.getConfig();
    if (!Array.isArray(cfg.smartMutes)) cfg.smartMutes = [];

    let id =
      (groupInput.id && String(groupInput.id).trim()) ||
      `sm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    if (/^mg-[0-5]$/.test(id)) id = `sm-${id}`;

    const wasActive = this.activeIds.has(id);
    if (wasActive) this.setActive(id, false);

    const normalized = {
      id,
      name: String(groupInput.name || 'Novo Grupo').trim().slice(0, 40),
      color: String(groupInput.color || '#e53935'),
      channels: [...new Set((groupInput.channels || []).map(String))],
      targets: {
        master: !!(groupInput.targets && groupInput.targets.master),
        auxes: [...new Set(((groupInput.targets && groupInput.targets.auxes) || []).map(Number))]
          .filter((n) => n >= 0 && n <= 9)
          .sort((a, b) => a - b)
      }
    };

    const idx = cfg.smartMutes.findIndex((g) => g.id === id);
    if (idx >= 0) cfg.smartMutes[idx] = normalized;
    else cfg.smartMutes.push(normalized);

    this.store.save();
    if (wasActive) this.setActive(id, true);

    const updated = this.getGroups();
    this.emit('update', updated);
    return updated;
  }

  deleteGroup(groupId) {
    if (this.activeIds.has(groupId)) this.setActive(groupId, false);
    const cfg = this.store.getConfig();
    cfg.smartMutes = (cfg.smartMutes || []).filter((g) => g.id !== groupId);
    this.store.save();
    const updated = this.getGroups();
    this.emit('update', updated);
    return updated;
  }
}

module.exports = { SmartMutesEngine };
