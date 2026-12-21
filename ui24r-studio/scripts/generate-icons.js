'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// Gerador PNG puro em Node.js (zero dependências) para ícones PWA reais aceitos pelo Chrome Android / iOS
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function renderIconPng(size) {
  const rgba = Buffer.alloc(size * size * 4);

  const setPx = (x, y, r, g, b, a = 255) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const i = (y * size + x) * 4;
    if (a >= 255) {
      rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = 255;
    } else if (a > 0) {
      const k = a / 255;
      rgba[i] = Math.round(r * k + rgba[i] * (1 - k));
      rgba[i + 1] = Math.round(g * k + rgba[i + 1] * (1 - k));
      rgba[i + 2] = Math.round(b * k + rgba[i + 2] * (1 - k));
      rgba[i + 3] = 255;
    }
  };

  const fillRoundRect = (rx, ry, rw, rh, rad, r, g, b, a = 255) => {
    const x0 = Math.max(0, Math.floor(rx));
    const y0 = Math.max(0, Math.floor(ry));
    const x1 = Math.min(size - 1, Math.ceil(rx + rw));
    const y1 = Math.min(size - 1, Math.ceil(ry + rh));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = Math.max(rx + rad - x, 0, x - (rx + rw - rad));
        const dy = Math.max(ry + rad - y, 0, y - (ry + rh - rad));
        if (dx * dx + dy * dy <= rad * rad) setPx(x, y, r, g, b, a);
      }
    }
  };

  // Fundo metálico escuro Ui24R com leve gradiente vertical
  for (let y = 0; y < size; y++) {
    const t = y / size;
    const r = Math.round(28 - t * 12);
    const g = Math.round(33 - t * 14);
    const b = Math.round(42 - t * 16);
    for (let x = 0; x < size; x++) setPx(x, y, r, g, b, 255);
  }

  // Moldura azul Soundcraft sutil
  const pad = Math.round(size * 0.06);
  fillRoundRect(pad, pad, size - pad * 2, size - pad * 2, size * 0.14, 20, 24, 31, 255);
  fillRoundRect(pad + 3, pad + 3, size - (pad + 3) * 2, Math.round(size * 0.14), size * 0.06, 25, 118, 210, 220);

  // 3 trilhas de fader + knobs coloridos (Azul, Verde, Amarelo/Master)
  const cols = [
    { cx: 0.27, knobY: 0.36, fill: [41, 182, 246] },
    { cx: 0.50, knobY: 0.56, fill: [102, 187, 106] },
    { cx: 0.73, knobY: 0.32, fill: [239, 83, 80] }
  ];
  const trackTop = size * 0.27;
  const trackBot = size * 0.84;
  const trackW = Math.max(6, Math.round(size * 0.055));
  const knobW = Math.round(size * 0.16);
  const knobH = Math.round(size * 0.11);

  for (const c of cols) {
    const x = Math.round(size * c.cx);
    const ky = Math.round(size * c.knobY);
    // Trilha escura
    fillRoundRect(x - trackW / 2, trackTop, trackW, trackBot - trackTop, trackW / 2, 10, 12, 16, 255);
    // Nível iluminado abaixo do knob
    fillRoundRect(x - trackW / 2 + 1, ky, trackW - 2, trackBot - ky, trackW / 2, c.fill[0], c.fill[1], c.fill[2], 230);
    // Knob metálico com linha central
    fillRoundRect(x - knobW / 2, ky - knobH / 2, knobW, knobH, size * 0.025, 228, 234, 242, 255);
    fillRoundRect(x - knobW / 2 + 2, ky - 2, knobW - 4, 4, 1, 22, 26, 34, 255);
  }

  // Codifica PNG (RGB/RGBA filtro 0 por linha)
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y++) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * size * 4, (y + 1) * size * 4);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

const outDir = path.resolve(__dirname, '..', 'public', 'studio');
fs.mkdirSync(outDir, { recursive: true });
for (const sz of [192, 512]) {
  const p = path.join(outDir, `icon-${sz}.png`);
  fs.writeFileSync(p, renderIconPng(sz));
  console.log(`Gerado ${p} (${fs.statSync(p).size} bytes)`);
}
