(function (global) {
  'use strict';

  // Gerador QR Code ISO/IEC 18004 puro (zero dependências, 100% offline, ECC-L, versões 1..10, até 271 bytes)
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
  }

  function gfMul(a, b) {
    return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGenerator(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = GF_EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(data, ecLen) {
    const gen = rsGenerator(ecLen);
    const buf = new Uint8Array(data.length + ecLen);
    buf.set(data);
    for (let i = 0; i < data.length; i++) {
      const coef = buf[i];
      if (coef !== 0) {
        for (let j = 1; j < gen.length; j++) {
          buf[i + j] ^= gfMul(gen[j], coef);
        }
      }
    }
    return buf.slice(data.length);
  }

  // Tabela ECC-L para versões 1..10: [dataCodewords, ecPerBlock, blocksG1, dataG1, blocksG2, dataG2, alignCoords]
  const VERSIONS = [
    null,
    [19, 7, 1, 19, 0, 0, []],
    [34, 10, 1, 34, 0, 0, [6, 18]],
    [55, 15, 1, 55, 0, 0, [6, 22]],
    [80, 20, 1, 80, 0, 0, [6, 26]],
    [108, 26, 1, 108, 0, 0, [6, 30]],
    [136, 18, 2, 68, 0, 0, [6, 34]],
    [156, 20, 2, 78, 0, 0, [6, 22, 38]],
    [194, 24, 2, 97, 0, 0, [6, 24, 42]],
    [232, 30, 2, 116, 0, 0, [6, 26, 46]],
    [274, 18, 2, 68, 2, 69, [6, 28, 50]]
  ];

  // Versão info bits (versões 7..10)
  const VERSION_INFO = { 7: 0x07c94, 8: 0x085bc, 9: 0x09a99, 10: 0x0a4d3 };

  // Format info bits para ECC-L (01) e máscaras 0..7
  const FORMAT_L = [0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976];

  function encodeData(text) {
    const bytes = new TextEncoder().encode(String(text || ''));
    let ver = 1;
    while (ver <= 10) {
      const cap = VERSIONS[ver][0];
      const headerBits = 4 + (ver <= 9 ? 8 : 16);
      if (headerBits + bytes.length * 8 <= cap * 8) break;
      ver++;
    }
    if (ver > 10) throw new Error('Texto muito longo para QR Code');

    const [totalData, ecPerBlock, b1, d1, b2, d2, align] = VERSIONS[ver];
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    };

    // Byte mode (0100)
    pushBits(0b0100, 4);
    pushBits(bytes.length, ver <= 9 ? 8 : 16);
    for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);
    // Terminator (até 4 zeros)
    const maxBits = totalData * 8;
    for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    const dataCw = [];
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let k = 0; k < 8; k++) b = (b << 1) | bits[i + k];
      dataCw.push(b);
    }
    const pads = [0xec, 0x11];
    let pi = 0;
    while (dataCw.length < totalData) {
      dataCw.push(pads[pi++ & 1]);
    }

    // Divide em blocos e calcula ECC
    const blocks = [];
    const ecs = [];
    let offset = 0;
    for (let i = 0; i < b1; i++) {
      const blk = new Uint8Array(dataCw.slice(offset, offset + d1));
      offset += d1;
      blocks.push(blk);
      ecs.push(rsRemainder(blk, ecPerBlock));
    }
    for (let i = 0; i < b2; i++) {
      const blk = new Uint8Array(dataCw.slice(offset, offset + d2));
      offset += d2;
      blocks.push(blk);
      ecs.push(rsRemainder(blk, ecPerBlock));
    }

    // Interleave data + ECC
    const finalCw = [];
    const maxD = Math.max(d1, d2);
    for (let i = 0; i < maxD; i++) {
      for (let b = 0; b < blocks.length; b++) {
        if (i < blocks[b].length) finalCw.push(blocks[b][i]);
      }
    }
    for (let i = 0; i < ecPerBlock; i++) {
      for (let b = 0; b < ecs.length; b++) finalCw.push(ecs[b][i]);
    }

    return { ver, size: ver * 4 + 17, align, codewords: finalCw };
  }

  function buildMatrix(text) {
    const { ver, size, align, codewords } = encodeData(text);
    const mat = new Array(size);
    const isFunc = new Array(size);
    for (let i = 0; i < size; i++) {
      mat[i] = new Uint8Array(size);
      isFunc[i] = new Uint8Array(size);
    }

    const setFunc = (r, c, v) => {
      if (r < 0 || c < 0 || r >= size || c >= size) return;
      mat[r][c] = v ? 1 : 0;
      isFunc[r][c] = 1;
    };

    // Finder patterns + separadores
    const drawFinder = (r0, c0) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = r0 + dr;
          const c = c0 + dc;
          if (r < 0 || c < 0 || r >= size || c >= size) continue;
          const on =
            dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 &&
            (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
          setFunc(r, c, on);
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
      setFunc(6, i, (i & 1) === 0);
      setFunc(i, 6, (i & 1) === 0);
    }

    // Alignment patterns
    for (let i = 0; i < align.length; i++) {
      for (let j = 0; j < align.length; j++) {
        const r = align[i];
        const c = align[j];
        if ((r <= 8 && c <= 8) || (r <= 8 && c >= size - 9) || (r >= size - 9 && c <= 8)) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const on = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
            setFunc(r + dr, c + dc, on);
          }
        }
      }
    }

    // Dark module + reservar áreas de format info
    setFunc(size - 8, 8, 1);
    for (let i = 0; i < 9; i++) {
      if (!isFunc[8][i]) setFunc(8, i, 0);
      if (!isFunc[i][8]) setFunc(i, 8, 0);
    }
    for (let i = 0; i < 8; i++) {
      if (!isFunc[8][size - 1 - i]) setFunc(8, size - 1 - i, 0);
      if (!isFunc[size - 1 - i][8]) setFunc(size - 1 - i, 8, 0);
    }

    // Version info (>= 7)
    if (ver >= 7 && VERSION_INFO[ver]) {
      const vbits = VERSION_INFO[ver];
      for (let i = 0; i < 18; i++) {
        const bit = (vbits >>> i) & 1;
        const a = Math.floor(i / 3);
        const b = size - 11 + (i % 3);
        setFunc(a, b, bit);
        setFunc(b, a, bit);
      }
    }

    // Coloca os bits de dados + ECC em zigue-zague
    let bitIdx = 0;
    const totalBits = codewords.length * 8;
    let upward = true;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let step = 0; step < size; step++) {
        const r = upward ? size - 1 - step : step;
        for (let k = 0; k < 2; k++) {
          const c = right - k;
          if (!isFunc[r][c]) {
            let bit = 0;
            if (bitIdx < totalBits) {
              bit = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
              bitIdx++;
            }
            mat[r][c] = bit;
          }
        }
      }
      upward = !upward;
    }

    // Escolhe a melhor máscara (0..7) pela menor penalidade de runs
    const maskFn = [
      (r, c) => (r + c) % 2 === 0,
      (r, c) => r % 2 === 0,
      (r, c) => c % 3 === 0,
      (r, c) => (r + c) % 3 === 0,
      (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
      (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
      (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
      (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
    ];

    let bestMask = 0;
    let bestScore = Infinity;
    let bestMat = null;

    for (let m = 0; m < 8; m++) {
      const cand = new Array(size);
      for (let r = 0; r < size; r++) cand[r] = new Uint8Array(mat[r]);
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (!isFunc[r][c] && maskFn[m](r, c)) cand[r][c] ^= 1;
        }
      }
      // Aplica format bits
      const fbits = FORMAT_L[m];
      for (let i = 0; i < 6; i++) cand[8][i] = (fbits >>> (14 - i)) & 1;
      cand[8][7] = (fbits >>> 8) & 1;
      cand[8][8] = (fbits >>> 7) & 1;
      cand[7][8] = (fbits >>> 6) & 1;
      for (let i = 0; i < 6; i++) cand[5 - i][8] = (fbits >>> (5 - i)) & 1;
      for (let i = 0; i < 8; i++) cand[8][size - 1 - i] = (fbits >>> i) & 1;
      for (let i = 0; i < 7; i++) cand[size - 1 - i][8] = (fbits >>> (14 - i)) & 1;

      // Penalidade simples (equilíbrio preto/branco + runs longos)
      let score = 0;
      let dark = 0;
      for (let r = 0; r < size; r++) {
        let run = 1;
        for (let c = 0; c < size; c++) {
          dark += cand[r][c];
          if (c > 0 && cand[r][c] === cand[r][c - 1]) {
            run++;
            if (run === 5) score += 3;
            else if (run > 5) score += 1;
          } else run = 1;
        }
      }
      for (let c = 0; c < size; c++) {
        let run = 1;
        for (let r = 1; r < size; r++) {
          if (cand[r][c] === cand[r - 1][c]) {
            run++;
            if (run === 5) score += 3;
            else if (run > 5) score += 1;
          } else run = 1;
        }
      }
      const ratio = Math.abs((dark * 100) / (size * size) - 50);
      score += Math.floor(ratio / 5) * 10;
      if (score < bestScore) {
        bestScore = score;
        bestMask = m;
        bestMat = cand;
      }
    }

    return { size, matrix: bestMat, mask: bestMask };
  }

  function renderToCanvas(canvas, text, pxSize = 260) {
    const { size, matrix } = buildMatrix(text);
    const quiet = 4;
    const total = size + quiet * 2;
    const cell = Math.max(2, Math.floor(pxSize / total));
    const realPx = cell * total;
    canvas.width = realPx;
    canvas.height = realPx;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, realPx, realPx);
    ctx.fillStyle = '#111318';
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (matrix[r][c]) {
          ctx.fillRect((c + quiet) * cell, (r + quiet) * cell, cell, cell);
        }
      }
    }
  }

  global.__STUDIO_QR__ = { buildMatrix, renderToCanvas };
})(window);
