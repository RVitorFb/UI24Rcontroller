'use strict';

const { EventEmitter } = require('events');
const { attenuateFaderDb, vuNormToDb, clamp } = require('./audio-math');

function finiteOr(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * DuckingEngine: Auto-Ducking por via de Aux em tempo real.
 *
 * Lê continuamente os pacotes VU2^ decodificados do canal(is) gatilho (Talkback),
 * mesmo que o Talkback esteja mutado no Master (usa nível pré-fader `pre`!).
 *
 * Para cada Aux (0..9), mantém uma máquina de estado independente (envelope):
 *   - enabled: boolean
 *   - thresholdDb: ex. -32 dB
 *   - reductionDb: ex. -12 dB (valor negativo)
 *   - attackMs: velocidade de descida (ex. 50 ms)
 *   - holdMs: tempo segurando após parar de falar (ex. 350 ms)
 *   - releaseMs: velocidade de retorno suave (ex. 600 ms)
 *   - targetChannels: ['i.0', 'i.1', ...] (canais que serão abaixados nesse Aux)
 */
class DuckingEngine extends EventEmitter {
  constructor({ bridge, store }) {
    super();
    this.bridge = bridge;
    this.store = store;

    // Estado de envelope por Aux (0..9)
    this._auxRuntime = {};
    for (let i = 0; i < 10; i++) {
      this._auxRuntime[String(i)] = {
        currentDepth: 0,      // 0 = sem redução, 1 = redução máxima (reductionDb)
        holdUntil: 0,
        active: false,
        baseValues: new Map(), // key -> valor original do fader antes do ducking
        lastSent: new Map(),   // key -> último valor enviado pelo ducking
        recentSent: new Map()  // key -> Array<{ val, at }> (evita eco atrasado da Ui24R real!)
      };
    }

    this._lastTriggerDb = -80;
    this._lastVuAt = 0;
    this._lastTickAt = Date.now();
    this._tickTimer = null;
    this._telemetryCounter = 0;

    // Acompanha mexidas manuais do operador para atualizar baseValues sem brigar
    this.bridge.on('change', ({ key, value, source }) => {
      if (source === 'ducking') return;
      this._onExternalChange(key, value, source);
    });

    this.bridge.on('vuParsed', (vu) => {
      this._onVu(vu);
    });
  }

  start() {
    if (this._tickTimer) return;
    this._lastTickAt = Date.now();
    this._tickTimer = setInterval(() => this.tick(Date.now()), 35);
  }

  stop() {
    if (this._tickTimer) {
      clearInterval(this._tickTimer);
      this._tickTimer = null;
    }
    this.releaseAllImmediate();
  }

  getConfig() {
    return this.store.getConfig().ducking;
  }

  updateConfig(patch) {
    const cfg = this.store.getConfig();
    const prev = cfg.ducking;

    // Se desabilitou globalmente ou mudou canais, restaura valores antes
    const next = {
      ...prev,
      ...patch,
      auxConfigs: { ...prev.auxConfigs }
    };

    if (Array.isArray(patch.triggerChannels)) {
      const cleaned = [...new Set(patch.triggerChannels.map(String).filter(Boolean))];
      next.triggerChannels = cleaned;
      next.triggerChannel = cleaned[0] || '';
    } else if (patch.triggerChannel) {
      next.triggerChannel = String(patch.triggerChannel);
      next.triggerChannels = [next.triggerChannel];
    }

    if (patch.auxConfigs) {
      for (const [auxKey, auxPatch] of Object.entries(patch.auxConfigs)) {
        const idx = String(auxKey);
        if (!next.auxConfigs[idx]) continue;
        const merged = {
          ...next.auxConfigs[idx],
          ...auxPatch
        };
        merged.thresholdDb = clamp(finiteOr(merged.thresholdDb, -32), -70, 0);
        merged.reductionDb = clamp(finiteOr(merged.reductionDb, -12), -40, -1);
        merged.attackMs = clamp(finiteOr(merged.attackMs, 60), 10, 2000);
        merged.holdMs = clamp(finiteOr(merged.holdMs, 350), 0, 5000);
        merged.releaseMs = clamp(finiteOr(merged.releaseMs, 600), 30, 5000);
        merged.targetChannels = [...new Set((merged.targetChannels || []).map(String))];
        next.auxConfigs[idx] = merged;

        if (!merged.enabled) {
          this._restoreAuxImmediate(idx);
        } else {
          // Restaura canais que foram removidos da lista de alvos desse Aux
          const rt = this._auxRuntime[idx];
          if (rt) {
            const allowedKeys = new Set(merged.targetChannels.map((c) => `${c}.aux.${idx}.value`));
            for (const [k, baseVal] of rt.baseValues.entries()) {
              if (!allowedKeys.has(k)) {
                this.bridge.setParam(k, baseVal, { source: 'ducking' });
                rt.baseValues.delete(k);
                rt.lastSent.delete(k);
              }
            }
          }
        }
      }
    }

    cfg.ducking = next;
    this.store.save();

    if (!next.enabled) {
      this.releaseAllImmediate();
    }

    this.emit('update', this.getState());
    return this.getState();
  }

  _getTriggerChannels() {
    const d = this.getConfig();
    if (Array.isArray(d.triggerChannels)) return d.triggerChannels;
    return d.triggerChannel ? [d.triggerChannel] : ['i.23'];
  }

  _onVu(vu) {
    if (!vu) return;
    this._lastVuAt = Date.now();
    const triggers = this._getTriggerChannels();
    let maxNorm = 0;
    for (const ch of triggers) {
      const [prefix, idxStr] = String(ch).split('.');
      const idx = parseInt(idxStr, 10);
      if (prefix === 'i' && vu.inputs && vu.inputs[idx]) {
        // Usa pre-fader (pre) para que o talkback funcione mesmo mutado no Master!
        const lvl = Math.max(vu.inputs[idx].pre, vu.inputs[idx].post);
        if (lvl > maxNorm) maxNorm = lvl;
      } else if (prefix === 'l' && vu.lines && vu.lines[idx]) {
        const lvl = Math.max(vu.lines[idx].pre, vu.lines[idx].post);
        if (lvl > maxNorm) maxNorm = lvl;
      }
    }
    this._lastTriggerDb = vuNormToDb(maxNorm);
  }

  _recordSent(rt, key, val) {
    rt.lastSent.set(key, val);
    const now = Date.now();
    let list = rt.recentSent.get(key);
    if (!list) {
      list = [];
      rt.recentSent.set(key, list);
    }
    list.push({ val, at: now });
    // Mantém janela de 800ms para ignorar ecos atrasados da Ui24R física
    while (list.length > 0 && (list.length > 24 || now - list[0].at > 800)) {
      list.shift();
    }
  }

  _onExternalChange(key, value, source) {
    if (!Number.isFinite(value)) return;
    const match = /^([ilpf]\.\d+)\.aux\.(\d+)\.value$/.exec(key);
    if (!match) return;
    const auxIdx = match[2];
    const rt = this._auxRuntime[auxIdx];
    if (!rt) return;

    const lastSent = rt.lastSent.get(key);
    if (lastSent !== undefined && Math.abs(lastSent - value) < 0.004) {
      return; // Foi nossa própria escrita
    }

    // Ignora eco atrasado do hardware Ui24R de qualquer passo recente enviado nos últimos 800ms
    const recent = rt.recentSent.get(key);
    if (source === 'upstream' && recent && recent.length > 0) {
      const now = Date.now();
      for (let i = recent.length - 1; i >= 0; i--) {
        if (now - recent[i].at > 800) break;
        if (Math.abs(recent[i].val - value) < 0.006) return;
      }
    }

    // Operador mexeu manualmente no fader durante o ducking: recalcula baseVal compensando a atenuação atual
    if (rt.currentDepth > 0.01) {
      const auxCfg = this.getConfig().auxConfigs && this.getConfig().auxConfigs[auxIdx];
      const deltaDb = auxCfg ? finiteOr(auxCfg.reductionDb, -12) * rt.currentDepth : 0;
      const compensated = deltaDb < -0.1 ? attenuateFaderDb(value, -deltaDb) : value;
      rt.baseValues.set(key, clamp(compensated, 0, 1));
    }
  }

  /**
   * Executa um passo do envelope de ducking (chamado a cada 35ms ou diretamente nos testes).
   */
  tick(now = Date.now(), overrideTriggerDb = null) {
    const dt = Math.max(1, Math.min(250, now - this._lastTickAt));
    this._lastTickAt = now;

    if (overrideTriggerDb !== null) {
      this._lastTriggerDb = finiteOr(overrideTriggerDb, -80);
    } else if (!this.bridge.connected || (this._lastVuAt > 0 && now - this._lastVuAt > 600)) {
      // Se a mesa desconectar ou o VU parar de chegar, solta o gatilho suavemente
      this._lastTriggerDb = -80;
    }

    const d = this.getConfig();
    if (!d || !d.enabled) return;

    const triggerDb = this._lastTriggerDb;
    let anyChanged = false;

    for (let i = 0; i < 10; i++) {
      const idx = String(i);
      const auxCfg = d.auxConfigs && d.auxConfigs[idx];
      const rt = this._auxRuntime[idx];
      if (!auxCfg || !auxCfg.enabled || !auxCfg.targetChannels || auxCfg.targetChannels.length === 0) {
        if (rt.currentDepth > 0) {
          this._restoreAuxImmediate(idx);
          anyChanged = true;
        }
        continue;
      }

      const isTriggered = triggerDb >= auxCfg.thresholdDb;
      if (isTriggered) {
        rt.holdUntil = now + (auxCfg.holdMs || 0);
      }
      const shouldDuck = isTriggered || now < rt.holdUntil;
      const prevDepth = rt.currentDepth;

      if (shouldDuck) {
        const step = dt / Math.max(10, auxCfg.attackMs || 50);
        rt.currentDepth = Math.min(1, rt.currentDepth + step);
      } else {
        const step = dt / Math.max(30, auxCfg.releaseMs || 500);
        rt.currentDepth = Math.max(0, rt.currentDepth - step);
      }

      const wasActive = rt.active;
      rt.active = rt.currentDepth > 0.005;

      if (Math.abs(rt.currentDepth - prevDepth) > 0.004 || wasActive !== rt.active) {
        anyChanged = true;
        this._applyAuxDepth(idx, auxCfg, rt);
      }
    }

    this._telemetryCounter++;
    if (anyChanged || this._telemetryCounter % 4 === 0) {
      this.emit('telemetry', this.getTelemetry());
    }
  }

  _applyAuxDepth(auxIdx, auxCfg, rt) {
    const deltaDb = auxCfg.reductionDb * rt.currentDepth; // ex: -12 * 0.5 = -6 dB

    for (const ch of auxCfg.targetChannels) {
      // Evita que o canal gatilho abaixe a si mesmo!
      if (this._getTriggerChannels().includes(ch)) continue;

      const key = `${ch}.aux.${auxIdx}.value`;
      if (!rt.baseValues.has(key)) {
        const current = Number(this.bridge.getParam(key) ?? 0);
        rt.baseValues.set(key, current);
      }

      const baseVal = rt.baseValues.get(key);
      if (rt.currentDepth <= 0.005) {
        // Retornou ao normal — restaura valor base exato e limpa
        this._recordSent(rt, key, baseVal);
        this.bridge.setParam(key, baseVal, { source: 'ducking' });
        rt.baseValues.delete(key);
        rt.lastSent.delete(key);
      } else {
        const duckedVal = attenuateFaderDb(baseVal, deltaDb);
        const last = rt.lastSent.get(key);
        if (last === undefined || Math.abs(last - duckedVal) >= 0.0015) {
          this._recordSent(rt, key, duckedVal);
          this.bridge.setParam(key, duckedVal, { source: 'ducking' });
        }
      }
    }
  }

  _restoreAuxImmediate(auxIdx) {
    const rt = this._auxRuntime[auxIdx];
    if (!rt) return;
    for (const [key, baseVal] of rt.baseValues.entries()) {
      this._recordSent(rt, key, baseVal);
      this.bridge.setParam(key, baseVal, { source: 'ducking' });
    }
    rt.baseValues.clear();
    rt.lastSent.clear();
    rt.recentSent.clear();
    rt.currentDepth = 0;
    rt.holdUntil = 0;
    rt.active = false;
  }

  releaseAllImmediate() {
    for (let i = 0; i < 10; i++) {
      this._restoreAuxImmediate(String(i));
    }
    this.emit('telemetry', this.getTelemetry());
  }

  getTelemetry() {
    const d = this.getConfig();
    const auxStatus = {};
    for (let i = 0; i < 10; i++) {
      const idx = String(i);
      const cfg = d.auxConfigs[idx] || {};
      const rt = this._auxRuntime[idx];
      auxStatus[idx] = {
        enabled: !!cfg.enabled,
        active: rt.active,
        depth: Number(rt.currentDepth.toFixed(3)),
        currentReductionDb: Number(((cfg.reductionDb || -12) * rt.currentDepth).toFixed(1))
      };
    }
    return {
      enabled: !!d.enabled,
      triggerDb: Number(this._lastTriggerDb.toFixed(1)),
      auxStatus
    };
  }

  getState() {
    return {
      config: this.getConfig(),
      telemetry: this.getTelemetry()
    };
  }
}

module.exports = { DuckingEngine };
