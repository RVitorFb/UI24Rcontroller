'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');
const SOURCE_DIR = path.resolve(ROOT, '..', '192.168.1.10');
const HAR_PATH = path.resolve(ROOT, '..', '192.168.1.10.har');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function copyRecursive(src, dest) {
  if (!fs.existsSync(src)) return;
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    ensureDir(dest);
    for (const item of fs.readdirSync(src)) {
      copyRecursive(path.join(src, item), path.join(dest, item));
    }
  } else {
    ensureDir(path.dirname(dest));
    fs.copyFileSync(src, dest);
  }
}

// Mini gerador de PNG RGBA puro (zero dependências) para ícones nr/NR1..6 faltantes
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
  const t = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crcBuf]);
}
function createButtonPng(w, h, bgRgba, borderRgba, digit) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  const px = (x, y, r, g, b, a) => {
    if (x < 0 || x >= w || y < 0 || y >= h) return;
    const o = y * (w * 4 + 1) + 1 + x * 4;
    raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = a;
  };
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const isBorder = x < 2 || y < 2 || x >= w - 2 || y >= h - 2;
      const c = isBorder ? borderRgba : bgRgba;
      const shade = isBorder ? 0 : Math.round((0.5 - y / h) * 28);
      px(x, y, Math.max(0, Math.min(255, c[0] + shade)), Math.max(0, Math.min(255, c[1] + shade)), Math.max(0, Math.min(255, c[2] + shade)), c[3]);
    }
  }
  // Fonte 5x7 simples para os dígitos 1..6
  const FONT = {
    '1': ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
    '2': ['.###.', '#...#', '....#', '..##.', '.#...', '#....', '#####'],
    '3': ['.###.', '#...#', '....#', '..##.', '....#', '#...#', '.###.'],
    '4': ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
    '5': ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
    '6': ['.###.', '#....', '####.', '#...#', '#...#', '#...#', '.###.']
  };
  const glyph = FONT[String(digit)];
  if (glyph) {
    const scale = 2;
    const ox = Math.floor((w - 5 * scale) / 2);
    const oy = Math.floor((h - 7 * scale) / 2);
    for (let gy = 0; gy < 7; gy++) {
      for (let gx = 0; gx < 5; gx++) {
        if (glyph[gy][gx] === '#') {
          for (let sy = 0; sy < scale; sy++) {
            for (let sx = 0; sx < scale; sx++) {
              px(ox + gx * scale + sx, oy + gy * scale + sy, 245, 248, 255, 255);
            }
          }
        }
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

console.log('1. Copiando arquivos base (fontes, ícones, sel) de 192.168.1.10 -> public/ ...');
ensureDir(PUBLIC_DIR);
ensureDir(DATA_DIR);
for (const sub of ['fonts', 'sel', 'js', 'img1x', 'favicon.png', 'offline_check.txt', 'phone.html', 'config.html',
  'AppIcon40x40.png', 'AppIcon40x40@2x.png', 'AppIcon50x50.png', 'AppIcon60x60.png', 'AppIcon60x60@2x.png',
  'AppIcon76x76.png', 'AppIcon76x76@2x.png']) {
  copyRecursive(path.join(SOURCE_DIR, sub), path.join(PUBLIC_DIR, sub));
}

console.log('2. Lendo arquivo HAR ...');
if (!fs.existsSync(HAR_PATH)) {
  console.error(`[ERRO] Arquivo HAR não encontrado em: ${HAR_PATH}`);
  process.exit(1);
}
const har = JSON.parse(fs.readFileSync(HAR_PATH, 'utf8'));
const entries = (har.log && har.log.entries) || [];
const resolvedPublicDir = path.resolve(PUBLIC_DIR);

let imgCount = 0;
let wsEntry = null;
let cleanMixerSaved = false;

function decodeHarText(content) {
  return content.encoding === 'base64'
    ? Buffer.from(content.text, 'base64').toString('utf8')
    : content.text;
}

for (const entry of entries) {
  const urlStr = entry.request && entry.request.url;
  if (!urlStr) continue;

  if (entry._webSocketMessages && entry._webSocketMessages.length > 0) {
    const isMixerWs = urlStr.includes('/socket.io/1/websocket/');
    const prevIsMixer = wsEntry && wsEntry.request && String(wsEntry.request.url || '').includes('/socket.io/1/websocket/');
    const curLen = entry._webSocketMessages.length;
    const prevLen = wsEntry ? wsEntry._webSocketMessages.length : -1;
    if ((isMixerWs && !prevIsMixer) || (isMixerWs === Boolean(prevIsMixer) && curLen > prevLen)) {
      wsEntry = entry;
    }
    continue;
  }

  let pathname;
  try { pathname = new URL(urlStr).pathname; } catch { continue; }
  const content = entry.response && entry.response.content;
  if (!content || !content.text) continue;

  // Extrai o mixer.html PURO e INTACTO do HAR (sem a corrupção do HTTrack!)
  if (pathname === '/mixer.html' && !cleanMixerSaved) {
    const outOrig = path.join(DATA_DIR, 'mixer.original.html');
    const htmlTxt = decodeHarText(content);
    fs.writeFileSync(outOrig, htmlTxt, 'utf8');
    cleanMixerSaved = true;
    console.log(`   -> mixer.html original intacto salvo em data/mixer.original.html (${htmlTxt.length} bytes)`);
    continue;
  }

  if (pathname === '/js/initparams.js') {
    const outJs = path.join(PUBLIC_DIR, 'js', 'initparams.js');
    ensureDir(path.dirname(outJs));
    fs.writeFileSync(outJs, decodeHarText(content), 'utf8');
    continue;
  }

  if (pathname.startsWith('/img1x/') || pathname.startsWith('/fonts/') || pathname.startsWith('/sel/')) {
    let relPath;
    try { relPath = decodeURIComponent(pathname.replace(/^\/+/, '')); } catch { continue; }
    const outPath = path.resolve(resolvedPublicDir, relPath);
    if (!outPath.startsWith(resolvedPublicDir + path.sep)) continue;
    ensureDir(path.dirname(outPath));
    if (content.encoding === 'base64') {
      fs.writeFileSync(outPath, Buffer.from(content.text, 'base64'));
    } else {
      fs.writeFileSync(outPath, content.text, 'utf8');
    }
    if (pathname.startsWith('/img1x/')) imgCount++;
  }
}

console.log(`   -> ${imgCount} imagens extraídas do HAR para public/img1x/`);

// 2b. Gera fallbacks para os 9 faders Big Desktop (BMSL_*) e 18 botões nr/NR1..6 ausentes no HAR
const img1xDir = path.join(PUBLIC_DIR, 'img1x');
const bmslMap = {
  'BMSL_SILVER.png': 'FADER-SILVER2.png',
  'BMSL_VERTICAL.png': 'FADER-SILVER2.png',
  'BMSL_GOLD.png': 'FADER_YELLOW.png',
  'BMSL_RED.png': 'FADER-RED2.png',
  'BMSL_GREEN.png': 'SLIDER_GREEN.png',
  'BMSL_BROWN.png': 'FADER-ORANGE.png',
  'BMSL_BLUE.png': 'FADER_BLUE.png',
  'BMSL_PURPLE.png': 'FADER_PINK.png',
  'BMSL_LEX.png': 'FADER-FX3.png'
};
for (const [dst, src] of Object.entries(bmslMap)) {
  const dstPath = path.join(img1xDir, dst);
  const srcPath = path.join(img1xDir, src);
  if (!fs.existsSync(dstPath) && fs.existsSync(srcPath)) {
    fs.copyFileSync(srcPath, dstPath);
  }
}

const nrDir = path.join(img1xDir, 'nr');
ensureDir(nrDir);
for (let n = 1; n <= 6; n++) {
  const variants = [
    [`NR${n}-OFF.png`, [42, 46, 54, 255], [76, 84, 98, 255]],
    [`NR${n}-RED-ON.png`, [198, 40, 40, 255], [255, 138, 128, 255]],
    [`NR${n}-BLUE-ON.png`, [2, 119, 189, 255], [129, 212, 250, 255]]
  ];
  for (const [fn, bg, br] of variants) {
    const out = path.join(nrDir, fn);
    if (!fs.existsSync(out)) {
      fs.writeFileSync(out, createButtonPng(38, 34, bg, br, n));
    }
  }
}
console.log('   -> Fallbacks de Big Desktop (BMSL_*) e botões numéricos (nr/NR1..6) gerados!');

console.log('3. Extraindo estado inicial da mesa e amostras VU2/RTA do WebSocket ...');
const stateSetd = {};
const stateSets = {};
const lists = {
  SERIAL: '50352033163',
  SHOWLIST: '',
  SNAPSHOTLIST: {},
  CUELIST: {},
  PLISTS: ''
};
const vuSamples = [];
const rtaSamples = [];

if (wsEntry) {
  for (const msg of wsEntry._webSocketMessages) {
    if (msg.type !== 'receive' || typeof msg.data !== 'string') continue;
    let payload = msg.data;
    if (payload.startsWith('3:::')) payload = payload.slice(4);
    else if (payload === '1::' || payload === '2::') continue;

    for (const rawLine of payload.split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith('SETD^')) {
        const parts = line.split('^');
        if (parts.length >= 3) stateSetd[parts[1]] = parts.slice(2).join('^');
      } else if (line.startsWith('SETS^')) {
        const parts = line.split('^');
        if (parts.length >= 3) stateSets[parts[1]] = parts.slice(2).join('^');
      } else if (line.startsWith('VU2^')) {
        if (vuSamples.length < 180) vuSamples.push(line);
      } else if (line.startsWith('RTA^')) {
        if (rtaSamples.length < 120) rtaSamples.push(line);
      } else if (line.startsWith('SERIAL^')) {
        lists.SERIAL = line.slice(7);
      } else if (line.startsWith('SHOWLIST^')) {
        lists.SHOWLIST = line;
      } else if (line.startsWith('SNAPSHOTLIST^')) {
        const show = line.split('^')[1] || 'Default';
        lists.SNAPSHOTLIST[show] = line;
      } else if (line.startsWith('CUELIST^')) {
        const show = line.split('^')[1] || 'Default';
        lists.CUELIST[show] = line;
      } else if (line.startsWith('PLISTS^')) {
        lists.PLISTS = line;
      }
    }
  }
}

const simData = {
  extractedAt: new Date().toISOString(),
  sourceHar: path.basename(HAR_PATH),
  stats: {
    setdKeys: Object.keys(stateSetd).length,
    setsKeys: Object.keys(stateSets).length,
    vuSamples: vuSamples.length,
    rtaSamples: rtaSamples.length
  },
  lists,
  setd: stateSetd,
  sets: stateSets,
  vuSamples,
  rtaSamples
};

fs.writeFileSync(path.join(DATA_DIR, 'sim-initial-state.json'), JSON.stringify(simData), 'utf8');
console.log(`   -> Estado salvo em data/sim-initial-state.json (${simData.stats.setdKeys} SETD, ${simData.stats.setsKeys} SETS)`);
console.log('Extração completa!');
