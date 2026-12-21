'use strict';

const { EventEmitter } = require('events');

const SECTION_MATCHERS = {
  mix: (suffix) => suffix === 'mix' || suffix === 'pan',
  auxes: (suffix, auxFilter) => {
    const m = /^aux\.(\d+)\.(value|pan|post|postproc)$/.exec(suffix);
    if (!m) return false;
    if (Array.isArray(auxFilter) && auxFilter.length > 0) {
      return auxFilter.includes(Number(m[1]));
    }
    return true;
  },
  fx: (suffix) =>
    /^fx\.\d+\.(value|post)$/.test(suffix) ||
    /^(fxtype|par[1-6]|bpm|bypass|prname|prmod)$/.test(suffix),
  gain: (suffix) => suffix === 'gain' || suffix === 'invert' || suffix === 'delay' || suffix === 'hiz',
  eq: (suffix) => suffix.startsWith('eq.') || suffix.startsWith('deesser.'),
  dyn: (suffix) => suffix.startsWith('dyn.'),
  gate: (suffix) => suffix.startsWith('gate.')
};

/**
 * PresetsEngine:
 * 1) Corrige o bug dos Channel Presets de volume/mix da Ui24R armazenando presets completos
 *    no servidor (em JSON, igual ao Mixing Station) e aplicando via SETD/SETS diretos — com fade opcional!
 * 2) Fornece Cópia Rápida:
 *    - Aux -> Aux (ex: Aux 9 -> Aux 10)
 *    - Master -> Aux
 *    - Canal -> Canal (escolhendo exatamente quais blocos copiar: EQ, Comp, Gate, Auxes, FX, Mix, Gain)
 */
class PresetsEngine extends EventEmitter {
  constructor({ bridge, store, undo }) {
    super();
    this.bridge = bridge;
    this.store = store;
    this.undo = undo;
    this._activeFades = new Set();
  }

  listPresets() {
    return this.store.getConfig().presets || [];
  }

