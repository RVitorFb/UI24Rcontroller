'use strict';

/**
 * Monta a pasta 100% independente `ui24r-offline-mixer/` (sem depender de nenhum servidor!).
 * Copia os assets estáticos da Ui24R (img1x, fonts, initparams, lang-ptbr), converte o estado
 * inicial da igreja em JS embutível (compatível com file://) e gera `ui24r-offline.html`.
 */
const fs = require('fs');
const path = require('path');

const OUT_ROOT = __dirname;
const STUDIO_ROOT = path.resolve(OUT_ROOT, '..', 'ui24r-studio');
const ORIG_MIXER = path.join(STUDIO_ROOT, 'data', 'mixer.original.html');
const SIM_STATE = path.join(STUDIO_ROOT, 'data', 'sim-initial-state.json');
const STUDIO_CONFIG = path.join(STUDIO_ROOT, 'data', 'studio-config.json');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function copyRecursive(src, dst) {
  if (!fs.existsSync(src)) return;
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    ensureDir(dst);
    for (const item of fs.readdirSync(src)) {
      copyRecursive(path.join(src, item), path.join(dst, item));
    }
  } else {
    ensureDir(path.dirname(dst));
    fs.copyFileSync(src, dst);
  }
}

function replaceOrThrow(src, target, replacement, label) {
  if (!src.includes(target)) {
    throw new Error(`Alvo não encontrado no patch [${label}]`);
  }
  return src.replace(target, replacement);
}

console.log('1. Copiando assets estáticos para ui24r-offline-mixer/ ...');
copyRecursive(path.join(STUDIO_ROOT, 'public', 'img1x'), path.join(OUT_ROOT, 'img1x'));
copyRecursive(path.join(STUDIO_ROOT, 'public', 'fonts'), path.join(OUT_ROOT, 'fonts'));
copyRecursive(path.join(STUDIO_ROOT, 'public', 'js', 'initparams.js'), path.join(OUT_ROOT, 'js', 'initparams.js'));
copyRecursive(path.join(STUDIO_ROOT, 'public', 'studio', 'lang-ptbr.js'), path.join(OUT_ROOT, 'app', 'lang-ptbr.js'));
copyRecursive(path.join(STUDIO_ROOT, 'public', 'studio', 'icon-192.png'), path.join(OUT_ROOT, 'app', 'icon-192.png'));

console.log('2. Empacotando estado inicial da mesa (app/initial-state.js) para funcionar em file:// ...');
ensureDir(path.join(OUT_ROOT, 'app'));
const simJson = JSON.parse(fs.readFileSync(SIM_STATE, 'utf8'));
const cleanInit = {
  setd: simJson.setd || {},
  sets: simJson.sets || {},
  lists: simJson.lists || {}
};
fs.writeFileSync(
  path.join(OUT_ROOT, 'app', 'initial-state.js'),
  'window.__UI24R_INITIAL_STATE__ = ' + JSON.stringify(cleanInit) + ';\n',
  'utf8'
);

console.log('2b. Empacotando presets do Studio/Reaper (app/studio-presets.js) ...');
let studioPresetsBundle = { nativeChannelPresets: {}, presets: [], mixPresets: { main: [], aux: [] } };
if (fs.existsSync(STUDIO_CONFIG)) {
  const cfg = JSON.parse(fs.readFileSync(STUDIO_CONFIG, 'utf8'));
  studioPresetsBundle = {
    nativeChannelPresets: cfg.nativeChannelPresets || {},
    presets: Array.isArray(cfg.presets) ? cfg.presets : [],
    mixPresets: cfg.mixPresets || { main: [], aux: [] }
  };
}
fs.writeFileSync(
  path.join(OUT_ROOT, 'app', 'studio-presets.js'),
  'window.__UI24R_STUDIO_PRESETS__ = ' + JSON.stringify(studioPresetsBundle) + ';\n',
  'utf8'
);

console.log('3. Gerando ui24r-offline.html (100% zero-servidor, sem XHR/WebSocket externo) ...');
let html = fs.readFileSync(ORIG_MIXER, 'utf8');

// 3a) Injeta CSS, dicionário PT-BR, estado inicial e título do app offline no <head>
html = replaceOrThrow(
  html,
  '<title>Soundcraft Ui</title>',
  '<title>Ui24R Offline Mixer — Multitrack Studio</title>',
  'title'
);

html = replaceOrThrow(
  html,
  '<meta name="apple-mobile-web-app-title" content="Ui">',
  `<meta name="apple-mobile-web-app-title" content="Ui24R Offline">
    <meta name="theme-color" content="#14161a">
    <link rel="icon" type="image/png" href="app/icon-192.png">
    <link rel="stylesheet" href="app/offline-app.css">
    <script type="text/javascript" src="app/lang-ptbr.js"></script>
    <script type="text/javascript" src="app/initial-state.js"></script>
    <script type="text/javascript" src="app/studio-presets.js"></script>`,
  'head-assets'
);

