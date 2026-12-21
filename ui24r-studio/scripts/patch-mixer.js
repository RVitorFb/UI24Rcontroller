'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const ORIG_MIXER = path.join(ROOT, 'data', 'mixer.original.html');
const OUT_MIXER = path.join(ROOT, 'public', 'mixer.html');

let html = fs.readFileSync(ORIG_MIXER, 'utf8');

function replaceOrThrow(src, target, replacement, label) {
  if (!src.includes(target)) {
    throw new Error(`Alvo não encontrado para patch [${label}]`);
  }
  return src.replace(target, replacement);
}

// 1) Injeta manifest PWA, theme-color, CSS e dicionário PT-BR do Studio no <head>
html = replaceOrThrow(
  html,
  '<meta name="apple-mobile-web-app-title" content="Ui">',
  `<meta name="apple-mobile-web-app-title" content="Ui24R Studio">
    <meta name="theme-color" content="#14161a">
    <link rel="icon" type="image/png" href="studio/icon-192.png">
    <link rel="apple-touch-icon" href="studio/icon-192.png">
    <link rel="manifest" href="manifest.json">
    <link rel="stylesheet" href="studio/studio.css">
    <script type="text/javascript" src="studio/lang-ptbr.js"></script>
    <script type="text/javascript" src="studio/qrcode.js"></script>`,
  'head-pwa-css'
);

// 1b) Aplica tradução PT-BR coerente logo após lang ser criado e ANTES do initGUI()!
html = replaceOrThrow(
  html,
  'lang=Object.clone(langBase.en);"en"!=settings.lang&&Object.extend(lang,langBase[settings.lang]);',
  'lang=Object.clone(langBase.en);"en"!=settings.lang&&Object.extend(lang,langBase[settings.lang]);window.__STUDIO_LANG_PTBR__&&Object.extend(lang,window.__STUDIO_LANG_PTBR__);',
  'lang-ptbr-before-initgui'
);

// 2) Mantém isRetina=false para usar sempre as 247 imagens de img1x/ sem corte,
//    enquanto o backing store do canvas usa DPR real no resize() para nitidez total!
html = replaceOrThrow(
  html,
  'isRetina=1.5<=window.devicePixelRatio;settings.disableRetina&&(isRetina=!1);',
  'isRetina=!1;window.__STUDIO_DPR_READY__=!0;',
  'retina-safe'
);

// 3) Remove o bloqueio de fábrica settings.customScaleEnabled=!1
html = replaceOrThrow(
  html,
  'settings.customScaleEnabled=!1;',
  '/* studio: customScaleEnabled permitido */',
  'enable-custom-scale'
);

// 4) Corrige e turbina a função resize() para suportar Escala Editável real (inclusive no Big Desktop!)
//    com DPR nítido e coordenadas de toque/mouse 100% precisas.
const origResizeStart = 'function resize(){window.scrollTo(0,0);';
const origResizeEnd = 'ctx.imageSmoothingEnabled=smoothing;onResize()}}';
const rStartIdx = html.indexOf(origResizeStart);
const rEndIdx = html.indexOf(origResizeEnd, rStartIdx);
if (rStartIdx === -1 || rEndIdx === -1) {
  throw new Error('Função resize() não encontrada no mixer.html');
}
const origResizeFull = html.slice(rStartIdx, rEndIdx + origResizeEnd.length);

const newResize = `function resize(){
  window.scrollTo(0,0);
  if(null==canvas||(null!=editBox&&"block"==editBox.style.display)||(null!=editContainer&&"block"==editContainer.style.display))return;
  if(window.__STUDIO_IN_RESIZE__)return;
  window.__STUDIO_IN_RESIZE__=!0;
  try{
    var rightReserve=Number(window.__STUDIO_RIGHT_RESERVE_PX__||0);
    var vw=Math.max(240,(window.innerWidth||1024)-rightReserve),vh=window.innerHeight||720;
    var maxDpr=(vw<=960||vh<=520)?1.5:2;
    var dpr=settings.disableRetina?1:Math.min(window.devicePixelRatio||1,maxDpr);
    var userScale=Number(window.__STUDIO_SCALE__||0);
    var targetScale=1;
    isSmall=!1;
    if(userScale>=0.35&&userScale<=2.0){
      targetScale=userScale;
    }else{
      var a=Math.max(vw,vh),b=Math.min(vw,vh);
      if(!settings.disableScaling&&!isLocal&&(1E3>a||710>b)){
        isSmall=!0;
        targetScale=Math.min(a/1024,b/720);
      }else if(settings.customScaleEnabled&&1!=settings.customScale){
        targetScale=settings.customScale;
      }
    }
    var snapped=!1;
    var isStripMode=typeof mode!="undefined"&&typeof E_MODE!="undefined"&&(mode==E_MODE.MIX||mode==E_MODE.AUX||mode==E_MODE.GAIN||mode==E_MODE.FXSENDS||mode==E_MODE.BIG);
    if(guiReady&&isStripMode&&measures&&measures.mixerStripWidth){
      var stw=measures.mixerStripWidth;
      var fw=0;
      if(typeof masterWidget!="undefined"&&masterWidget&&masterWidget.enabled)fw+=masterWidget.w;
      if(typeof auxoutWidget!="undefined"&&auxoutWidget&&auxoutWidget.enabled)fw+=auxoutWidget.w;
      if(typeof fxoutWidget!="undefined"&&fxoutWidget&&fxoutWidget.enabled)fw+=fxoutWidget.w;
      if(typeof slideOutWidget!="undefined"&&slideOutWidget&&slideOutWidget.enabled)fw+=slideOutWidget.w;
      if(typeof editStripWidget!="undefined"&&editStripWidget&&editStripWidget.enabled)fw+=editStripWidget.w;
      var minN=3,maxN=32;
      var minH=(mode==E_MODE.BIG)?660:420;
      while(minN<32){
        var scMin=vw/(minN*stw+fw);
        if(scMin<=1.45&&(vh/scMin)>=minH)break;
        minN++;
      }
      while(maxN>minN){
        var scMax=vw/(maxN*stw+fw);
        if(scMax>=0.42)break;
        maxN--;
      }
      var reqN=Number(window.__STUDIO_FIT_CHANNELS__||0);
      var N=reqN>0?Math.round(reqN):Math.round((vw/targetScale-fw)/stw);
      if(N<minN)N=minN;
      if(N>maxN)N=maxN;
      window.__STUDIO_LAST_FIT_N__=N;
      window.__STUDIO_LAST_MIN_N__=minN;
      window.__STUDIO_LAST_MAX_N__=maxN;
      screenWidth=N*stw+fw;
      gScale=vw/screenWidth;
      gScaleEvt=1/gScale;
      screenHeight=Math.max(240,Math.round(vh/gScale));
      smoothing=(Math.abs(gScale-1)>0.005);
      snapped=!0;
    }
    if(!snapped){
      gScale=targetScale;
      gScaleEvt=1/gScale;
      screenWidth=Math.max(320,Math.floor(vw/gScale));
      screenHeight=Math.max(240,Math.floor(vh/gScale));
      smoothing=(Math.abs(gScale-1)>0.005);
    }
    canvas.style.width=vw+"px";
    canvas.style.height=vh+"px";
    canvas.width=Math.max(1,Math.round(vw*dpr));
    canvas.height=Math.max(1,Math.round(vh*dpr));
    ctx.setTransform(gScale*dpr,0,0,gScale*dpr,0,0);
    ctx.imageSmoothingEnabled=smoothing;
    if(ctx.imageSmoothingQuality)ctx.imageSmoothingQuality="high";
    onResize();
  }finally{
    window.__STUDIO_IN_RESIZE__=!1;
  }
}`;

