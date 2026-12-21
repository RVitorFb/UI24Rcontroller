'use strict';

const { EventEmitter } = require('events');

/**
 * UndoEngine: Histórico Undo / Redo inteligente (até 50 passos).
 * - Agrupa automaticamente arrastos contínuos de fader na mesma chave dentro de 600ms
 *   em 1 único passo de Undo (guardando o valor antes de começar a mexer e o valor final).
 * - Suporta lotes atômicos (`recordBatch`) para Presets, Cópias Rápidas e Smart Mutes.
 * - Ignora mudanças automáticas de Ducking/Undo/Redo para nunca poluir o histórico.
 */
class UndoEngine extends EventEmitter {
  constructor({ bridge, maxEntries = 50, gestureWindowMs = 600 }) {
    super();
    this.bridge = bridge;
    this.maxEntries = maxEntries;
    this.gestureWindowMs = gestureWindowMs;
    this.undoStack = [];
    this.redoStack = [];
    this._lastSingle = null; // { key, entry, time }
  }

  recordClientChange(key, before, after, type = 'SETD') {
    if (type === 'SETD' && (!Number.isFinite(Number(before)) || !Number.isFinite(Number(after)))) return;
    if (before === after) return;
    // Ignora chaves efêmeras/internas que não fazem sentido desfazer
    if (key.startsWith('var.') || key.startsWith('settings.udp') || key.endsWith('.prmod')) return;

    const now = Date.now();
    // Se for o mesmo parâmetro mexido em sequência rápida (arrastando fader), agrupa no mesmo gesto
    if (
      this._lastSingle &&
      this._lastSingle.key === key &&
      now - this._lastSingle.time <= this.gestureWindowMs &&
      this.undoStack.length > 0 &&
      this.undoStack[this.undoStack.length - 1] === this._lastSingle.entry
    ) {
      this._lastSingle.entry.changes[0].after = after;
      this._lastSingle.time = now;
      // Se voltou exatamente ao valor original dentro da janela do gesto, descarta entrada vazia
      if (this._lastSingle.entry.changes[0].before === after) {
        this.undoStack.pop();
        this._lastSingle = null;
      }
      this.emit('update', this.getSummary());
      return;
    }

    const entry = {
      id: `u-${now}-${Math.random().toString(36).slice(2, 5)}`,
      label: this._formatKeyLabel(key),
      timestamp: now,
      changes: [{ key, before, after, type }]
    };

    this._push(entry);
    this._lastSingle = { key, entry, time: now };
  }

  recordBatch(label, changes) {
    if (!Array.isArray(changes) || changes.length === 0) return;
    this._lastSingle = null;
    this._push({
      id: `b-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      label,
      timestamp: Date.now(),
      changes: changes.map((c) => ({ ...c }))
    });
  }

  _push(entry) {
    this.undoStack.push(entry);
    if (this.undoStack.length > this.maxEntries) {
      this.undoStack.shift();
    }
    this.redoStack = [];
    this.emit('update', this.getSummary());
  }

  undo() {
    if (this.undoStack.length === 0) return null;
    this._lastSingle = null;
    const entry = this.undoStack.pop();
    for (let i = entry.changes.length - 1; i >= 0; i--) {
      const ch = entry.changes[i];
      this.bridge.setParam(ch.key, ch.before, { source: 'undo' });
    }
    this.redoStack.push(entry);
    this.emit('update', this.getSummary());
    return entry;
  }

  redo() {
    if (this.redoStack.length === 0) return null;
    this._lastSingle = null;
    const entry = this.redoStack.pop();
    for (const ch of entry.changes) {
      this.bridge.setParam(ch.key, ch.after, { source: 'redo' });
    }
    this.undoStack.push(entry);
    this.emit('update', this.getSummary());
    return entry;
  }

  clear() {
    this.undoStack = [];
    this.redoStack = [];
    this._lastSingle = null;
    this.emit('update', this.getSummary());
  }

  getSummary() {
    return {
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      undoCount: this.undoStack.length,
      redoCount: this.redoStack.length,
      nextUndoLabel: this.undoStack.length ? this.undoStack[this.undoStack.length - 1].label : null,
      nextRedoLabel: this.redoStack.length ? this.redoStack[this.redoStack.length - 1].label : null,
      recent: this.undoStack.slice(-10).reverse().map((e) => ({
        id: e.id,
        label: e.label,
        count: e.changes.length,
        timestamp: e.timestamp
      }))
    };
  }

  _formatKeyLabel(key) {
    const parts = key.split('.');
    if (key === 'm.mix') return 'Master Fader';
    if (key === 'mgmask') return 'Mute Groups da Mesa';
    if (parts[0] === 'i' && parts.length >= 3) {
      const chNum = Number(parts[1]) + 1;
      const chName = this.bridge.getParam(`i.${parts[1]}.name`) || `CH ${chNum}`;
      if (parts[2] === 'mix') return `${chName}: Fader Master`;
      if (parts[2] === 'mute') return `${chName}: Mute`;
      if (parts[2] === 'pan') return `${chName}: Pan`;
      if (parts[2] === 'aux') return `${chName}: Aux ${Number(parts[3]) + 1} (${parts[4]})`;
      if (parts[2] === 'eq') return `${chName}: EQ`;
      if (parts[2] === 'dyn') return `${chName}: Compressor`;
      if (parts[2] === 'gate') return `${chName}: Gate`;
      return `${chName}: ${parts.slice(2).join('.')}`;
    }
    if (parts[0] === 'a' && parts.length >= 3) {
      const auxNum = Number(parts[1]) + 1;
      return `AUX ${auxNum}: ${parts.slice(2).join('.')}`;
    }
    return key;
  }
}

module.exports = { UndoEngine };