// 3b) Tradução PT-BR antes do initGUI()
html = replaceOrThrow(
  html,
  'lang=Object.clone(langBase.en);"en"!=settings.lang&&Object.extend(lang,langBase[settings.lang]);',
  'lang=Object.clone(langBase.en);"en"!=settings.lang&&Object.extend(lang,langBase[settings.lang]);window.__STUDIO_LANG_PTBR__&&Object.extend(lang,window.__STUDIO_LANG_PTBR__);',
  'lang-ptbr'
);

// 3c) Desativa checkConnection XHR (funciona 100% em file:// sem servidor!)
html = replaceOrThrow(
  html,
  'function checkConnection(){null==xmlhttp&&(xmlhttp=window.XMLHttpRequest?new XMLHttpRequest:new ActiveXObject("Microsoft.XMLHTTP"));xmlhttp.onreadystatechange=function(){4==xmlhttp.readyState&&(200==xmlhttp.status?(log(xmlhttp.responseText),"NOT_OFFLINE"==xmlhttp.responseText&&(log("OK!"),startLoading=1)):400==xmlhttp.status?(startLoading=0,log("! OFFLINE 400 !")):(startLoading=0,log("! OFFLINE !")))};xmlhttp.open("GET","offline_check.txt",!0);xmlhttp.send()}',
  'function checkConnection(){startLoading=1;}',
  'offline-check-bypass'
);

// 3d) Mantém img1x + DPR nítido e libera customScale
html = replaceOrThrow(
  html,
  'isRetina=1.5<=window.devicePixelRatio;settings.disableRetina&&(isRetina=!1);',
  'isRetina=!1;',
  'retina-safe'
);
html = replaceOrThrow(
  html,
  'settings.customScaleEnabled=!1;',
  '/* offline: customScaleEnabled permitido */',
  'custom-scale'
);

// 3e) Usa uma única base de tempo e limita o trabalho de animação no modo offline
html = replaceOrThrow(
  html,
  'function startGUI(){(isRetina||isLocal)&&fastImages();initGUI();updateCacheAll();lastUpdateTime=Date.now();requestAnimationFrame(updater)}',
  'function startGUI(){(isRetina||isLocal)&&fastImages();initGUI();updateCacheAll();lastUpdateTime=Util.getTime();requestAnimationFrame(updater)}',
  'animation-clock-origin'
);
html = replaceOrThrow(
  html,
  'function updater(){requestAnimationFrame(updater);networkPollTick&&!IS_STANDALONE&&networkPollTick();var a=Util.getTime(),b=(a-lastUpdateTime)/(1E3/fps);lastUpdateTime=a;for(a=tickLine.length;a--;)tickLine.shift().tick(b);b=settings.drawRate;isLocal&&2>b&&(b=2);if(!(uframe%b)){b=updateLine.length;for(a=0;a<b;a++)updateLine[a].update();updateLine.length=0;if(b)for(a=0;a<mWidgets.length;a++)mWidgets[a].update()}uframe++}',
  'function updater(){requestAnimationFrame(updater);var a=Util.getTime(),frameInterval=Number(window.__OFFLINE_FRAME_INTERVAL_MS__)||0;if(frameInterval&&a-lastUpdateTime<frameInterval)return;networkPollTick&&!IS_STANDALONE&&networkPollTick();var b=(a-lastUpdateTime)/(1E3/fps);lastUpdateTime=a;var pendingTicks=tickLine.splice(0,tickLine.length);for(a=0;a<pendingTicks.length;a++)pendingTicks[a].tick(b);b=settings.drawRate;isLocal&&2>b&&(b=2);if(!(uframe%b)){b=updateLine.length;for(a=0;a<b;a++)updateLine[a].update();updateLine.length=0;if(b)for(a=0;a<mWidgets.length;a++)mWidgets[a].update()}uframe++}',
  'offline-frame-scheduler'
);

// 3f) Substitui resize() para suportar zoom ajustável + barra inferior do Player Multitrack (48px)
const origResizeStart = 'function resize(){window.scrollTo(0,0);';
const origResizeEnd = 'ctx.imageSmoothingEnabled=smoothing;onResize()}}';
const rStartIdx = html.indexOf(origResizeStart);
const rEndIdx = html.indexOf(origResizeEnd, rStartIdx);
if (rStartIdx === -1 || rEndIdx === -1) throw new Error('resize() não encontrada');