  /**
   * Captura um preset de 1 ou vários canais com os blocos selecionados.
   * @param {object} opts { id?, name, scope: 'channel'|'mix', channels: ['i.0', ...], sections: ['mix','auxes',...], auxFilter?: [8,9] }
   */
  savePreset(opts) {
    const name = String(opts.name || 'Preset sem nome').trim().slice(0, 60);
    const scope = opts.scope === 'mix' ? 'mix' : 'channel';
    const channels = Array.isArray(opts.channels) && opts.channels.length ? opts.channels.map(String) : ['i.0'];
    const sections = Array.isArray(opts.sections) && opts.sections.length
      ? opts.sections
      : ['mix', 'auxes', 'fx', 'eq', 'dyn', 'gate'];
    const auxFilter = Array.isArray(opts.auxFilter) ? opts.auxFilter.map(Number) : [];

    const snapshot = this.bridge.getSnapshot();
    const entries = {}; // relative suffix (se scope==='channel') ou full key (se scope==='mix')

    const collectFromDict = (dict, type) => {
      for (const [fullKey, rawVal] of Object.entries(dict)) {
        for (const ch of channels) {
          const prefix = ch + '.';
          if (!fullKey.startsWith(prefix)) continue;
          const suffix = fullKey.slice(prefix.length);
          const matched = sections.some((sec) => {
            const fn = SECTION_MATCHERS[sec];
            return fn ? fn(suffix, auxFilter) : false;
          });
          if (!matched) continue;

          const storeKey = scope === 'channel' && channels.length === 1 ? suffix : fullKey;
          entries[storeKey] = {
            type,
            value: type === 'SETD' ? parseFloat(rawVal) : rawVal
          };
        }

        // Ganho de hardware (hw.X.gain) quando o canal i.X tem src = hw.Y
        if (sections.includes('gain')) {
          for (const ch of channels) {
            if (!ch.startsWith('i.')) continue;
            const src = snapshot.sets[`${ch}.src`];
            if (src && src.startsWith('hw.') && fullKey === `${src}.gain`) {
              const storeKey = scope === 'channel' && channels.length === 1 ? '__hw_gain' : `${ch}.__hw_gain`;
              entries[storeKey] = { type: 'SETD', value: parseFloat(rawVal) };
            }
          }
        }
      }
    };

    collectFromDict(snapshot.setd, 'SETD');
    collectFromDict(snapshot.sets, 'SETS');

    const cfg = this.store.getConfig();
    if (!Array.isArray(cfg.presets)) cfg.presets = [];

    const id =
      (opts.id && String(opts.id).trim()) ||
      `pr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    const preset = {
      id,
      name,
      scope,
      sourceChannels: channels,
      sections,
      auxFilter,
      paramCount: Object.keys(entries).length,
      updatedAt: new Date().toISOString(),
      entries
    };

    const idx = cfg.presets.findIndex((p) => p.id === id);
    if (idx >= 0) cfg.presets[idx] = preset;
    else cfg.presets.unshift(preset);

    this.store.save();
    this.emit('update', this.listPresets());
    return preset;
  }

  deletePreset(id) {
    const cfg = this.store.getConfig();
    cfg.presets = (cfg.presets || []).filter((p) => p.id !== id);
    this.store.save();
    this.emit('update', this.listPresets());
    return this.listPresets();
  }

  /**
   * Aplica um preset salvo.
   * Se scope === 'channel', pode ser aplicado em qualquer targetChannel (ex: 'i.5').
   * Permite filtrar quais seções carregar (recallSafe / loadSections) e usar fadeMs suave para volumes!
   */
  loadPreset(id, { targetChannel = null, loadSections = null, fadeMs = 0 } = {}) {
    const preset = this.listPresets().find((p) => p.id === id);
    if (!preset) throw new Error(`Preset não encontrado: ${id}`);

    const entries = preset.entries || {};
    const target = targetChannel || (preset.sourceChannels && preset.sourceChannels[0]) || 'i.0';
    const allowedSections = Array.isArray(loadSections) && loadSections.length ? loadSections : null;

    const immediateOps = [];
    const fadeOps = [];
    const undoChanges = [];

    for (const [k, item] of Object.entries(entries)) {
      let realKey;
      let suffix;

      if (preset.scope === 'channel' && Array.isArray(preset.sourceChannels) && preset.sourceChannels.length === 1) {
        if (k === '__hw_gain') {
          const hwSrc = this.bridge.getParam(`${target}.src`);
          if (!hwSrc || !String(hwSrc).startsWith('hw.')) continue;
          realKey = `${hwSrc}.gain`;
          suffix = 'gain';
        } else {
          realKey = `${target}.${k}`;
          suffix = k;
        }
      } else {
        if (k.endsWith('.__hw_gain')) {
          const ch = k.replace('.__hw_gain', '');
          const hwSrc = this.bridge.getParam(`${ch}.src`);
          if (!hwSrc || !String(hwSrc).startsWith('hw.')) continue;
          realKey = `${hwSrc}.gain`;
          suffix = 'gain';
        } else {
          realKey = k;
          const parts = k.split('.');
          suffix = parts.slice(2).join('.');
        }
      }

      if (realKey.endsWith('.mute') || realKey.endsWith('.forceunmute')) continue;

      if (allowedSections) {
        const ok = allowedSections.some((sec) => {
          const fn = SECTION_MATCHERS[sec];
          return fn ? fn(suffix) : false;
        });
        if (!ok) continue;
      }

      const beforeRaw = this.bridge.getRawParam(realKey);
      const beforeVal = beforeRaw ? beforeRaw.value : item.type === 'SETD' ? 0 : '';
      const afterVal = item.value;

      if (beforeVal === afterVal) continue;

      undoChanges.push({ key: realKey, before: beforeVal, after: afterVal, type: item.type });

      const isVolumeFader =
        item.type === 'SETD' &&
        (suffix === 'mix' || /^aux\.\d+\.value$/.test(suffix) || /^fx\.\d+\.value$/.test(suffix));

      if (fadeMs > 0 && isVolumeFader) {
        fadeOps.push({ key: realKey, from: Number(beforeVal) || 0, to: Number(afterVal) });
      } else {
        immediateOps.push({ key: realKey, value: afterVal });
      }
    }

    for (const op of immediateOps) {
      this.bridge.setParam(op.key, op.value, { source: 'preset' });
    }

    if (fadeOps.length > 0) {
      this._runFade(fadeOps, fadeMs);
    }

    if (this.undo && undoChanges.length > 0) {
      this.undo.recordBatch(`Carregar Preset "${preset.name}"`, undoChanges);
    }

    return {
      presetId: preset.id,
      presetName: preset.name,
      appliedCount: immediateOps.length + fadeOps.length,
      fadedCount: fadeOps.length
    };
  }

  _runFade(fadeOps, fadeMs) {
    // Cancela qualquer fade em andamento que toque nas mesmas chaves para evitar disputa de timers
    const incomingKeys = new Set(fadeOps.map((op) => op.key));
    for (const active of [...this._activeFades]) {
      active.ops = active.ops.filter((op) => !incomingKeys.has(op.key));
      if (active.ops.length === 0) {
        clearInterval(active.timer);
        this._activeFades.delete(active);
      }
    }

    const start = Date.now();
    const duration = Math.max(50, Math.min(10000, Number(fadeMs) || 300));
    const entry = { ops: [...fadeOps], timer: null };
    entry.timer = setInterval(() => {
      const t = Math.min(1, (Date.now() - start) / duration);
      // Curva smoothstep para transição musical suave
      const eased = t * t * (3 - 2 * t);
      for (const op of entry.ops) {
        const val = op.from + (op.to - op.from) * eased;
        this.bridge.setParam(op.key, val, { source: 'preset-fade' });
      }
      if (t >= 1 || entry.ops.length === 0) {
        clearInterval(entry.timer);
        this._activeFades.delete(entry);
      }
    }, 30);
    this._activeFades.add(entry);
  }

  stopAllFades() {
    for (const active of this._activeFades) clearInterval(active.timer);
    this._activeFades.clear();
  }

  // ==================== CÓPIA RÁPIDA ====================
  copyAuxToAux(srcAux, dstAux, { includeMute = true, includePan = true, includePost = true } = {}) {
    const s = Number(srcAux);
    const d = Number(dstAux);
    if (!Number.isInteger(s) || !Number.isInteger(d) || s < 0 || s > 9 || d < 0 || d > 9 || s === d) {
      throw new Error('Aux de origem e destino inválidos');
    }

    const catalog = this.bridge.getChannelCatalog().channels.filter((c) => c.hasAux);
    const props = ['value'];
    if (includeMute) props.push('mute');
    if (includePan) props.push('pan');
    if (includePost) props.push('post', 'postproc');

    const changes = [];
    for (const ch of catalog) {
      for (const prop of props) {
        const srcKey = `${ch.id}.aux.${s}.${prop}`;
        const dstKey = `${ch.id}.aux.${d}.${prop}`;
        const srcVal = this.bridge.getParam(srcKey);
        if (srcVal === undefined) continue;
        const dstVal = this.bridge.getParam(dstKey);
        if (dstVal !== srcVal) {
          changes.push({ key: dstKey, before: dstVal ?? 0, after: srcVal, type: 'SETD' });
          this.bridge.setParam(dstKey, srcVal, { source: 'copy' });
        }
      }
    }

    if (this.undo && changes.length > 0) {
      this.undo.recordBatch(`Copiar AUX ${s + 1} → AUX ${d + 1}`, changes);
    }
    return { copiedParams: changes.length };
  }

  copyMasterToAux(dstAux, { includeMute = true, includePan = true } = {}) {
    const d = Number(dstAux);
    if (!Number.isInteger(d) || d < 0 || d > 9) throw new Error('Aux de destino inválido');

    const catalog = this.bridge.getChannelCatalog().channels.filter((c) => c.hasAux);
    const changes = [];

    for (const ch of catalog) {
      const pairs = [['mix', 'value']];
      if (includeMute) pairs.push(['mute', 'mute']);
      if (includePan) pairs.push(['pan', 'pan']);

      for (const [srcProp, dstProp] of pairs) {
        const srcVal = this.bridge.getParam(`${ch.id}.${srcProp}`);
        if (srcVal === undefined) continue;
        const dstKey = `${ch.id}.aux.${d}.${dstProp}`;
        const dstVal = this.bridge.getParam(dstKey);
        if (dstVal !== srcVal) {
          changes.push({ key: dstKey, before: dstVal ?? 0, after: srcVal, type: 'SETD' });
          this.bridge.setParam(dstKey, srcVal, { source: 'copy' });
        }
      }
    }

    if (this.undo && changes.length > 0) {
      this.undo.recordBatch(`Copiar Master → AUX ${d + 1}`, changes);
    }
    return { copiedParams: changes.length };
  }

  copyChannelToChannel(srcChannel, dstChannel, sections = ['eq', 'dyn', 'gate']) {
    const chRe = /^[ilpfsa]\.\d+$/;
    if (!chRe.test(String(srcChannel || '')) || !chRe.test(String(dstChannel || '')) || srcChannel === dstChannel) {
      throw new Error('Canais de origem e destino inválidos');
    }
    const cleanSections = Array.isArray(sections) && sections.length ? sections.map(String) : ['eq', 'dyn', 'gate'];
    const snapshot = this.bridge.getSnapshot();
    const changes = [];

    const copyDict = (dict, type) => {
      const prefix = srcChannel + '.';
      for (const [fullKey, rawVal] of Object.entries(dict)) {
        if (!fullKey.startsWith(prefix)) continue;
        const suffix = fullKey.slice(prefix.length);
        const matched = cleanSections.some((sec) => {
          const fn = SECTION_MATCHERS[sec];
          return fn ? fn(suffix) : false;
        });
        if (!matched) continue;

        const dstKey = `${dstChannel}.${suffix}`;
        const val = type === 'SETD' ? parseFloat(rawVal) : rawVal;
        if (type === 'SETD' && !Number.isFinite(val)) continue;
        const beforeRaw = this.bridge.getRawParam(dstKey);
        const beforeVal = beforeRaw ? beforeRaw.value : type === 'SETD' ? 0 : '';
        if (beforeVal !== val) {
          changes.push({ key: dstKey, before: beforeVal, after: val, type });
          this.bridge.setParam(dstKey, val, { source: 'copy' });
        }
      }
    };

    copyDict(snapshot.setd, 'SETD');
    copyDict(snapshot.sets, 'SETS');

    // Se 'gain' foi selecionado entre dois canais de entrada com pré-amp hw.*, copia também hw.*.gain
    if (cleanSections.includes('gain') && srcChannel.startsWith('i.') && dstChannel.startsWith('i.')) {
      const srcHw = snapshot.sets[`${srcChannel}.src`];
      const dstHw = snapshot.sets[`${dstChannel}.src`];
      if (srcHw && dstHw && srcHw.startsWith('hw.') && dstHw.startsWith('hw.') && `${srcHw}.gain` in snapshot.setd) {
        const val = parseFloat(snapshot.setd[`${srcHw}.gain`]);
        if (Number.isFinite(val)) {
          const dstKey = `${dstHw}.gain`;
          const beforeVal = this.bridge.getParam(dstKey) ?? 0;
          if (beforeVal !== val) {
            changes.push({ key: dstKey, before: beforeVal, after: val, type: 'SETD' });
            this.bridge.setParam(dstKey, val, { source: 'copy' });
          }
        }
      }
    }

    if (this.undo && changes.length > 0) {
      this.undo.recordBatch(`Copiar ${srcChannel} → ${dstChannel} (${cleanSections.join(', ')})`, changes);
    }
    return { copiedParams: changes.length };
  }
}

module.exports = { PresetsEngine, SECTION_MATCHERS };