html = html.slice(0, rStartIdx) + newResize + html.slice(rEndIdx + origResizeEnd.length);

// 5) Corrige netInit() e netStart() para funcionar perfeitamente com http/https, ws/wss e query string (?profile=...)
html = replaceOrThrow(
  html,
  'function netInit(){var a=document.URL.replace("http://","ws://"),a=a.replace("/phone.html",""),a=a.replace("/mixer.html","");log(a);noConnectMessage=$("noConnectMessage");netStart(a)}',
  `function netInit(){
    var proto=location.protocol==="https:"?"https://":"http://";
    var port=location.port||(location.protocol==="https:"?"443":"80");
    var a=proto+location.hostname+":"+port;
    log(a);
    noConnectMessage=$("noConnectMessage");
    netStart(a);
  }`,
  'netInit-clean'
);

html = replaceOrThrow(
  html,
  'function netStart(a){if(a){a=a.replace("http://","");a=a.replace("ws://","");a.contains(":")||(a+=":80");a="ws://"+a;log("==================");log("#NetStart: "+a);for(var b=Object.keys(io.sockets),c=0;c<b.length;c++)if(b[c].contains(a)){log("#already connected to "+a);return}wsock&&netDisconnect();wsock=io.connect(a,{"reconnection limit":3E3,"max reconnection attempts":Infinity,forceNew:!0});',
  `function netStart(a){if(a){var isSec=a.indexOf("https://")===0||a.indexOf("wss://")===0||location.protocol==="https:";a=a.replace(/^https?:\\/\\//i,"").replace(/^wss?:\\/\\//i,"").replace(/\\/+$/,"");a.indexOf(":")===-1&&(a+=isSec?":443":":80");a=(isSec?"https://":"http://")+a;log("==================");log("#NetStart: "+a);for(var b=Object.keys(io.sockets),c=0;c<b.length;c++)if(b[c].contains(a)){log("#already connected to "+a);return}wsock&&netDisconnect();wsock=io.connect(a,{secure:isSec,"reconnection limit":3E3,"max reconnection attempts":Infinity,forceNew:!0});`,
  'netStart-https-wss'
);

// 5b) Dispara hooks do Ui24R Studio sincronamente dentro do initGUI() ANTES do primeiro drawAll() (ZERO piscada da UI original!)
html = replaceOrThrow(
  html,
  'guiReady=!0;mode=E_MODE.MIX;isPortrait&&settings.moremeportrait?setMode(E_MODE.MOREME,2):setMode(E_MODE.MIX);syncHPAUX();selectFirstVisible();',
  'guiReady=!0;window.__STUDIO_ON_GUI_READY__&&window.__STUDIO_ON_GUI_READY__();mode=E_MODE.MIX;isPortrait&&settings.moremeportrait?setMode(E_MODE.MOREME,2):setMode(E_MODE.MIX);syncHPAUX();selectFirstVisible();window.__STUDIO_ON_GUI_READY__&&window.__STUDIO_ON_GUI_READY__();',
  'studio-zero-flicker-boot'
);

// 6) Injeta script do Ui24R Studio antes de </body>
html = replaceOrThrow(
  html,
  '</body>',
  '<script type="text/javascript" src="studio/studio.js"></script>\n</body>',
  'studio-script'
);

fs.writeFileSync(OUT_MIXER, html, 'utf8');
console.log('Patch aplicado com sucesso em public/mixer.html (' + html.length + ' bytes)');