const newResize = `function resize(){
  window.scrollTo(0,0);
  if(null==canvas||(null!=editBox&&"block"==editBox.style.display)||(null!=editContainer&&"block"==editContainer.style.display))return;
  if(window.__OFFLINE_IN_RESIZE__)return;
  window.__OFFLINE_IN_RESIZE__=!0;
  try{
    var bottomDock=Number(window.__OFFLINE_BOTTOM_DOCK_PX__||48);
    var vw=Math.max(320,window.innerWidth||1280);
    var vh=Math.max(240,(window.innerHeight||720)-bottomDock);
    var dpr=1;
    var userScale=Number(window.__OFFLINE_SCALE__||0);
    var targetScale=1;
    isSmall=!1;
    if(userScale>=0.4&&userScale<=1.6){
      targetScale=userScale;
    }else if(settings.customScaleEnabled&&1!=settings.customScale){
      targetScale=settings.customScale;
    }
    gScale=targetScale;
    gScaleEvt=1/gScale;
    screenWidth=Math.max(320,Math.floor(vw/gScale));
    screenHeight=Math.max(240,Math.floor(vh/gScale));
    smoothing=(Math.abs(gScale-1)>0.005);
    canvas.style.position="fixed";
    canvas.style.left="0px";
    canvas.style.top="0px";
    canvas.style.width=vw+"px";
    canvas.style.height=vh+"px";
    canvas.width=Math.max(1,Math.round(vw*dpr));
    canvas.height=Math.max(1,Math.round(vh*dpr));
    ctx.setTransform(gScale*dpr,0,0,gScale*dpr,0,0);
    ctx.imageSmoothingEnabled=smoothing;
    if(ctx.imageSmoothingQuality)ctx.imageSmoothingQuality="high";
    onResize();
  }finally{
    window.__OFFLINE_IN_RESIZE__=!1;
  }
}`;
html = html.slice(0, rStartIdx) + newResize + html.slice(rEndIdx + origResizeEnd.length);

// 3g) Substitui netInit() e netStart() pelo Shim Virtual In-Memory (100% sem servidor!)
html = replaceOrThrow(
  html,
  'function netInit(){var a=document.URL.replace("http://","ws://"),a=a.replace("/phone.html",""),a=a.replace("/mixer.html","");log(a);noConnectMessage=$("noConnectMessage");netStart(a)}',
  'function netInit(){noConnectMessage=$("noConnectMessage");netStart("offline://local");}',
  'netInit-offline'
);

html = replaceOrThrow(
  html,
  'function netStart(a){if(a){a=a.replace("http://","");a=a.replace("ws://","");a.contains(":")||(a+=":80");a="ws://"+a;log("==================");log("#NetStart: "+a);for(var b=Object.keys(io.sockets),c=0;c<b.length;c++)if(b[c].contains(a)){log("#already connected to "+a);return}wsock&&netDisconnect();wsock=io.connect(a,{"reconnection limit":3E3,"max reconnection attempts":Infinity,forceNew:!0});wsock.on("connect",function(){var a=wsock.socket.options.host+":"+wsock.socket.options.port;HOSTURL||(HOSTURL=\na);CURRENTURL=a;log("#connect: "+a);wsockFailures=0;sendTimeNetwork();sendMessage("SERIAL")});wsock.on("disconnect",function(){log("#disconnect: "+wsock.socket.options.host+":"+wsock.socket.options.port);CURRENTURL="";wsockFailures++});wsock.on("reconnect_failed",function(){log("#reconnect failed");wsockFailures++;wsock.disconnect();wsock.socket.reconnect()});wsock.on("error",function(a){log("#Socket.io error: "+a.message);wsockFailures++;wsock.disconnect();wsock.socket.reconnect()});wsock.on("message",\nreceiveMessage)}}',
  `function netStart(){
    wsock = window.__UI24R_OFFLINE_CONNECT__ ? window.__UI24R_OFFLINE_CONNECT__(receiveMessage) : {
      socket:{connected:!0,options:{host:"offline",port:"local"},reconnect:function(){}},
      send:function(){},on:function(){},disconnect:function(){},removeAllListeners:function(){}
    };
    HOSTURL="offline:local";
    CURRENTURL="offline:local";
    conMessageHide();
  }`,
  'netStart-offline'
);

// 3i) Hook após initGUI()
html = replaceOrThrow(
  html,
  'guiReady=!0;mode=E_MODE.MIX;isPortrait&&settings.moremeportrait?setMode(E_MODE.MOREME,2):setMode(E_MODE.MIX);syncHPAUX();selectFirstVisible();',
  'guiReady=!0;mode=E_MODE.MIX;setMode(E_MODE.MIX);syncHPAUX();selectFirstVisible();window.__OFFLINE_ON_GUI_READY__&&window.__OFFLINE_ON_GUI_READY__();',
  'gui-ready-hook'
);

// 3j) Injeta motor DSP Web Audio + App Multitrack antes de </body>
html = replaceOrThrow(
  html,
  '</body>',
  `<script type="text/javascript" src="app/dsp-engine.js"></script>
<script type="text/javascript" src="app/offline-app.js"></script>
</body>`,
  'inject-scripts'
);

fs.writeFileSync(path.join(OUT_ROOT, 'ui24r-offline.html'), html, 'utf8');
console.log('SUCESSO: ui24r-offline-mixer/ui24r-offline.html gerado (' + html.length + ' bytes)!');
