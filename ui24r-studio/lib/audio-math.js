'use strict';

// Constantes e curvas exatas extraídas de mixer.html da Soundcraft Ui24R
const ZERO_DB_POS = 0.7647058823529421;
const VU_SCALE = 0.004167508166392142;

function clamp(v, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return min;
  return n < min ? min : n > max ? max : n;
}

/**
 * Converte posição do fader [0..1] para ganho linear (exata da Ui24R).
 */
function faderToLinear(a) {
  a = clamp(Number(a) || 0, 0, 1);
  return (
    2.676529517952372e-4 *
    Math.exp(
      a *
        (23.90844819639692 +
          a * (-26.23877598214595 + (12.195249692570245 - 0.4878099877028098 * a) * a))
    ) *
    (a < 0.055 ? Math.sin(28.559933214452666 * a) : 1)
  );
}

/**
 * Converte posição do fader [0..1] para dB (-200 a +10 dB).
 */
function faderToDb(a) {
  const lin = faderToLinear(a);
  if (lin < 1e-10) return -200;
  return (20 * Math.log(lin)) / Math.LN10;
}

/**
 * Converte dB (-200 a +10) para posição do fader [0..1] por busca binária exata.
 */
function dbToFader(db) {
  const d = Number(db);
  if (!Number.isFinite(d) || d <= -200) return 0;
  if (d >= 10) return 1;
  const target = Math.pow(10, d / 20);
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 64; i++) {
    const mid = 0.5 * (lo + hi);
    const val = faderToLinear(mid);
    if (Math.abs(val - target) < 1e-10) return mid;
    if (val > target) hi = mid;
    else lo = mid;
  }
  return 0.5 * (lo + hi);
}

/**
 * Aplica atenuação em dB (ex: -12) a uma posição de fader [0..1].
 */
function attenuateFaderDb(faderPos, deltaDb) {
  const pos = Number(faderPos);
  if (!Number.isFinite(pos) || pos <= 0.001) return 0;
  const delta = Number(deltaDb);
  if (!Number.isFinite(delta)) return clamp(pos, 0, 1);
  const currentDb = faderToDb(pos);
  return dbToFader(currentDb + delta);
}

function deconvertVU(byteVal) {
  return VU_SCALE * byteVal;
}

function vuToByte(normVal) {
  return clamp(Math.round(normVal / VU_SCALE), 0, 255);
}

/**
 * Converte valor normalizado VU (0..1.06) para dBFS aproximado (VU_RANGE = 80 dB da Ui24R).
 */
function vuNormToDb(normVal) {
  const n = Number(normVal);
  if (!Number.isFinite(n) || n <= 0.001) return -80;
  return clamp((n - 1) * 80, -80, 6);
}

/**
 * Decodifica um pacote VU2^... da Ui24R em níveis estruturados.
 * Header: [nIn, nMedia, nSub, nFx, nAux, nLine, nMaster, flags]
 */
function parseVU2(line) {
  if (!line || !line.startsWith('VU2^')) return null;
  let buf;
  try {
    buf = Buffer.from(line.slice(4), 'base64');
  } catch {
    return null;
  }
  if (buf.length < 8) return null;

  const nIn = buf[0];
  const nMedia = buf[1];
  const nSub = buf[2];
  const nFx = buf[3];
  const nAux = buf[4];
  const nLine = buf[5];
  const nMaster = buf[6];

  const expectedMin = 8 + 6 * nIn + 6 * nMedia + 7 * nSub + 7 * nFx + 5 * nAux + 5 * nMaster;
  if (buf.length < expectedMin) return null;

  let off = 8;
  const inputs = new Array(nIn);
  for (let i = 0; i < nIn; i++) {
    const l = off + 6 * i;
    inputs[i] = {
      pre: deconvertVU(buf[l]),
      post: deconvertVU(buf[l + 1]),
      postFader: deconvertVU(buf[l + 2]),
      clip: deconvertVU(buf[l + 2]) >= 1.0 || deconvertVU(buf[l]) >= 1.0
    };
  }
  off += 6 * nIn;

  const media = new Array(nMedia);
  for (let i = 0; i < nMedia; i++) {
    const l = off + 6 * i;
    media[i] = {
      pre: deconvertVU(buf[l]),
      post: deconvertVU(buf[l + 1]),
      postFader: deconvertVU(buf[l + 2])
    };
  }
  off += 6 * nMedia;

  off += 7 * nSub;
  off += 7 * nFx;

  const auxes = new Array(nAux);
  for (let i = 0; i < nAux; i++) {
    const l = off + 5 * i;
    const pre = deconvertVU(buf[l]);
    const out = deconvertVU(buf[l + 1]);
    auxes[i] = {
      pre,
      out,
      db: vuNormToDb(out),
      clip: out >= 1.0
    };
  }
  off += 5 * nAux;

  const master = {
    left: nMaster >= 1 ? deconvertVU(buf[off + 1]) : 0,
    right: nMaster >= 2 ? deconvertVU(buf[off + 6]) : 0
  };
  off += 5 * nMaster;

  const lines = new Array(nLine);
  for (let i = 0; i < nLine; i++) {
    const l = off + 6 * i;
    if (l + 2 < buf.length) {
      lines[i] = {
        pre: deconvertVU(buf[l]),
        post: deconvertVU(buf[l + 1]),
        postFader: deconvertVU(buf[l + 2])
      };
    } else {
      lines[i] = { pre: 0, post: 0, postFader: 0 };
    }
  }

  return { nIn, nMedia, nSub, nFx, nAux, nLine, nMaster, inputs, media, auxes, master, lines };
}

/**
 * Modifica valores específicos dentro de um frame VU2^ existente (usado no simulador para
 * testar Talkback Ducking e alertas de Clip/Silêncio do Mini-HUD da Live!).
 */
function patchVU2(line, { inputOverrides = {}, auxOverrides = {} } = {}) {
  if (!line || !line.startsWith('VU2^')) return line;
  let buf;
  try {
    buf = Buffer.from(line.slice(4), 'base64');
  } catch {
    return line;
  }
  if (buf.length < 8) return line;
  const nIn = buf[0];
  const nMedia = buf[1];
  const nSub = buf[2];
  const nFx = buf[3];
  const nAux = buf[4];

  for (const [idxStr, val] of Object.entries(inputOverrides)) {
    const idx = Number(idxStr);
    if (Number.isInteger(idx) && idx >= 0 && idx < nIn) {
      const l = 8 + 6 * idx;
      if (l + 2 < buf.length) {
        const b = vuToByte(val);
        buf[l] = b;
        buf[l + 1] = b;
        buf[l + 2] = b;
      }
    }
  }

  const auxOff = 8 + 6 * nIn + 6 * nMedia + 7 * nSub + 7 * nFx;
  for (const [idxStr, val] of Object.entries(auxOverrides)) {
    const idx = Number(idxStr);
    if (Number.isInteger(idx) && idx >= 0 && idx < nAux) {
      const l = auxOff + 5 * idx;
      if (l + 1 < buf.length) {
        const b = vuToByte(val);
        buf[l] = b;
        buf[l + 1] = b;
      }
    }
  }

  return 'VU2^' + buf.toString('base64');
}

module.exports = {
  ZERO_DB_POS,
  VU_SCALE,
  clamp,
  faderToLinear,
  faderToDb,
  dbToFader,
  attenuateFaderDb,
  deconvertVU,
  vuToByte,
  vuNormToDb,
  parseVU2,
  patchVU2
};
