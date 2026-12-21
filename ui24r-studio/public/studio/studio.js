(function () {
  'use strict';

  const LS = {
    scale: 'UI24R_STUDIO_SCALE',
    profileId: 'UI24R_STUDIO_PROFILE_ID',
    profilePin: 'UI24R_STUDIO_PROFILE_PIN',
    rtaAuto: 'UI24R_STUDIO_RTA_AUTO',
    vuThrottleMs: 'UI24R_STUDIO_VU_MS',
    bigPanPopup: 'UI24R_STUDIO_BIG_PAN',
    vividColors: 'UI24R_STUDIO_VIVID_COLORS',
    portraitDeck: 'UI24R_STUDIO_PORTRAIT_DECK'
  };

  function getLs(key, fallback) {
    try { const v = localStorage.getItem(key); return v === null ? fallback : v; } catch { return fallback; }
  }
  function setLs(key, val) {
    try { localStorage.setItem(key, String(val)); } catch {}
  }

  // Garante que a largura de fader bugada original fique sempre desativada
  try {
    localStorage.removeItem('UI24R_STUDIO_STRIP_WIDTH');
    localStorage.setItem('customStripWidthEnabled', 'false');
    localStorage.setItem('customStripWidth', '112');
  } catch {}

  const savedScale = parseFloat(getLs(LS.scale, '0'));
  if (!Number.isNaN(savedScale) && savedScale >= 0.35 && savedScale <= 2.0) {
    window.__STUDIO_SCALE__ = savedScale;
  }

  const urlParams = new URLSearchParams(window.location.search);
  const urlProfile = urlParams.get('profile');
  let activeProfileId = urlProfile || getLs(LS.profileId, 'admin');
  let activeProfilePin = urlProfile ? '' : getLs(LS.profilePin, '');

  const S = {
    rtaAuto: getLs(LS.rtaAuto, '1') === '1',
    vuThrottleMs: parseInt(getLs(LS.vuThrottleMs, '45'), 10) || 45,
    bigPanPopup: getLs(LS.bigPanPopup, '1') === '1',
    vividColors: getLs(LS.vividColors, '1') === '1',
    portraitDeck: getLs(LS.portraitDeck, '0') === '1',
    portraitDismissed: false,
    portraitSig: '',
    actions: {},
    deferredPwaPrompt: null,
    status: { mode: 'simulator', connected: false, mixerHost: '192.168.1.10', mixerPort: 80, statusMessage: '' },
    network: { ips: [], port: location.port || 8080 },
    catalog: { channels: [], auxes: [] },
    profile: null,
    profiles: [],
    nativeMutes: [0, 1, 2, 3, 4, 5].map((i) => ({ index: i, targets: { master: true, auxes: [] }, active: false, isCustomRouted: false })),
    ducking: { config: null, telemetry: null },
    undo: { canUndo: false, canRedo: false, undoCount: 0, redoCount: 0, recent: [] },
    backups: [],
    safety: { confirmMuteAll: true, confirmPhantom: true, confirmLoadSnapshot: true, protectMasterFader: true, lockedAuxes: [] },
    ambientFade: { channels: ['p.0', 'p.1'], dimDb: -15, fadeMs: 2200 },
    ambientRuntime: { mode: 'normal', savedLevels: {}, timer: null, busy: false },
    vipMic: { channel: 'i.8', includeMaster: true, auxes: [8, 9], stepDb: 2 },
    talkbackPtt: { channel: 'i.4', auxes: [0, 1, 2, 3, 4, 5, 6] },
    talkbackActive: false,
    liveHudCfg: { enabled: true, buttonName: 'MIX LIVE', liveMixAux: 8, auxLeft: 8, auxRight: 9, label: 'LIVE', silenceThresholdDb: -55, silenceSeconds: 8 },
    liveHudData: { left: 0, right: 0, leftDb: -80, rightDb: -80, clip: false, silent: false, silenceSecs: 0 },
    connection: { mode: 'simulator', mixerHost: '192.168.1.10', mixerPort: 80, autoBackupOnLiveConnect: true },
    remote: { status: 'stopped', provider: 'tailscale', installed: false, loggedIn: false, dnsName: null, tailscaleIp: null, url: null, vpnUrl: null, enableFunnelUrl: null, error: null, hasPassword: false, requirePasswordRemote: true },
    remoteClients: { count: 0, clients: [] },
    pingMs: null,
    pingTimer: null,
    selectedDuckAux: 8,
    editingProfileId: null,
    profileForm: {
      name: '', pin: '', color: '#66bb6a',
      all: false, master: false, mixLevels: false, mixProc: false, gain: false,
      player: false, snapshots: false, smartMutes: false, ducking: false,
      presets: false, copyTools: false, backups: false,
      allowedAuxes: [0], allowedAuxProc: [], visibleChannels: []
    },
    lastRtaSent: null,
    studioWs: null,
    safetyBypassOnce: false,
    embeddedKey: null,
    studioPageIdx: -1,
    networkPageIdx: -1,
    studioSubTab: 'visual',
    duckingPageIdx: -1,
    profilesPageIdx: -1,
    tapBeatTimer: null,
    duckSaveTimer: null,
    musicianActiveAux: -1,
    musicianBarSignature: '',
    musicianViewSignature: '',
    viewsPanelSignature: ''
  };

  // ==================== HELPERS & LIMPEZA DE PONTEIRO DO CANVAS ====================
  // Evita que abrir um modal HTML deixe botões do canvas "presos" clicados ou disparando onHold!
  function releaseCanvasPointer() {
    try {
      const clearWidget = (w) => {
        if (!w) return;
        if (w.holdTimer) clearTimeout(w.holdTimer);
        if (w.timer) clearTimeout(w.timer);
        if (w.__stHoldTimer) { clearTimeout(w.__stHoldTimer); w.__stHoldTimer = null; }
        if (w.widgetName === 'Button' || w.widgetName === 'BUTTON') {
          w.pressed = false;
          w.state = 0;
        }
      };
      if (Array.isArray(window.mouseTargets)) {
        for (let i = 0; i < window.mouseTargets.length; i++) clearWidget(window.mouseTargets[i]);
        window.mouseTargets.length = 0;
      }
      if (window.tHash && typeof window.tHash === 'object') {
        for (const k of Object.keys(window.tHash)) {
          const arr = window.tHash[k];
          if (Array.isArray(arr)) arr.forEach(clearWidget);
          delete window.tHash[k];
        }
      }
      if (typeof window.scrollLock === 'number') window.scrollLock = 0;
      if (window.slideOutWidget && window.slideOutWidget.tap) {
        clearTimeout(window.slideOutWidget.tap.timer);
        clearTimeout(window.slideOutWidget.tap.holdTimer);
        window.slideOutWidget.tap.pressed = false;
        window.slideOutWidget.tap.state = 0;
        if (typeof window.regUpdate === 'function') window.regUpdate(window.slideOutWidget);
      }
      if (window.bmSlideOut && window.bmSlideOut.tap) {
        clearTimeout(window.bmSlideOut.tap.timer);
        clearTimeout(window.bmSlideOut.tap.holdTimer);
        window.bmSlideOut.tap.pressed = false;
        window.bmSlideOut.tap.state = 0;
        if (typeof window.regUpdate === 'function') window.regUpdate(window.bmSlideOut);
      }
    } catch {}
  }

  function apiFetch(url, opts = {}) {
    const headers = Object.assign(
      { 'Content-Type': 'application/json', 'x-studio-profile': activeProfileId },
      activeProfilePin ? { 'x-studio-pin': activeProfilePin } : {},
      opts.headers || {}
    );
    return fetch(url, Object.assign({}, opts, { headers })).then(async (res) => {
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data.error || `Erro HTTP ${res.status}`;
        showToast(msg, 'error');
        throw new Error(msg);
      }
      return data;
    });
  }

  function showToast(msg, kind = 'info', duration = 2300) {
    const box = document.getElementById('studio-toasts');
    if (!box) return;
    const el = document.createElement('div');
    el.className = `st-toast ${kind}`;
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s';
      setTimeout(() => el.remove(), 260);
    }, duration);
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function safeColor(colorStr, fallback = '#32b6e2') {
    const c = String(colorStr || '').trim();
    return /^#[0-9a-fA-F]{3,8}$/.test(c) ? c : fallback;
  }

  function safeHttpsUrl(urlStr) {
    const u = String(urlStr || '').trim();
    return /^https:\/\//i.test(u) ? u : '';
  }

  function copyTextToClipboard(text, successMsg = 'Link copiado!') {
    const fallbackExec = () => {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.top = '-9999px';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        ta.setSelectionRange(0, text.length);
        const ok = document.execCommand('copy');
        ta.remove();
        if (ok) {
          showToast(successMsg, 'success', 2600);
          return;
        }
      } catch {}
      showToast(text, 'info', 4800);
    };
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(text).then(() => showToast(successMsg, 'success', 2600)).catch(fallbackExec);
    } else {
      fallbackExec();
    }
  }

  function getRealUserChannelColor(strip) {
    if (!strip || typeof strip.getNameValue !== 'function') return null;
    const idx = parseInt(strip.getNameValue('color'), 10) || 0;
    if (idx <= 0 || !window.color || !Array.isArray(window.color.ARR)) return null;
    return window.color.ARR[idx] || null;
  }

  function forceFullMixerRedraw() {
    const markStrips = (list) => {
      if (!Array.isArray(list)) return;
      for (let i = 0; i < list.length; i++) {
        if (list[i]) list[i].NEED_UPDATE = true;
      }
    };
    markStrips(window.allStrips);
    if (window.mixerWidget) markStrips(window.mixerWidget.strips);
    if (window.gainMixer) markStrips(window.gainMixer.strips);
    markStrips(window.auxSendStrips);
    markStrips(window.fxSendStrips);
    if (typeof window.regUpdate === 'function') {
      if (window.mixerWidget) window.regUpdate(window.mixerWidget);
      if (window.gainMixer) window.regUpdate(window.gainMixer);
      if (window.auxWidget) window.regUpdate(window.auxWidget);
      if (window.bottomWidget) window.regUpdate(window.bottomWidget);
      if (window.slideOutWidget) window.regUpdate(window.slideOutWidget);
      if (window.bmSlideOut) window.regUpdate(window.bmSlideOut);
    }
    if (typeof window.drawAll === 'function') window.drawAll();
  }

  let modalResolver = null;
  let modalCancelVal = false;
  function cancelActiveModal() {
    const backdrop = document.getElementById('studio-modal-backdrop');
    if (backdrop) backdrop.classList.remove('open');
    const r = modalResolver;
    const val = modalCancelVal;
    modalResolver = null;
    if (r) r(val);
    releaseCanvasPointer();
  }
  function openModal({ title, text, confirmLabel = 'Confirmar', danger = false, askPin = false }) {
    if (modalResolver) cancelActiveModal();
    releaseCanvasPointer();
    return new Promise((resolve) => {
      modalResolver = resolve;
      modalCancelVal = askPin ? null : false;
      const backdrop = document.getElementById('studio-modal-backdrop');
      const modal = document.getElementById('studio-modal');
      modal.innerHTML = `
        <h3>${escapeHtml(title)}</h3>
        <p>${escapeHtml(text)}</p>
        ${askPin ? '<input type="password" id="st-modal-pin" class="ui-input" style="width:100%" placeholder="Digite o PIN" autocomplete="off">' : ''}
        <div class="st-modal-actions">
          <button type="button" class="ui-btn sm" id="st-modal-cancel">Cancelar</button>
          <button type="button" class="ui-btn sm ${danger ? 'on-red' : 'on-green'}" id="st-modal-ok">${escapeHtml(confirmLabel)}</button>
        </div>
      `;
      backdrop.classList.add('open');
      const pinEl = document.getElementById('st-modal-pin');
      if (pinEl) setTimeout(() => pinEl.focus(), 40);

      const finish = (ok) => {
        backdrop.classList.remove('open');
        const val = askPin ? (ok ? (pinEl ? pinEl.value : '') : null) : ok;
        const r = modalResolver;
        modalResolver = null;
        if (r) r(val);
      };
      document.getElementById('st-modal-cancel').onclick = () => finish(false);
      document.getElementById('st-modal-ok').onclick = () => finish(true);
      if (pinEl) {
        pinEl.onkeydown = (e) => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); };
      }
    });
  }

  // ==================== PWA, FULLSCREEN, ESCALA E BIG DESKTOP ====================
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    S.deferredPwaPrompt = e;
  });

  async function triggerPwaInstall() {
    if (!S.deferredPwaPrompt) {
      showToast('Use o menu do navegador → "Instalar App" ou "Adicionar à Tela de Início"', 'info', 3800);
      return;
    }
    S.deferredPwaPrompt.prompt();
    const res = await S.deferredPwaPrompt.userChoice;
    S.deferredPwaPrompt = null;
    if (res && res.outcome === 'accepted') showToast('Ui24R Studio instalado!', 'success');
  }

  function toggleFullscreen() {
    const doc = document;
    const el = document.documentElement;
    if (!doc.fullscreenElement && !doc.webkitFullscreenElement) {
      const fn = el.requestFullscreen || el.webkitRequestFullscreen || el.msRequestFullscreen;
      if (fn) {
        Promise.resolve(fn.call(el)).then(() => {
          setTimeout(() => { typeof window.resize === 'function' && window.resize(); positionTopNavSlot(); syncViewsOrderPanel(false); }, 120);
        }).catch(() => showToast('Tela cheia bloqueada pelo navegador', 'warn'));
      } else {
        showToast('No iPhone/iPad: Compartilhar → Adicionar à Tela de Início', 'info', 4000);
      }
    } else {
      const fn = doc.exitFullscreen || doc.webkitExitFullscreen;
      if (fn) {
        try { Promise.resolve(fn.call(doc)).catch(() => {}); } catch {}
      }
    }
  }
  const onFsChange = () => {
    setTimeout(() => { typeof window.resize === 'function' && window.resize(); positionTopNavSlot(); syncViewsOrderPanel(false); }, 100);
  };
  document.addEventListener('fullscreenchange', onFsChange);
  document.addEventListener('webkitfullscreenchange', onFsChange);

  function getCurrentScale() {
    if (typeof window.gScale === 'number' && window.gScale > 0) return window.gScale;
    if (window.__STUDIO_SCALE__ >= 0.35 && window.__STUDIO_SCALE__ <= 2.0) return window.__STUDIO_SCALE__;
    return 1;
  }

  function applyScale(val) {
    window.__STUDIO_FIT_CHANNELS__ = 0;
    if (!val || val === 'auto') {
      window.__STUDIO_SCALE__ = 0;
      setLs(LS.scale, '0');
    } else {
      const clamped = Math.max(0.4, Math.min(1.5, Math.round(Number(val) * 100) / 100));
      window.__STUDIO_SCALE__ = clamped;
      setLs(LS.scale, String(clamped));
    }
    if (typeof window.resize === 'function') {
      window.resize();
      if (typeof window.drawAll === 'function') window.drawAll();
    }
    positionTopNavSlot();
    updateMusicianScaleLabel();
    syncEmbeddedView(false);
    syncViewsOrderPanel(false);
    syncPortraitDeck(false);
  }

  // Passo de zoom exato por canal inteiro (+1 canal = zoom out, -1 canal = zoom in) -> nunca sobra espaço nem corta canal!
  function stepZoomChannels(deltaChannels) {
    const inStripMode = window.E_MODE && (
      window.mode === window.E_MODE.MIX ||
      window.mode === window.E_MODE.AUX ||
      window.mode === window.E_MODE.GAIN ||
      window.mode === window.E_MODE.FXSENDS ||
      window.mode === window.E_MODE.BIG
    );
    const curN = Number(window.__STUDIO_LAST_FIT_N__ || 0);
    if (inStripMode && curN > 0) {
      const minN = Number(window.__STUDIO_LAST_MIN_N__ || 3);
      const maxN = Number(window.__STUDIO_LAST_MAX_N__ || 32);
      const nextN = Math.max(minN, Math.min(maxN, curN + deltaChannels));
      window.__STUDIO_FIT_CHANNELS__ = nextN;
      if (typeof window.resize === 'function') {
        window.resize();
        if (typeof window.drawAll === 'function') window.drawAll();
      }
      if (typeof window.gScale === 'number' && window.gScale > 0) {
        window.__STUDIO_SCALE__ = window.gScale;
        setLs(LS.scale, String(Math.round(window.gScale * 1000) / 1000));
      }
      window.__STUDIO_FIT_CHANNELS__ = 0;
      positionTopNavSlot();
      updateMusicianScaleLabel();
      syncEmbeddedView(false);
      syncViewsOrderPanel(false);
      return;
    }
    applyScale(getCurrentScale() + (deltaChannels < 0 ? 0.05 : -0.05));
  }

  function toggleBigDesktop() {
    if (!window.settings || !window.settingsStorage) return;
    const next = !window.settings.bigD;
    window.settingsStorage.put('bigD', next);
    if (next) {
      window.settingsStorage.put('bigSlideOut', true);
      if (!window.__STUDIO_SCALE__ && window.innerWidth < 1600) setLs(LS.scale, '0.75');
    }
    showToast(next ? 'Ativando Big Desktop...' : 'Voltando ao modo Mix normal...', 'info');
    setTimeout(() => location.reload(), 250);
  }

  // ==================== MODO MÚSICO LIMPO (ORDEM/FILTRO DE CANAIS + ZOOM 100% ESTÁVEL!) ====================
  function isMusicianOnlyProfile() {
    if (!S.profile) return false;
    if (S.profile.isAdmin || (S.profile.permissions && S.profile.permissions.all)) return false;
    const p = S.profile.permissions || {};
    const hasTechPerms = Boolean(
      p.mixLevels || p.master || p.mixProc || p.gain || p.player ||
      p.snapshots || p.smartMutes || p.ducking || p.copyTools || p.backups ||
      (Array.isArray(p.allowedAuxProc) && p.allowedAuxProc.length > 0)
    );
    return !hasTechPerms && Array.isArray(p.allowedAuxes) && p.allowedAuxes.length > 0;
  }

  function applyMusicianChannelOrder() {
    if (!isMusicianOnlyProfile() || !window.mixerWidget || !window.allStrips || !window.auxWidget) return;
    const vis = (S.profile.permissions && S.profile.permissions.visibleChannels) || [];
    const sig = `${S.profile.id}:${vis.join(',')}`;
    if (S.musicianViewSignature === sig) return;
    S.musicianViewSignature = sig;

    if (vis.length === 0) {
      // Sem filtro específico -> mostra todos os canais normalmente
      window.mixerWidget.showAll();
      if (window.auxWidget.page) window.auxWidget.page.arrangeStrips();
      if (window.bottomWidget) window.bottomWidget.upd();
      forceFullMixerRedraw();
      return;
    }

    // Converte lista ordenada ['i.2', 'i.8', ...] nos strip.ids reais da Ui24R
    const ids = [];
    for (const chId of vis) {
      const targetName = chId + '.';
      const st = window.allStrips.find((s) => s.name === targetName);
      if (st) ids.push(st.id);
    }
    if (ids.length > 0) {
      window.inView = ids;
      window.activeViewGroup = 9;
      for (let i = 0; i < window.mixerWidget.strips.length; i++) {
        const st = window.mixerWidget.strips[i];
        st.enabled = ids.includes(st.id);
      }
      if (window.auxWidget.page) window.auxWidget.page.arrangeStrips();
      if (window.bottomWidget) {
        window.bottomWidget.upd();
        window.bottomWidget.gotoStart();
      }
      if (typeof window.resize === 'function') {
        window.resize();
        updateMusicianScaleLabel();
      }
      forceFullMixerRedraw();
    }
  }

  function enforceMusicianMode() {
    const mus = isMusicianOnlyProfile();
    const topSlot = document.getElementById('st-topnav-slot');
    const musBar = document.getElementById('st-musician-bar');

    if (!mus) {
      if (musBar && musBar.classList.contains('open')) musBar.classList.remove('open');
      if (window.__STUDIO_RIGHT_RESERVE_PX__) {
        window.__STUDIO_RIGHT_RESERVE_PX__ = 0;
        if (typeof window.resize === 'function') window.resize();
      }
      if (window.__STUDIO_MUSICIAN_APPLIED__ && window.topWidget) {
        window.__STUDIO_MUSICIAN_APPLIED__ = false;
        S.musicianViewSignature = '';
        S.musicianBarSignature = '';
        window.topWidget.enabled = true;
        if (window.masterWidget) window.masterWidget.enabled = true;
        if (window.auxWidget) {
          window.auxWidget.y = window.measures.topWidgetHeight;
          // Restaura y=40 da grade de faders abaixo das abas de Aux (corrige abas sumindo/sobrepondo!)
          if (window.auxWidget.page) window.auxWidget.page.y = 40;
          (window.auxWidget.buttons || []).forEach((b) => b.show && b.show());
        }
        if (window.auxoutWidget) {
          window.auxoutWidget.y = window.measures.topWidgetHeight;
          if (window.auxoutWidget.MIXTOAUX && window.auxoutWidget.MIXTOAUX.show) window.auxoutWidget.MIXTOAUX.show();
          if (window.auxoutWidget.mute && window.auxoutWidget.mute.show) window.auxoutWidget.mute.show();
          if (window.auxoutWidget.solo && window.auxoutWidget.solo.show) window.auxoutWidget.solo.show();
          if (window.auxoutWidget.copy && window.auxoutWidget.copy.show) window.auxoutWidget.copy.show();
        }
        if (Array.isArray(window.auxSendStrips)) {
          for (let i = 0; i < window.auxSendStrips.length; i++) {
            const st = window.auxSendStrips[i];
            if (st.post && st.post.show) st.post.show();
            if (st.postproc && st.postproc.show) st.postproc.show();
            if (st.mute && st.mute.__studioWide) {
              st.mute.__studioWide = false;
              if (st.mute.img0) st.mute.setSize(st.mute.img0.w(), st.mute.img0.h());
            }
            st.NEED_UPDATE = true;
          }
        }
        if (window.mixerWidget) window.mixerWidget.showAll();
        if (window.auxWidget && window.auxWidget.page) window.auxWidget.page.arrangeStrips();
        if (window.bottomWidget) window.bottomWidget.upd();
        if (typeof window.setMode === 'function' && window.E_MODE) {
          window.setMode(window.settings && window.settings.bigD ? window.E_MODE.BIG : window.E_MODE.MIX);
        }
        if (typeof window.resize === 'function') window.resize();
        syncAuxMasterLock();
        renderTopNavSlot();
        forceFullMixerRedraw();
      } else {
        positionTopNavSlot();
      }
      return;
    }

    if (topSlot) topSlot.style.display = 'none';
    let needLayoutRefresh = false;
    if (window.__STUDIO_RIGHT_RESERVE_PX__ !== 78) {
      window.__STUDIO_RIGHT_RESERVE_PX__ = 78;
      needLayoutRefresh = true;
    }
    const allowed = S.profile.permissions.allowedAuxes;
    if (!allowed.includes(S.musicianActiveAux)) S.musicianActiveAux = allowed[0];

    if (window.auxWidget && window.E_MODE) {
      if (window.mode !== window.E_MODE.AUX) {
        window.setMode(window.E_MODE.AUX);
        needLayoutRefresh = true;
      }
      if (window.auxWidget.mode !== S.musicianActiveAux) {
        window.auxWidget.setMode(S.musicianActiveAux);
        needLayoutRefresh = true;
      }

      if (window.topWidget && window.topWidget.enabled) {
        window.topWidget.enabled = false;
        window.__STUDIO_MUSICIAN_APPLIED__ = true;
        needLayoutRefresh = true;
      }
      if (window.masterWidget && window.masterWidget.enabled) {
        window.masterWidget.enabled = false;
        needLayoutRefresh = true;
      }
      if (window.auxoutWidget && window.auxoutWidget.lockBtn && window.auxoutWidget.lockBtn.enabled) {
        window.auxoutWidget.lockBtn.hide();
      }
      if (window.slideOutWidget && window.slideOutWidget.enabled) {
        window.slideOutWidget.enabled = false;
        needLayoutRefresh = true;
      }

      if (Array.isArray(window.auxWidget.buttons)) {
        window.auxWidget.buttons.forEach((b) => { if (b.enabled) { b.hide(); needLayoutRefresh = true; } });
      }
      if (window.auxWidget.y !== 0) {
        window.auxWidget.y = 0;
        needLayoutRefresh = true;
      }
      if (window.auxWidget.page && window.auxWidget.page.y !== 0) {
        window.auxWidget.page.y = 0;
        needLayoutRefresh = true;
      }
      if (window.auxoutWidget) {
        let auxOutChanged = false;
        if (window.auxoutWidget.y !== 0) { window.auxoutWidget.y = 0; needLayoutRefresh = true; }
        if (window.auxoutWidget.x !== (window.screenWidth - window.auxoutWidget.w)) needLayoutRefresh = true;
        if (window.auxoutWidget.MIXTOAUX && window.auxoutWidget.MIXTOAUX.enabled) { window.auxoutWidget.MIXTOAUX.hide(); auxOutChanged = true; }
        if (window.auxoutWidget.copy && window.auxoutWidget.copy.enabled) { window.auxoutWidget.copy.hide(); auxOutChanged = true; }
        if (window.auxoutWidget.mute && window.auxoutWidget.mute.enabled) { window.auxoutWidget.mute.hide(); auxOutChanged = true; }
        if (window.auxoutWidget.solo && window.auxoutWidget.solo.enabled) { window.auxoutWidget.solo.hide(); auxOutChanged = true; }
        if (auxOutChanged && typeof window.regUpdate === 'function') window.regUpdate(window.auxoutWidget);
      }
      // Remove botões PRE/POST e PRE/POST PROC dos Auxes no Modo Músico e expande o MUTE de ponta a ponta!
      if (Array.isArray(window.auxSendStrips)) {
        let changedBtns = false;
        for (let i = 0; i < window.auxSendStrips.length; i++) {
          const st = window.auxSendStrips[i];
          if (st.post && st.post.enabled) { st.post.hide(); st.NEED_UPDATE = true; changedBtns = true; }
          if (st.postproc && st.postproc.enabled) { st.postproc.hide(); st.NEED_UPDATE = true; changedBtns = true; }
          if (st.mute) {
            if (!st.mute.__studioWidePatched) {
              st.mute.__studioWidePatched = true;
              const origMutePaint = st.mute.paint.bind(st.mute);
              st.mute.paint = function () {
                if (!this.__studioWide) return origMutePaint();
                if (this.key != null) this.state = this.getVal();
                if (this.getState) this.getState();
                if (this.invisible || !window.ctx) return;
                const ctx = window.ctx;
                const on = Boolean(this.state);
                const w = this.w;
                const h = this.h;
                ctx.save();
                if (this.disabled) ctx.globalAlpha = 0.55;
                // Corpo do botão estilo nativo Ui24R ocupando toda a largura (104px)
                const grd = ctx.createLinearGradient(0, 0, 0, h);
                if (on) {
                  grd.addColorStop(0, '#e53935');
                  grd.addColorStop(0.55, '#c62828');
                  grd.addColorStop(1, '#8e1515');
                } else {
                  grd.addColorStop(0, '#545861');
                  grd.addColorStop(0.55, '#3b3e46');
                  grd.addColorStop(1, '#2b2d33');
                }
                ctx.fillStyle = grd;
                if (typeof ctx.roundRect === 'function') {
                  ctx.beginPath();
                  ctx.roundRect(1, 1, w - 2, h - 2, 4);
                  ctx.fill();
                  ctx.lineWidth = 1.5;
                  ctx.strokeStyle = on ? '#ff8a80' : '#1b1d22';
                  ctx.stroke();
                } else {
                  ctx.fillRect(1, 1, w - 2, h - 2);
                }
                // Filete vermelho inferior quando desligado (identidade visual Ui24R)
                if (!on) {
                  ctx.fillStyle = '#a83232';
                  ctx.fillRect(6, h - 5, w - 12, 3);
                }
                ctx.font = 'bold 14px open_sans_condensedbold';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillStyle = '#000';
                ctx.fillText('MUTE', w / 2 + 1, h / 2 + 1);
                ctx.fillStyle = on ? '#ffffff' : '#d8dde6';
                ctx.fillText('MUTE', w / 2, h / 2);
                ctx.restore();
              };
            }
            if (!st.mute.__studioWide || st.mute.w !== 104) {
              st.mute.__studioWide = true;
              st.mute.setSize(104, 37);
              st.NEED_UPDATE = true;
              changedBtns = true;
            }
          }
        }
        if (changedBtns && window.auxWidget && typeof window.regUpdate === 'function') window.regUpdate(window.auxWidget);
      }
      applyMusicianChannelOrder();

      // Recalcula toda a geometria + zoom exato DEPOIS de esconder topWidget e masterWidget (corrige bug ao abrir sem tela cheia!)
      if (needLayoutRefresh && typeof window.resize === 'function') {
        window.resize();
        updateMusicianScaleLabel();
      }
    }

    // Só renderiza a barra se mudou perfil, Aux ativo ou nome de algum Aux!
    const auxNamesSig = allowed.map((idx) => (window.getValue && window.getValue(`a.${idx}.name`)) || '').join('|');
    const allowedSig = `${S.profile.id}:${S.musicianActiveAux}:${allowed.join(',')}:${auxNamesSig}`;
    if (S.musicianBarSignature !== allowedSig) {
      S.musicianBarSignature = allowedSig;
      renderMusicianBar();
    }
  }

  function updateMusicianScaleLabel() {
    const txt = `${Math.round(getCurrentScale() * 100)}%`;
    const lbl = document.getElementById('st-mus-sc-val');
    if (lbl) lbl.textContent = txt;
    const navLbl = document.getElementById('st-nav-sc-val');
    if (navLbl) navLbl.textContent = txt;
  }

  function renderMusicianBar() {
    const bar = document.getElementById('st-musician-bar');
    if (!bar) return;
    if (!isMusicianOnlyProfile()) {
      bar.classList.remove('open');
      return;
    }
    bar.classList.add('open');
    const allowed = S.profile.permissions.allowedAuxes || [0];
    const scalePct = Math.round(getCurrentScale() * 100);

    const auxBtns = allowed.map((idx) => {
      const nm = (window.getValue && window.getValue(`a.${idx}.name`)) || `AUX ${idx + 1}`;
      const active = S.musicianActiveAux === idx;
      return `<button type="button" class="st-mus-btn ${active ? 'aux-active' : ''}" data-mus-aux="${idx}">${escapeHtml(nm)}</button>`;
    }).join('');

    bar.innerHTML = `
      <div class="st-mus-aux-list">
        ${auxBtns}
      </div>
      <div class="st-mus-tools">
        <button type="button" class="st-mus-btn" id="st-mus-presets" title="Salvar ou carregar presets do seu Aux">PRESETS</button>
        <div class="st-mus-zoom-box" title="Tamanho da Interface (clique no % para AUTO)">
          <button type="button" id="st-mus-plus">+</button>
          <span id="st-mus-sc-val">${scalePct}%</span>
          <button type="button" id="st-mus-minus">−</button>
        </div>
        <div class="st-mus-tool-row">
          <button type="button" class="st-mus-btn" id="st-mus-fs" title="Tela Cheia">⛶</button>
          <button type="button" class="st-mus-btn" id="st-mus-lock" title="Trocar Perfil (Técnico)">🔒</button>
        </div>
      </div>
    `;

    bar.querySelectorAll('[data-mus-aux]').forEach((b) => {
      b.onclick = () => {
        S.musicianActiveAux = Number(b.getAttribute('data-mus-aux'));
        if (window.auxWidget) window.auxWidget.setMode(S.musicianActiveAux);
        if (typeof window.drawAll === 'function') window.drawAll();
        S.musicianBarSignature = '';
        renderMusicianBar();
      };
    });
    document.getElementById('st-mus-presets').onclick = () => openNativeContextualPresets(false);
    document.getElementById('st-mus-minus').onclick = () => stepZoomChannels(1);
    document.getElementById('st-mus-plus').onclick = () => stepZoomChannels(-1);
    document.getElementById('st-mus-sc-val').onclick = () => applyScale(0);
    document.getElementById('st-mus-fs').onclick = toggleFullscreen;
    document.getElementById('st-mus-lock').onclick = async () => {
      const admin = S.profiles.find((p) => p.id === 'admin');
      if (!admin) return;
      if (!admin.hasPin) {
        const ok = await openModal({
          title: 'SAIR DO MODO MÚSICO',
          text: 'Voltar para o perfil Administrador (técnico)?',
          confirmLabel: 'Entrar como Admin'
        });
        if (!ok) return;
      }
      await switchProfile('admin');
    };
  }

  // ==================== BOTÃO DIRETO PARA A MIX DA LIVE ====================
  function isCurrentlyInLiveMix() {
    const targetAux = Number(S.liveHudCfg.liveMixAux ?? S.liveHudCfg.auxLeft ?? 8);
    return (
      typeof window.mode !== 'undefined' &&
      window.E_MODE &&
      window.mode === window.E_MODE.AUX &&
      window.auxWidget &&
      window.auxWidget.mode === targetAux
    );
  }

  function toggleLiveMixView() {
    if (typeof window.setMode !== 'function' || !window.E_MODE) return;
    const targetAux = Number(S.liveHudCfg.liveMixAux ?? S.liveHudCfg.auxLeft ?? 8);
    if (isCurrentlyInLiveMix()) {
      const homeMode = window.settings && window.settings.bigD ? window.E_MODE.BIG : window.E_MODE.MIX;
      window.setMode(homeMode);
    } else {
      if (window.auxWidget && typeof window.auxWidget.setMode === 'function') window.auxWidget.setMode(targetAux);
      else if (window.auxoutWidget && typeof window.auxoutWidget.setAux === 'function') window.auxoutWidget.setAux(targetAux);
      window.setMode(window.E_MODE.AUX);
    }
    if (typeof window.drawAll === 'function') window.drawAll();
    updateLiveMixButtonState();
  }

  function updateLiveMixButtonState() {
    const btn = document.getElementById('st-nav-livemix');
    if (!btn) return;
    const active = isCurrentlyInLiveMix();
    btn.classList.toggle('active', active);
    const customLabel = (S.liveHudCfg.buttonName && S.liveHudCfg.buttonName.trim()) || 'MIX LIVE';
    btn.textContent = active ? '← VOLTAR PA' : customLabel;
  }

  // ==================== COR REAL ESCOLHIDA DO CANAL (color.ARR[ch.color] — NUNCA MAIS TUDO LARANJA!) ====================
  function patchVividChannelColors() {
    if (window.__STUDIO_PATCHED_COLORS__ || !window.Strip) return;
    window.__STUDIO_PATCHED_COLORS__ = true;

    const enhanceStrip = (proto, isAuxSend) => {
      if (!proto || !proto.paint) return;
      const origPaint = proto.paint;
      proto.paint = function () {
        origPaint.apply(this, arguments);
        if (!S.vividColors) return;
        const ctx = window.ctx;
        if (!ctx) return;
        const owner = isAuxSend ? this.st : this;
        const realColor = getRealUserChannelColor(owner);
        if (!realColor) return; // Sem cor escolhida pelo usuário -> não pinta nada!

        ctx.save();
        // Tinte super sutil (7%) + filete lateral 3px + topo 3px na COR REAL ESCOLHIDA!
        ctx.globalAlpha = 0.07;
        ctx.fillStyle = realColor;
        ctx.fillRect(1, 1, this.w - 2, this.h - 2);
        ctx.globalAlpha = 0.85;
        ctx.fillRect(0, 0, 3, this.h);
        ctx.globalAlpha = 0.92;
        ctx.fillRect(0, 0, this.w, 3);
        ctx.restore();
      };
    };

    enhanceStrip(window.Strip.prototype, false);
    if (window.GainStrip) enhanceStrip(window.GainStrip.prototype, false);
    if (window.AUXStrip) enhanceStrip(window.AUXStrip.prototype, true);

    if (window.BottomWidget2 && window.BottomWidget2.prototype.paint) {
      const origBotPaint = window.BottomWidget2.prototype.paint;
      window.BottomWidget2.prototype.paint = function () {
        origBotPaint.apply(this, arguments);
        if (!S.vividColors || !this.IDS || !window.ctx) return;
        const ctx = window.ctx;
        const step = this.step || 112;
        const cellW = (window.measures && window.measures.mixerStripWidth) || step;
        const arr = this.strips_arr || window.allStrips || [];
        const firstVis = Math.max(0, (this.offsetX / step) | 0);
        const lastVis = Math.min(this.IDS.length - 1, ((this.offsetX + this.w) / step) | 0);
        ctx.save();
        for (let i = firstVis; i <= lastVis; i++) {
          const g = this.IDS[i];
          if (g === undefined || g === null || g < 0) continue;
          const st = arr[g] || (window.allStrips && window.allStrips[g]);
          const realColor = getRealUserChannelColor(st);
          if (!realColor) continue;
          const x = i * step;
          ctx.globalAlpha = 0.16;
          ctx.fillStyle = realColor;
          ctx.fillRect(x + 2, 2, cellW - 4, this.h - 4);
          ctx.globalAlpha = 0.95;
          ctx.fillRect(x + 2, this.h - 5, cellW - 4, 4);
        }
        ctx.restore();
      };
    }

    // Quando mudar a cor de qualquer canal, agrupa o redesenho em 1 frame (sem 40 redraws no sync inicial!)
    if (typeof window.updateByKey === 'function' && !window.__STUDIO_HOOKED_UPDBYKEY__) {
      window.__STUDIO_HOOKED_UPDBYKEY__ = true;
      const origUpd = window.updateByKey;
      let colorRedrawPending = false;
      window.updateByKey = function (key, val) {
        const res = origUpd.apply(this, arguments);
        if (typeof key === 'string' && key.endsWith('.color') && !colorRedrawPending) {
          colorRedrawPending = true;
          requestAnimationFrame(() => {
            colorRedrawPending = false;
            forceFullMixerRedraw();
          });
        }
        return res;
      };
    }
  }

  // ==================== CONTROLE GRANDE DE PAN (COM LIMPEZA DE PONTEIRO) ====================
  function formatPanText(v) {
    const p = Math.round((Number(v) - 0.5) * 200);
    if (Math.abs(p) <= 1) return 'CENTRO (C)';
    return p < 0 ? `${Math.abs(p)}% L` : `${p}% R`;
  }

  function openPanPopup(panWidget) {
    releaseCanvasPointer();
    const backdrop = document.getElementById('st-pan-backdrop');
    const modal = document.getElementById('st-pan-modal');
    if (!backdrop || !modal || !panWidget) return;

    const parent = panWidget.parent;
    const strip = (parent && parent.st) || parent;
    const chName = (strip && typeof strip.getName === 'function' ? strip.getName() : (strip && strip.text)) || 'CANAL';
    const chColor = getRealUserChannelColor(strip) || '#32b6e2';
    const curVal = Number(panWidget.getVal ? panWidget.getVal() : 0.5);

    modal.style.setProperty('--ch-color', chColor);
    modal.innerHTML = `
      <div class="st-tap-header">
        <div>
          <div class="st-chmenu-badge">CONTROLE DE PAN</div>
          <div style="font-size:24px;color:${escapeHtml(chColor)};text-transform:uppercase">${escapeHtml(chName)}</div>
        </div>
        <button type="button" class="ui-btn sm on-red" id="st-pan-close">FECHAR</button>
      </div>
      <div class="st-pan-value" id="st-pan-readout">${formatPanText(curVal)}</div>
      <div class="st-pan-slider-wrap">
        <div class="st-pan-center-mark"></div>
        <input type="range" class="st-pan-range" id="st-pan-range" min="0" max="100" step="1" value="${Math.round(curVal * 100)}">
      </div>
      <div class="st-pan-presets">
        <button type="button" class="ui-btn sm" data-pan-v="0">100% L</button>
        <button type="button" class="ui-btn sm" data-pan-v="0.25">50% L</button>
        <button type="button" class="ui-btn sm on-blue" data-pan-v="0.5">CENTRO</button>
        <button type="button" class="ui-btn sm" data-pan-v="0.75">50% R</button>
        <button type="button" class="ui-btn sm" data-pan-v="1">100% R</button>
      </div>
    `;

    backdrop.classList.add('open');

    const applyPan = (norm) => {
      const clamped = Math.max(0, Math.min(1, Number(norm)));
      panWidget.setVal(clamped);
      if (typeof panWidget.onValue === 'function') panWidget.onValue();
      if (typeof window.regUpdate === 'function' && parent) window.regUpdate(parent);
      const rd = document.getElementById('st-pan-readout');
      const rng = document.getElementById('st-pan-range');
      if (rd) rd.textContent = formatPanText(clamped);
      if (rng) rng.value = String(Math.round(clamped * 100));
    };

    document.getElementById('st-pan-range').oninput = (e) => applyPan(Number(e.target.value) / 100);
    modal.querySelectorAll('[data-pan-v]').forEach((b) => (b.onclick = () => applyPan(Number(b.getAttribute('data-pan-v')))));
    const closePan = () => { backdrop.classList.remove('open'); releaseCanvasPointer(); };
    document.getElementById('st-pan-close').onclick = closePan;
    backdrop.onclick = (e) => { if (e.target === backdrop) closePan(); };
  }

  function patchBigPanSlider() {
    if (window.__STUDIO_PATCHED_PAN__ || !window.PanSlider) return;
    window.__STUDIO_PATCHED_PAN__ = true;
    const proto = window.PanSlider.prototype;
    const origDown = proto.onDown;
    proto.onDown = function () {
      if (S.bigPanPopup && !this.disabled) {
        this.slide = false;
        const self = this;
        setTimeout(() => openPanPopup(self), 10);
        return;
      }
      return origDown.apply(this, arguments);
    };
  }

  // ==================== MODAL GRANDE DE TAP TEMPO (ZERO TRAVAMENTO DE BOTÃO!) ====================
  function getCurrentBpmNumber() {
    if (typeof window.getGlobalBpm === 'function') {
      const v = Number(window.getGlobalBpm(true));
      if (!Number.isNaN(v) && v >= 20 && v <= 400) return Math.round(v);
    }
    if (window.fxStrips && window.fxStrips[1] && typeof window.fxStrips[1].getNameValue === 'function') {
      const v2 = Number(window.fxStrips[1].getNameValue('bpm'));
      if (!Number.isNaN(v2) && v2 >= 20 && v2 <= 400) return Math.round(v2);
    }
    return 120;
  }

  function setGlobalBpmExact(bpm) {
    const clamped = Math.max(30, Math.min(300, Math.round(Number(bpm) || 120)));
    if (window.fxStrips && window.settings) {
      let applied = false;
      for (let i = 0; i < window.fxStrips.length; i++) {
        if (window.settings['tapbpmfx' + (i + 1)]) {
          window.fxStrips[i].setNameValue('bpm', clamped);
          applied = true;
        }
      }
      if (!applied && window.fxStrips[1]) window.fxStrips[1].setNameValue('bpm', clamped);
    }
    if (window.topWidget && window.topWidget.led) window.topWidget.led.setMsg(`${clamped} BPM`);
    refreshTapTempoDisplay();
  }

  function refreshTapTempoDisplay() {
    const bpm = getCurrentBpmNumber();
    const bpmEl = document.getElementById('st-tap-bpm-val');
    const msEl = document.getElementById('st-tap-ms-val');
    const inpEl = document.getElementById('st-tap-input');
    if (bpmEl) bpmEl.textContent = String(bpm);
    if (msEl) msEl.textContent = `${Math.round(60000 / bpm)} ms`;
    if (inpEl && document.activeElement !== inpEl) inpEl.value = String(bpm);

    if (S.tapBeatTimer) clearInterval(S.tapBeatTimer);
    const backdrop = document.getElementById('st-tap-backdrop');
    if (backdrop && backdrop.classList.contains('open')) {
      const interval = Math.max(180, Math.round(60000 / bpm));
      S.tapBeatTimer = setInterval(() => {
        const dot = document.getElementById('st-tap-pulse');
        if (!dot) return;
        dot.classList.add('beat');
        setTimeout(() => dot.classList.remove('beat'), Math.min(110, interval / 3));
      }, interval);
    }
  }

  function openTapTempoModal() {
    releaseCanvasPointer();
    const backdrop = document.getElementById('st-tap-backdrop');
    const modal = document.getElementById('st-tap-modal');
    if (!backdrop || !modal) return;

    const curBpm = getCurrentBpmNumber();

    modal.innerHTML = `
      <div class="st-tap-header">
        <div class="st-tap-title">
          <span class="st-tap-pulse" id="st-tap-pulse"></span>
          TAP TEMPO GLOBAL (DELAY)
        </div>
        <button type="button" class="ui-btn sm on-red" id="st-tap-close">FECHAR</button>
      </div>

      <div class="st-tap-display">
        <span class="st-tap-bpm" id="st-tap-bpm-val">${curBpm}</span>
        <span class="st-tap-unit">BPM</span>
        <span class="st-tap-ms" id="st-tap-ms-val">${Math.round(60000 / curBpm)} ms</span>
      </div>

      <button type="button" class="st-tap-pad" id="st-tap-pad">TAP TEMPO</button>

      <div class="st-tap-fines">
        <button type="button" class="ui-btn sm" data-bpm-delta="-5">-5</button>
        <button type="button" class="ui-btn sm" data-bpm-delta="-1">-1</button>
        <button type="button" class="ui-btn sm" data-bpm-delta="1">+1</button>
        <button type="button" class="ui-btn sm" data-bpm-delta="5">+5</button>
        <button type="button" class="ui-btn sm on-yellow" id="st-tap-half">÷2</button>
        <button type="button" class="ui-btn sm on-yellow" id="st-tap-dbl">×2</button>
      </div>

      <div class="ui-row" style="margin-bottom:0">
        <span class="ui-lbl">DIGITAR BPM:</span>
        <input type="number" class="ui-input" id="st-tap-input" min="30" max="300" value="${curBpm}" style="width:100px">
        <button type="button" class="ui-btn sm on-green" id="st-tap-apply">APLICAR</button>
      </div>
    `;

    backdrop.classList.add('open');
    refreshTapTempoDisplay();

    const closeTap = () => {
      backdrop.classList.remove('open');
      if (S.tapBeatTimer) { clearInterval(S.tapBeatTimer); S.tapBeatTimer = null; }
      releaseCanvasPointer();
    };
    document.getElementById('st-tap-close').onclick = closeTap;
    backdrop.onclick = (e) => { if (e.target === backdrop) closeTap(); };

    const pad = document.getElementById('st-tap-pad');
    pad.onpointerdown = (e) => {
      e.preventDefault();
      pad.classList.add('flash');
      setTimeout(() => pad.classList.remove('flash'), 90);
      if (typeof window.bpmTapHandler === 'function') window.bpmTapHandler(-1);
      refreshTapTempoDisplay();
    };

    modal.querySelectorAll('[data-bpm-delta]').forEach((b) => {
      b.onclick = () => setGlobalBpmExact(getCurrentBpmNumber() + Number(b.getAttribute('data-bpm-delta')));
    });
    document.getElementById('st-tap-half').onclick = () => setGlobalBpmExact(Math.round(getCurrentBpmNumber() / 2));
    document.getElementById('st-tap-dbl').onclick = () => setGlobalBpmExact(getCurrentBpmNumber() * 2);

    const applyManual = () => {
      const val = parseInt(document.getElementById('st-tap-input').value, 10);
      if (!Number.isNaN(val) && val >= 30 && val <= 300) {
        setGlobalBpmExact(val);
        showToast(`BPM ajustado para ${val}`, 'success', 1400);
      }
    };
    document.getElementById('st-tap-apply').onclick = applyManual;
    document.getElementById('st-tap-input').onkeydown = (e) => { if (e.key === 'Enter') applyManual(); };
  }

  function patchTapTempoButtons() {
    const hookBtn = (btn) => {
      if (!btn || btn.__STUDIO_TAP__) return;
      btn.__STUDIO_TAP__ = true;
      // Nunca usa a imagem vermelha (SO_M_BTN_RED / bTAP_Pressed) e nunca prende btn.pressed = true!
      if (btn.img1) btn.img2 = btn.img1;
      btn.clr2 = btn.clr1;
      btn.pressed = false;
      btn.longClickMark = false;
      btn.onHold = function () {};
      btn.valueFunc = function () {};
      btn.onDown = function () {
        if (this.disabled) return;
        clearTimeout(this.timer);
        this.pressed = false;
        if (typeof window.regUpdate === 'function') window.regUpdate(this.parent || this);
      };
      btn.onUp = function () {
        if (this.disabled) return;
        clearTimeout(this.timer);
        this.pressed = false;
        if (typeof window.regUpdate === 'function') window.regUpdate(this.parent || this);
        releaseCanvasPointer();
        setTimeout(openTapTempoModal, 10);
      };
      if (typeof window.regUpdate === 'function') window.regUpdate(btn.parent || btn);
    };
    if (window.slideOutWidget) hookBtn(window.slideOutWidget.tap);
    if (window.bmSlideOut) hookBtn(window.bmSlideOut.tap);
  }

  // ==================== PRESETS NATIVOS CONTEXTUAIS (TELA ORIGINAL PRESET_MENU2 DA MESA!) ====================
  function openNativeContextualPresets(autoClickSave = false) {
    releaseCanvasPointer();
    if (typeof window.clearModals === 'function') window.clearModals();

    const inMusician = isMusicianOnlyProfile();
    const inAux = inMusician || (typeof window.mode !== 'undefined' && window.E_MODE && window.mode === window.E_MODE.AUX && window.auxWidget);

    if (inAux) {
      const auxIdx = inMusician ? (S.musicianActiveAux >= 0 ? S.musicianActiveAux : 0) : Number(window.auxWidget.mode || 0);
      if (window.auxStrips && window.auxStrips[auxIdx]) {
        window.selectedStrip = window.auxStrips[auxIdx];
      }
      if (window.mixerWidget && typeof window.mixerWidget.showPresets === 'function') {
        window.mixerWidget.showPresets();
        const menu = window.mixerWidget.menu;
        if (autoClickSave && menu && menu.SAVE) {
          setTimeout(() => { try { menu.SAVE.click(); } catch {} }, 40);
        }
      }
      return;
    }

    // No MAIN / PA / MIX / BIG / GAIN -> abre a tela original PRESETS DO MASTER (chm), interligada com todos os faders do PA!
    if (window.masterWidget && typeof window.masterWidget.showPresets === 'function') {
      window.masterWidget.showPresets();
      const menu = window.masterWidget.menu;
      if (autoClickSave && menu && menu.SAVE) {
        setTimeout(() => { try { menu.SAVE.click(); } catch {} }, 40);
      }
    }
  }

  // ==================== AÇÕES UNIFICADAS (SOM AMBIENTE + MICROFONE VIP PA & LIVE) ====================
  function redrawSidebarsGlobal() {
    if (window.slideOutWidget && typeof window.regUpdate === 'function') window.regUpdate(window.slideOutWidget);
    if (window.bmSlideOut && typeof window.regUpdate === 'function') window.regUpdate(window.bmSlideOut);
  }

  function runAmbientFadeGlobal(targetMode) {
    apiFetch('/api/ambient-fade/action', {
      method: 'POST',
      body: JSON.stringify({ mode: targetMode })
    }).then((res) => {
      if (res && res.ambientState) {
        S.ambientRuntime.mode = res.ambientState.mode;
        S.ambientRuntime.busy = res.ambientState.busy;
      }
      redrawSidebarsGlobal();
      syncPortraitDeck(true);
      const fadeSec = res && res.fadeMs ? (res.fadeMs / 1000).toFixed(1) : ((Number(S.ambientFade.fadeMs) || 2200) / 1000).toFixed(1);
      const dimDb = res && res.dimDb != null ? res.dimDb : Number(S.ambientFade.dimDb ?? -15);
      const msg = targetMode === 'muted'
        ? `Som Ambiente: Mute suave (${fadeSec}s)...`
        : targetMode === 'dim'
          ? `Som Ambiente: Baixando ${dimDb} dB sem mutar...`
          : 'Som Ambiente: Voltando ao volume original...';
      showToast(msg, targetMode === 'normal' ? 'success' : 'info', 1600);
    }).catch(() => {
      redrawSidebarsGlobal();
      syncPortraitDeck(true);
    });
  }

  function getVipChannelNameGlobal() {
    const ch = (S.vipMic && S.vipMic.channel) || 'i.8';
    const liveNm = window.getValue && window.getValue(ch + '.name');
    if (liveNm && String(liveNm).trim()) return String(liveNm).trim();
    const num = Number(ch.split('.')[1] || 0) + 1;
    return ch.startsWith('i.') ? `CH ${num}` : ch.toUpperCase();
  }

  function getVipLiveAuxesGlobal() {
    const cfg = S.vipMic || {};
    if (Array.isArray(cfg.auxes) && cfg.auxes.length) return cfg.auxes;
    return [8, 9];
  }

  // Evita passo duplo (+4 dB em vez de +2 dB) quando dois Auxes da Live (ex: 9 e 10) estão linkados em Estéreo!
  function dedupStereoAuxes(auxList) {
    const set = new Set(auxList);
    return auxList.filter((a) => {
      const sIdx = typeof window.getValue === 'function' ? Number(window.getValue(`a.${a}.stereoIndex`)) : -1;
      if (sIdx === 1 && set.has(a - 1)) return false;
      return true;
    });
  }

  function isVipPaMutedGlobal() {
    const ch = (S.vipMic && S.vipMic.channel) || 'i.8';
    return Boolean(window.getValue && Number(window.getValue(`${ch}.mute`) || 0));
  }

  function isVipLiveMutedGlobal() {
    const ch = (S.vipMic && S.vipMic.channel) || 'i.8';
    const auxes = getVipLiveAuxesGlobal();
    return Boolean(window.getValue && Number(window.getValue(`${ch}.aux.${auxes[0]}.mute`) || 0));
  }

  function nudgeParamDbGlobal(key, stepDb) {
    if (typeof window.getValue !== 'function' || typeof window.setValue !== 'function') return null;
    const cur = Number(window.getValue(key) || 0);
    let nextV;
    if (typeof window.VtoDBf === 'function' && typeof window.DBtoVf === 'function') {
      const curDb = cur <= 0.001 ? -60 : window.VtoDBf(cur);
      const targetDb = Math.max(-60, Math.min(10, curDb + stepDb));
      nextV = Math.max(0, Math.min(1, window.DBtoVf(targetDb)));
    } else {
      nextV = Math.max(0, Math.min(1, cur + (stepDb > 0 ? 0.04 : -0.04)));
    }
    window.setValue(key, nextV);
    return nextV;
  }

  function toggleVipPaMuteGlobal() {
    const ch = (S.vipMic && S.vipMic.channel) || 'i.8';
    const next = isVipPaMutedGlobal() ? 0 : 1;
    if (typeof window.setValue === 'function') window.setValue(`${ch}.mute`, next);
    redrawSidebarsGlobal();
    showToast(`${getVipChannelNameGlobal()} (PA): ${next ? 'MUTADO' : 'ABERTO'}`, next ? 'warn' : 'success', 1300);
  }

  function stepVipPaGlobal(dir) {
    const ch = (S.vipMic && S.vipMic.channel) || 'i.8';
    const step = Number((S.vipMic && S.vipMic.stepDb) || 2) * dir;
    const v = nudgeParamDbGlobal(`${ch}.mix`, step);
    redrawSidebarsGlobal();
    const dbTxt = (v !== null && typeof window.VtoDB === 'function') ? window.VtoDB(v) : `${step > 0 ? '+' : ''}${step} dB`;
    showToast(`${getVipChannelNameGlobal()} (PA): ${step > 0 ? '+' : ''}${step} dB → ${dbTxt}`, 'info', 1200);
  }

  function toggleVipLiveMuteGlobal() {
    const ch = (S.vipMic && S.vipMic.channel) || 'i.8';
    const auxes = dedupStereoAuxes(getVipLiveAuxesGlobal());
    const next = isVipLiveMutedGlobal() ? 0 : 1;
    if (typeof window.setValue === 'function') {
      auxes.forEach((a) => window.setValue(`${ch}.aux.${a}.mute`, next));
    }
    redrawSidebarsGlobal();
    showToast(`${getVipChannelNameGlobal()} (LIVE): ${next ? 'MUTADO' : 'ABERTO'}`, next ? 'warn' : 'success', 1300);
  }

  function stepVipLiveGlobal(dir) {
    const ch = (S.vipMic && S.vipMic.channel) || 'i.8';
    const auxes = dedupStereoAuxes(getVipLiveAuxesGlobal());
    const step = Number((S.vipMic && S.vipMic.stepDb) || 2) * dir;
    let refV = null;
    auxes.forEach((a) => {
      const v = nudgeParamDbGlobal(`${ch}.aux.${a}.value`, step);
      if (refV === null) refV = v;
    });
    redrawSidebarsGlobal();
    const dbTxt = (refV !== null && typeof window.VtoDB === 'function') ? window.VtoDB(refV) : `${step > 0 ? '+' : ''}${step} dB`;
    showToast(`${getVipChannelNameGlobal()} (LIVE): ${step > 0 ? '+' : ''}${step} dB → ${dbTxt}`, 'info', 1200);
  }

  // Registra incondicionalmente (funciona no Painel Retrato mesmo quando bigSlideOut está desativado!)
  S.actions.runAmbientFade = runAmbientFadeGlobal;
  S.actions.getVipChannelName = getVipChannelNameGlobal;
  S.actions.isVipPaMuted = isVipPaMutedGlobal;
  S.actions.isVipLiveMuted = isVipLiveMutedGlobal;
  S.actions.toggleVipPaMute = toggleVipPaMuteGlobal;
  S.actions.stepVipPa = stepVipPaGlobal;
  S.actions.toggleVipLiveMute = toggleVipLiveMuteGlobal;
  S.actions.stepVipLive = stepVipLiveGlobal;

  function syncVipSidebarKeys(so) {
    if (!so || !so.stVipPaMute || !so.stVipLiveMute) return;
    const ch = (S.vipMic && S.vipMic.channel) || 'i.8';
    const auxes = getVipLiveAuxesGlobal();
    const sig = `${ch}|${auxes.join(',')}`;
    if (so.__studioVipKeySig === sig) return;
    so.__studioVipKeySig = sig;
    if (typeof so.stVipPaMute.unRegAllKeys === 'function') so.stVipPaMute.unRegAllKeys();
    if (typeof so.stVipPaMute.regKey === 'function') {
      so.stVipPaMute.regKey(`${ch}.mute`);
      so.stVipPaMute.regKey(`${ch}.name`);
    }
    if (typeof so.stVipLiveMute.unRegAllKeys === 'function') so.stVipLiveMute.unRegAllKeys();
    if (typeof so.stVipLiveMute.regKey === 'function') {
      auxes.forEach((a) => so.stVipLiveMute.regKey(`${ch}.aux.${a}.mute`));
    }
  }

  // ==================== COPIAR / COLAR CANAL SELECIONADO (NA BARRA LATERAL AZUL!) ====================
  function getCopyableStripInfo(st) {
    if (!st || !st.name) return null;
    const id = st.name.endsWith('.') ? st.name.slice(0, -1) : String(st.name);
    if (!/^[ilpfsa]\.\d+$/.test(id)) return null;
    const name = (typeof st.getName === 'function' ? String(st.getName() || '').trim() : '') || id.toUpperCase();
    const label = (typeof st.getLabel === 'function' ? String(st.getLabel() || '').trim() : '') || id.toUpperCase();
    const isAux = id.startsWith('a.');
    const auxIdx = isAux ? Number(id.split('.')[1]) : -1;
    return { id, name, label, isAux, auxIdx };
  }

  function copySelectedChannelToBuffer() {
    const info = getCopyableStripInfo(window.selectedStrip);
    if (!info) {
      showToast('Selecione um canal (CH, Line, Player, FX, Sub ou Aux) para copiar', 'warn', 2000);
      return;
    }
    S.copySource = info;
    redrawSidebarsGlobal();
    showToast(`Copiado: ${info.name} (${info.label}) — selecione o destino e clique em COLAR`, 'info', 2600);
  }

  function openPasteChannelModal() {
    releaseCanvasPointer();
    if (!S.copySource) {
      showToast('Clique em COPIAR em um canal primeiro', 'warn', 2000);
      return;
    }
    const dst = getCopyableStripInfo(window.selectedStrip);
    if (!dst) {
      showToast('Selecione um canal de destino válido para colar', 'warn', 2000);
      return;
    }
    const src = S.copySource;
    if (src.id === dst.id) {
      showToast(`Selecione outro canal diferente de ${src.name} para colar`, 'warn', 2200);
      return;
    }
    if (src.isAux !== dst.isAux) {
      showToast(src.isAux ? 'Um Aux só pode ser colado em outro Aux' : 'Um canal só pode ser colado em outro canal', 'warn', 2400);
      return;
    }

    const backdrop = document.getElementById('st-copy-backdrop');
    const modal = document.getElementById('st-copy-modal');
    if (!backdrop || !modal) return;

    const closeCopyModal = () => {
      backdrop.classList.remove('open');
      releaseCanvasPointer();
    };

    if (src.isAux && dst.isAux) {
      // Cópia Aux -> Aux (volumes dos canais, pan, pre/post, mutes, EQ/Comp/Gate do Aux)
      const opts = { levels: true, includePan: true, includePost: true, includeMute: false, auxProc: true };
      const renderAuxCopy = () => {
        const items = [
          { k: 'levels', lbl: 'VOLUMES DOS CANAIS', warn: false },
          { k: 'includePan', lbl: 'PAN DOS ENVIOS', warn: false },
          { k: 'includePost', lbl: 'PRE / POST', warn: false },
          { k: 'auxProc', lbl: 'EQ / COMP / GATE', warn: false },
          { k: 'includeMute', lbl: 'MUTES DOS CANAIS', warn: true }
        ];
        modal.innerHTML = `
          <div class="st-tap-header" style="border-bottom-color:#d6c25b">
            <div class="st-tap-title" style="color:#e2c94b">COLAR MIX DO AUX</div>
            <button type="button" class="ui-btn sm on-red" id="st-cp-x">✕</button>
          </div>
          <div class="st-copy-route">
            <span style="color:#7ee3ff">${escapeHtml(src.name)}</span>
            <span style="color:#8b93a0">→</span>
            <span style="color:#ffd54f">${escapeHtml(dst.name)}</span>
          </div>
          <div class="ui-help" style="margin:0">Escolha quais parâmetros copiar de <b>${escapeHtml(src.name)}</b> para <b>${escapeHtml(dst.name)}</b>:</div>
          <div class="st-copy-grid">
            ${items.map((it) => `
              <button type="button" class="st-copy-chip ${it.warn ? 'warn' : ''} ${opts[it.k] ? 'active' : ''}" data-cp-k="${it.k}">
                <span>${it.lbl}</span><span>${opts[it.k] ? '✓' : ''}</span>
              </button>
            `).join('')}
          </div>
          <div class="st-modal-actions" style="margin-top:4px">
            <button type="button" class="ui-btn sm" id="st-cp-cancel">CANCELAR</button>
            <button type="button" class="ui-btn sm on-green" id="st-cp-apply">COLAR EM ${escapeHtml(dst.name)}</button>
          </div>
        `;
        document.getElementById('st-cp-x').onclick = closeCopyModal;
        document.getElementById('st-cp-cancel').onclick = closeCopyModal;
        backdrop.onclick = (e) => { if (e.target === backdrop) closeCopyModal(); };
        modal.querySelectorAll('[data-cp-k]').forEach((b) => {
          b.onclick = () => {
            const k = b.getAttribute('data-cp-k');
            opts[k] = !opts[k];
            renderAuxCopy();
          };
        });
        document.getElementById('st-cp-apply').onclick = async () => {
          if (!opts.levels && !opts.auxProc) {
            showToast('Selecione pelo menos 1 bloco para colar', 'warn', 1600);
            return;
          }
          try {
            let total = 0;
            if (opts.levels) {
              const r1 = await apiFetch('/api/copy/aux', {
                method: 'POST',
                body: JSON.stringify({
                  srcAux: src.auxIdx,
                  dstAux: dst.auxIdx,
                  includeMute: opts.includeMute,
                  includePan: opts.includePan,
                  includePost: opts.includePost
                })
              });
              total += Number(r1.copiedParams || 0);
            }
            if (opts.auxProc) {
              const r2 = await apiFetch('/api/copy/channel', {
                method: 'POST',
                body: JSON.stringify({ srcChannel: src.id, dstChannel: dst.id, sections: ['eq', 'dyn', 'gate'] })
              });
              total += Number(r2.copiedParams || 0);
            }
            forceFullMixerRedraw();
            showToast(`Colado de ${src.name} → ${dst.name} (${total} parâmetros)`, 'success', 2400);
            closeCopyModal();
          } catch {}
        };
      };
      backdrop.classList.add('open');
      renderAuxCopy();
      return;
    }

    // Cópia Canal -> Canal (ex: JÚLIO -> HIANKE)
    const selected = { eq: true, dyn: true, gate: true, mix: true, auxes: true, fx: true, gain: false };
    const items = [
      { k: 'eq', lbl: 'EQ / DE-ESSER', warn: false },
      { k: 'dyn', lbl: 'COMPRESSOR', warn: false },
      { k: 'gate', lbl: 'GATE', warn: false },
      { k: 'mix', lbl: 'MIX PA (FADER+PAN)', warn: false },
      { k: 'auxes', lbl: 'AUX SENDS', warn: false },
      { k: 'fx', lbl: 'FX SENDS', warn: false },
      { k: 'gain', lbl: 'GANHO / FASE / DELAY', warn: true }
    ];

    const renderChCopy = () => {
      modal.innerHTML = `
        <div class="st-tap-header">
          <div class="st-tap-title">COLAR PARÂMETROS DO CANAL</div>
          <button type="button" class="ui-btn sm on-red" id="st-cp-x">✕</button>
        </div>
        <div class="st-copy-route">
          <span style="color:#7ee3ff">${escapeHtml(src.name)} <small style="color:#8b93a0">(${escapeHtml(src.label)})</small></span>
          <span style="color:#8b93a0">→</span>
          <span style="color:#ffd54f">${escapeHtml(dst.name)} <small style="color:#8b93a0">(${escapeHtml(dst.label)})</small></span>
        </div>
        <div class="ui-row" style="margin:0;gap:6px;flex-wrap:wrap">
          <button type="button" class="ui-btn sm" id="st-cp-p-all" style="flex:1">TUDO (SEM GAIN)</button>
          <button type="button" class="ui-btn sm" id="st-cp-p-proc" style="flex:1">SÓ EQ + COMP + GATE</button>
          <button type="button" class="ui-btn sm" id="st-cp-p-vol" style="flex:1">SÓ VOLUMES</button>
        </div>
        <div class="st-copy-grid">
          ${items.map((it) => `
            <button type="button" class="st-copy-chip ${it.warn ? 'warn' : ''} ${selected[it.k] ? 'active' : ''}" data-cp-sec="${it.k}">
              <span>${it.lbl}</span><span>${selected[it.k] ? '✓' : ''}</span>
            </button>
          `).join('')}
        </div>
        <div class="st-modal-actions" style="margin-top:4px">
          <button type="button" class="ui-btn sm" id="st-cp-cancel">CANCELAR</button>
          <button type="button" class="ui-btn sm on-green" id="st-cp-apply">COLAR EM ${escapeHtml(dst.name)}</button>
        </div>
      `;
      document.getElementById('st-cp-x').onclick = closeCopyModal;
      document.getElementById('st-cp-cancel').onclick = closeCopyModal;
      backdrop.onclick = (e) => { if (e.target === backdrop) closeCopyModal(); };
      document.getElementById('st-cp-p-all').onclick = () => {
        Object.assign(selected, { eq: true, dyn: true, gate: true, mix: true, auxes: true, fx: true, gain: false });
        renderChCopy();
      };
      document.getElementById('st-cp-p-proc').onclick = () => {
        Object.assign(selected, { eq: true, dyn: true, gate: true, mix: false, auxes: false, fx: false, gain: false });
        renderChCopy();
      };
      document.getElementById('st-cp-p-vol').onclick = () => {
        Object.assign(selected, { eq: false, dyn: false, gate: false, mix: true, auxes: true, fx: true, gain: false });
        renderChCopy();
      };
      modal.querySelectorAll('[data-cp-sec]').forEach((b) => {
        b.onclick = () => {
          const k = b.getAttribute('data-cp-sec');
          selected[k] = !selected[k];
          renderChCopy();
        };
      });
      document.getElementById('st-cp-apply').onclick = () => {
        const sections = Object.keys(selected).filter((k) => selected[k]);
        if (!sections.length) {
          showToast('Escolha pelo menos 1 parâmetro para colar', 'warn', 1600);
          return;
        }
        apiFetch('/api/copy/channel', {
          method: 'POST',
          body: JSON.stringify({ srcChannel: src.id, dstChannel: dst.id, sections })
        }).then((r) => {
          forceFullMixerRedraw();
          showToast(`Colado de ${src.name} → ${dst.name} (${r.copiedParams} parâmetros)`, 'success', 2400);
          closeCopyModal();
        }).catch(() => {});
      };
    };

    backdrop.classList.add('open');
    renderChCopy();
  }

  function patchSlideoutUtilityButtons() {
    const patchSo = (so) => {
      if (!so || so.__STUDIO_UTILITY_PATCHED__ || !so.bank_s) return;
      so.__STUDIO_UTILITY_PATCHED__ = true;

      // 1) INÍCIO -> PRESETS (abre a tela ORIGINAL PRESET_MENU2 da mesa pro lugar atual: Main ou Aux!)
      if (so.bank_s) {
        so.bank_s.text = 'PRESETS';
        so.bank_s.onPress = function () {
          releaseCanvasPointer();
          setTimeout(() => openNativeContextualPresets(false), 10);
        };
      }
      // 2) FIM -> SALVAR (abre a tela ORIGINAL SAVE da mesa pro lugar atual: Main ou Aux!)
      if (so.bank_e) {
        so.bank_e.text = 'SALVAR';
        so.bank_e.onPress = function () {
          releaseCanvasPointer();
          setTimeout(() => openNativeContextualPresets(true), 10);
        };
      }
      // 3) < -> DUCKING (liga/desliga Auto-Ducking na hora!)
      if (so.bank_l) {
        so.bank_l.text = 'DUCK';
        so.bank_l.getState = function () {
          this.pressed = Boolean(S.ducking && S.ducking.config && S.ducking.config.enabled);
        };
        so.bank_l.onPress = function () {
          const cur = Boolean(S.ducking && S.ducking.config && S.ducking.config.enabled);
          apiFetch('/api/ducking', { method: 'POST', body: JSON.stringify({ enabled: !cur }) })
            .then((r) => {
              if (r && r.config) S.ducking = { config: r.config, telemetry: r.telemetry || (S.ducking && S.ducking.telemetry) };
              showToast(!cur ? 'Auto-Ducking LIGADO' : 'Auto-Ducking DESLIGADO', !cur ? 'success' : 'info', 1400);
              if (window.slideOutWidget && typeof window.regUpdate === 'function') window.regUpdate(window.slideOutWidget);
              if (window.bmSlideOut && typeof window.regUpdate === 'function') window.regUpdate(window.bmSlideOut);
              syncPortraitDeck(true);
            }).catch(() => {});
        };
      }
      // 4) > -> BACKUP (cria backup completo em 1 clique!)
      if (so.bank_r) {
        so.bank_r.text = 'BACKUP';
        so.bank_r.onPress = function () {
          apiFetch('/api/backups', { method: 'POST', body: JSON.stringify({ label: 'rapido' }) })
            .then((r) => {
              S.backups = r.backups;
              showToast(`Backup salvo: ${r.backup.filename}`, 'success', 2200);
            }).catch(() => {});
        };
      }

      // 5) Limpeza e organização completa da Barra Lateral Azul (SlideOut2):
      //    - Relógio Digital LED no topo (sem abas PLAYER / FUNCTIONS)
      //    - PRESETS / SALVAR / DUCK / BACKUP
      //    - EDITAR VIEW (Big Desktop)
      //    - GROUPS (View Groups + Mute Groups)
      //    - Bloco FX: FX MASTERS (largo) + MUTAR FX / TAP TEMPO
      //    - Bloco Controles: DIM PA + REC 2-Track + BAIXAR SOM (fade sem mutar) + MUTE SUAVE
      //    - Atalhos do Canal Selecionado: nome do canal + botões EQ / GATE / COMP / AUX
      if (so.widgetName === 'SlideOut2' && Array.isArray(so.MGS) && Array.isArray(so.VGS) && so.fx) {
        // Timer único de 1s para atualizar o Relógio Espelhado Preto na barra superior
        if (!window.__STUDIO_CLOCK_TIMER__) {
          window.__STUDIO_CLOCK_TIMER__ = setInterval(() => {
            drawTopNavMirrorClock();
          }, 1000);
        }

        // Atualiza nome do canal na barra lateral sempre que o usuário tocar em outro canal
        if (!window.__STUDIO_HOOKED_SETSEL__ && typeof window.setSelected === 'function') {
          window.__STUDIO_HOOKED_SETSEL__ = true;
          const origSetSel = window.setSelected;
          window.setSelected = function () {
            const r = origSetSel.apply(this, arguments);
            if (window.slideOutWidget && window.slideOutWidget.enabled && typeof window.regUpdate === 'function') {
              window.regUpdate(window.slideOutWidget);
            }
            if (window.bmSlideOut && window.bmSlideOut.enabled && typeof window.regUpdate === 'function') {
              window.regUpdate(window.bmSlideOut);
            }
            return r;
          };
        }

        const redrawSidebars = redrawSidebarsGlobal;
        const runAmbientFade = runAmbientFadeGlobal;

        const openSelectedChannelEditTab = (tabKey) => {
          if (!window.editWidget || typeof window.setMode !== 'function' || !window.E_MODE) return;
          if (!window.selectedStrip && Array.isArray(window.inStrips) && window.inStrips[0] && typeof window.setSelected === 'function') {
            window.setSelected(window.inStrips[0].id);
          }
          const st = window.selectedStrip;
          if (!st) return;
          const EM = window.editWidget.E_MODE;
          const ET = window.E_STRIP_TYPE || {};
          if (tabKey === 'gate' && st.type === ET.MASTER) {
            showToast('GATE não disponível no MASTER', 'warn', 1400);
            return;
          }
          let target = EM.eqch;
          if (tabKey === 'eq') {
            if (st.type === ET.MASTER) target = EM.eqm;
            else if (st.type === ET.AUX) target = EM.eqaux;
            else target = EM.eqch;
          } else if (tabKey === 'gate') {
            target = EM.gate;
          } else if (tabKey === 'comp') {
            target = EM.dyn;
          } else if (tabKey === 'aux') {
            if (st.type === ET.SUB || st.type === ET.AUX) target = EM.mtx;
            else target = EM.aux;
          }
          window.setMode(window.E_MODE.EDIT);
          if (typeof window.editWidget.upd === 'function') window.editWidget.upd();
          const btn = window.editWidget.buttons && window.editWidget.buttons[target];
          if (btn && btn.enabled) {
            window.editWidget.setMode(target);
          } else {
            showToast(`${tabKey.toUpperCase()} não disponível para ${st.getName ? st.getName() : 'este canal'}`, 'warn', 1500);
          }
        };

        // Cria os novos botões nativos da barra lateral uma única vez
        if (!so.__STUDIO_EXTRA_BTNS_CREATED__) {
          so.__STUDIO_EXTRA_BTNS_CREATED__ = true;

          // 1) DIM PA (usa o m.dim nativo da Ui24R — abaixa o PA sem mexer no fader!)
          so.stDimPa = new window.CheckBox(so);
          so.stDimPa.setImages(window.res.SO_M_BTN_OFF, window.res.SO_M_BTN_BLU);
          so.stDimPa.text = 'DIM PA';
          so.stDimPa.textColor = '#7ee3ff';
          so.stDimPa.textParam.font = '11pt open_sans_condensedbold';
          so.stDimPa.textParam.offsetY = -3;
          so.stDimPa.regKey('m.dim');
          so.stDimPa.getState = function () {
            this.state = window.getValue && window.getValue('m.dim') ? 1 : 0;
          };
          so.stDimPa.onToggleUp = function () {
            if (typeof window.setValue === 'function') window.setValue('m.dim', 1);
            if (window.masterWidget && typeof window.regUpdate === 'function') window.regUpdate(window.masterWidget);
            showToast('DIM PA ATIVADO (volume reduzido sem mexer no fader)', 'info', 1600);
          };
          so.stDimPa.onToggleDown = function () {
            if (typeof window.setValue === 'function') window.setValue('m.dim', 0);
            if (window.masterWidget && typeof window.regUpdate === 'function') window.regUpdate(window.masterWidget);
            showToast('DIM PA DESATIVADO (volume normal)', 'success', 1400);
          };

          // 2) REC 2-Track (Gravação no Pendrive nativa da Ui24R!)
          so.stRec2Trk = new window.CheckBox(so);
          so.stRec2Trk.setImages(window.res.SO_M_BTN_OFF, window.res.SO_M_BTN_RED);
          so.stRec2Trk.text = '● REC';
          so.stRec2Trk.textColor = '#ff7070';
          so.stRec2Trk.textParam.font = '11pt open_sans_condensedbold';
          so.stRec2Trk.textParam.offsetY = -3;
          so.stRec2Trk.regKey('var.isRecording');
          so.stRec2Trk.regKey('var.present');
          so.stRec2Trk.regKey('var.recBusy');
          so.stRec2Trk.getState = function () {
            const present = window.getValue ? Number(window.getValue('var.present') || 0) : 0;
            const busy = window.getValue ? Number(window.getValue('var.recBusy') || 0) : 0;
            const isRec = window.getValue ? Number(window.getValue('var.isRecording') || 0) : 0;
            this.state = isRec ? 1 : 0;
            this.disabled = present === 0 || busy > 0.5;
            this.text = isRec ? '■ PARAR' : '● REC';
            this.textColor = isRec ? '#ffffff' : (this.disabled ? '#777' : '#ff7070');
          };
          so.stRec2Trk.onToggle = function () {
            if (typeof window.toggleRec === 'function') window.toggleRec();
            setTimeout(() => {
              redrawSidebars();
              syncPortraitDeck(true);
            }, 90);
          };

          // 3) BAIXAR SOM (Fade suave de Som Ambiente SEM mutar)
          so.stAmbDim = new window.CheckBox(so);
          so.stAmbDim.setImages(window.res.SO_M_BTN_OFF, window.res.SO_M_BTN_TUR);
          so.stAmbDim.text = 'BAIXAR SOM';
          so.stAmbDim.textColor = '#ffd54f';
          so.stAmbDim.textParam.font = '10pt open_sans_condensedbold';
          so.stAmbDim.textParam.offsetY = -3;
          so.stAmbDim.getState = function () {
            this.state = S.ambientRuntime.mode === 'dim' ? 1 : 0;
          };
          so.stAmbDim.onToggleUp = function () { runAmbientFade('dim'); };
          so.stAmbDim.onToggleDown = function () { runAmbientFade('normal'); };

          // 4) MUTE SUAVE (Fade suave de Som Ambiente até mutar / sobe ao desmutar)
          so.stAmbMute = new window.CheckBox(so);
          so.stAmbMute.setImages(window.res.SO_M_BTN_OFF, window.res.SO_M_BTN_RED);
          so.stAmbMute.text = 'MUTE SUAVE';
          so.stAmbMute.textColor = '#ef9a9a';
          so.stAmbMute.textParam.font = '10pt open_sans_condensedbold';
          so.stAmbMute.textParam.offsetY = -3;
          so.stAmbMute.getState = function () {
            this.state = S.ambientRuntime.mode === 'muted' ? 1 : 0;
          };
          so.stAmbMute.onToggleUp = function () { runAmbientFade('muted'); };
          so.stAmbMute.onToggleDown = function () { runAmbientFade('normal'); };

          // 5) 4 Atalhos Diretos do Canal Selecionado (EQ, GATE, COMP, AUX)
          const shortcutSpecs = [
            { key: 'eq', label: 'EQ', accent: '#ef5350' },
            { key: 'gate', label: 'GATE', accent: '#66bb6a' },
            { key: 'comp', label: 'COMP', accent: '#4fc3f7' },
            { key: 'aux', label: 'AUX', accent: '#ffd54f' }
          ];
          so.stChBtns = shortcutSpecs.map((spec) => {
            const b = new window.Button(so);
            b.w = 45;
            b.h = 30;
            b.spec = spec;
            b.onPress = function () {
              releaseCanvasPointer();
              openSelectedChannelEditTab(spec.key);
            };
            b.paint = function () {
              if (!this.enabled || !this.visible || !window.ctx) return;
              const ctx = window.ctx;
              const st = window.selectedStrip;
              const ET = window.E_STRIP_TYPE || {};
              const isMaster = st && st.type === ET.MASTER;
              const disabledBtn = (spec.key === 'gate' && isMaster);
              const lbl = (spec.key === 'aux' && st && (st.type === ET.SUB || st.type === ET.AUX)) ? 'MTX' : spec.label;

              ctx.save();
              const r = 4;
              const w = this.w;
              const h = this.h;
              ctx.beginPath();
              ctx.moveTo(r, 0);
              ctx.lineTo(w - r, 0);
              ctx.quadraticCurveTo(w, 0, w, r);
              ctx.lineTo(w, h - r);
              ctx.quadraticCurveTo(w, h, w - r, h);
              ctx.lineTo(r, h);
              ctx.quadraticCurveTo(0, h, 0, h - r);
              ctx.lineTo(0, r);
              ctx.quadraticCurveTo(0, 0, r, 0);
              ctx.closePath();

              const grad = ctx.createLinearGradient(0, 0, 0, h);
              if (this.pressed && !disabledBtn) {
                grad.addColorStop(0, '#444d5e');
                grad.addColorStop(1, '#262b36');
              } else {
                grad.addColorStop(0, '#3a414f');
                grad.addColorStop(1, '#1c2028');
              }
              ctx.fillStyle = grad;
              ctx.globalAlpha = disabledBtn ? 0.35 : 1;
              ctx.fill();

              // Faixa colorida sutil na parte inferior (identidade de cada aba EDIT)
              ctx.fillStyle = spec.accent;
              ctx.fillRect(2, h - 3, w - 4, 2);

              ctx.lineWidth = 1;
              ctx.strokeStyle = '#0d1016';
              ctx.stroke();

              ctx.font = 'bold 11px open_sans_condensedbold, sans-serif';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillStyle = '#000';
              ctx.fillText(lbl, w / 2, h / 2 + 0.5);
              ctx.fillStyle = spec.accent;
              ctx.fillText(lbl, w / 2, h / 2 - 0.5);
              ctx.restore();
            };
            return b;
          });

          // 5b) Botões COPIAR e COLAR do canal selecionado (ex: copiar JÚLIO -> colar em HIANKE escolhendo os parâmetros!)
          so.stChCopy = new window.Button(so);
          so.stChCopy.w = 94;
          so.stChCopy.h = 26;
          so.stChCopy.onPress = function () {
            releaseCanvasPointer();
            copySelectedChannelToBuffer();
          };
          so.stChCopy.paint = function () {
            if (!this.enabled || !this.visible || !window.ctx) return;
            const ctx = window.ctx;
            const cur = getCopyableStripInfo(window.selectedStrip);
            const isCopiedHere = Boolean(cur && S.copySource && S.copySource.id === cur.id);
            ctx.save();
            if (isCopiedHere) drawStudioDarkBtn(ctx, this.w, this.h, this.pressed, '#1d648c', '#12425e', '#3cb3e6');
            else drawStudioDarkBtn(ctx, this.w, this.h, this.pressed, '#3a414f', '#1c2028', '#0d1016');
            const lbl = isCopiedHere ? '✓ COPIADO' : 'COPIAR';
            ctx.font = 'bold 11px open_sans_condensedbold, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = '#000';
            ctx.fillText(lbl, this.w / 2, this.h / 2 + 1);
            ctx.fillStyle = isCopiedHere ? '#ffffff' : '#7ee3ff';
            ctx.fillText(lbl, this.w / 2, this.h / 2);
            ctx.restore();
          };

          so.stChPaste = new window.Button(so);
          so.stChPaste.w = 94;
          so.stChPaste.h = 26;
          so.stChPaste.onPress = function () {
            releaseCanvasPointer();
            openPasteChannelModal();
          };
          so.stChPaste.paint = function () {
            if (!this.enabled || !this.visible || !window.ctx) return;
            const ctx = window.ctx;
            const cur = getCopyableStripInfo(window.selectedStrip);
            const hasSrc = Boolean(S.copySource);
            const canPaste = Boolean(hasSrc && cur && cur.id !== S.copySource.id && cur.isAux === S.copySource.isAux);
            ctx.save();
            if (!hasSrc) ctx.globalAlpha = 0.45;
            if (canPaste) drawStudioDarkBtn(ctx, this.w, this.h, this.pressed, '#8a6b15', '#523e0a', '#e2b63b');
            else drawStudioDarkBtn(ctx, this.w, this.h, this.pressed, '#3a414f', '#1c2028', '#0d1016');
            let lbl = 'COLAR';
            if (hasSrc) {
              const nm = String(S.copySource.name || '').toUpperCase();
              lbl = nm.length > 7 ? `COLAR ${nm.slice(0, 6)}…` : `COLAR ${nm}`;
            }
            ctx.font = 'bold 10.5px open_sans_condensedbold, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = '#000';
            ctx.fillText(lbl, this.w / 2, this.h / 2 + 1);
            ctx.fillStyle = canPaste ? '#fff6d6' : '#cfd5df';
            ctx.fillText(lbl, this.w / 2, this.h / 2);
            ctx.restore();
          };

          // 6) Microfone VIP Fixo — 2 linhas 100% INDEPENDENTES: linha PA e linha LIVE!
          const isVipPaMuted = isVipPaMutedGlobal;
          const isVipLiveMuted = isVipLiveMutedGlobal;
          const toggleVipPaMute = toggleVipPaMuteGlobal;
          const stepVipPa = stepVipPaGlobal;
          const toggleVipLiveMute = toggleVipLiveMuteGlobal;
          const stepVipLive = stepVipLiveGlobal;

          const drawStudioDarkBtn = (ctx, w, h, pressed, topC, botC, borderC) => {
            const r = 4;
            ctx.beginPath();
            ctx.moveTo(r, 0);
            ctx.lineTo(w - r, 0);
            ctx.quadraticCurveTo(w, 0, w, r);
            ctx.lineTo(w, h - r);
            ctx.quadraticCurveTo(w, h, w - r, h);
            ctx.lineTo(r, h);
            ctx.quadraticCurveTo(0, h, 0, h - r);
            ctx.lineTo(0, r);
            ctx.quadraticCurveTo(0, 0, r, 0);
            ctx.closePath();
            const g = ctx.createLinearGradient(0, 0, 0, h);
            g.addColorStop(0, pressed ? botC : topC);
            g.addColorStop(1, botC);
            ctx.fillStyle = g;
            ctx.fill();
            ctx.lineWidth = 1;
            ctx.strokeStyle = borderC;
            ctx.stroke();
          };

          const makeVipStepBtn = (dir, onClickFn, txtColor) => {
            const b = new window.Button(so);
            b.w = 50;
            b.h = 32;
            b.onPress = onClickFn;
            b.paint = function () {
              if (!this.enabled || !this.visible || !window.ctx) return;
              const ctx = window.ctx;
              ctx.save();
              drawStudioDarkBtn(ctx, this.w, this.h, this.pressed, '#3c4352', '#1d212a', '#101318');
              const stp = Number((S.vipMic && S.vipMic.stepDb) || 2);
              const lbl = dir < 0 ? `−${stp} dB` : `+${stp} dB`;
              ctx.font = 'bold 11px open_sans_condensedbold, sans-serif';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillStyle = '#000';
              ctx.fillText(lbl, this.w / 2, this.h / 2 + 1);
              ctx.fillStyle = txtColor;
              ctx.fillText(lbl, this.w / 2, this.h / 2);
              ctx.restore();
            };
            return b;
          };

          // Linha PA do VIP
          so.stVipPaMinus = makeVipStepBtn(-1, () => stepVipPa(-1), '#ffd54f');
          so.stVipPaMute = new window.Button(so);
          so.stVipPaMute.w = 84;
          so.stVipPaMute.h = 32;
          so.stVipPaMute.onPress = toggleVipPaMute;
          so.stVipPaMute.paint = function () {
            if (!this.enabled || !this.visible || !window.ctx) return;
            const ctx = window.ctx;
            const muted = isVipPaMuted();
            ctx.save();
            if (muted) drawStudioDarkBtn(ctx, this.w, this.h, this.pressed, '#b72828', '#6e1414', '#ef5350');
            else drawStudioDarkBtn(ctx, this.w, this.h, this.pressed, '#246636', '#143d1f', '#4caf50');
            ctx.font = 'bold 12px open_sans_condensedbold, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            const lbl = muted ? 'PA MUTADO' : 'PA ABERTO';
            ctx.fillStyle = '#000';
            ctx.fillText(lbl, this.w / 2, this.h / 2 + 1);
            ctx.fillStyle = '#ffffff';
            ctx.fillText(lbl, this.w / 2, this.h / 2);
            ctx.restore();
          };
          so.stVipPaPlus = makeVipStepBtn(1, () => stepVipPa(1), '#7ee3ff');

          // Linha LIVE do VIP
          so.stVipLiveMinus = makeVipStepBtn(-1, () => stepVipLive(-1), '#ffd54f');
          so.stVipLiveMute = new window.Button(so);
          so.stVipLiveMute.w = 84;
          so.stVipLiveMute.h = 32;
          so.stVipLiveMute.onPress = toggleVipLiveMute;
          so.stVipLiveMute.paint = function () {
            if (!this.enabled || !this.visible || !window.ctx) return;
            const ctx = window.ctx;
            const muted = isVipLiveMuted();
            ctx.save();
            if (muted) drawStudioDarkBtn(ctx, this.w, this.h, this.pressed, '#b72828', '#6e1414', '#ef5350');
            else drawStudioDarkBtn(ctx, this.w, this.h, this.pressed, '#8a6b15', '#523e0a', '#e2b63b');
            ctx.font = 'bold 12px open_sans_condensedbold, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            const lbl = muted ? 'LIVE MUT.' : 'LIVE ABERTO';
            ctx.fillStyle = '#000';
            ctx.fillText(lbl, this.w / 2, this.h / 2 + 1);
            ctx.fillStyle = muted ? '#ffffff' : '#fff6d6';
            ctx.fillText(lbl, this.w / 2, this.h / 2);
            ctx.restore();
          };
          so.stVipLivePlus = makeVipStepBtn(1, () => stepVipLive(1), '#7ee3ff');
          syncVipSidebarKeys(so);
        }

        const applyCleanSidebarLayout = () => {
          const isBig = Boolean(window.settings && window.settings.bigD);
          const c = 16;

          // Sempre manter na aba principal (BANKS) e esconder as 3 abas do topo + botões de Player/Functions
          so.view = 0;
          [so.banks, so.player, so.funcs].forEach((tb) => {
            if (tb) { tb.hide(); tb.disabled = true; }
          });
          if (Array.isArray(so.PLAYER_B)) so.PLAYER_B.forEach((b) => b && b.hide());
          if (Array.isArray(so.FUNCS_B)) so.FUNCS_B.forEach((b) => b && b.hide());
          if (Array.isArray(so.BANKS_B)) so.BANKS_B.forEach((b) => b && b.show());
          if (so.eqdyn) { so.eqdyn.hide(); so.eqdyn.disabled = true; }
          if (so.info) { so.info.hide(); so.info.disabled = true; }

          // Cálculo matemático fechado: garante que TUDO (inclusive COPIAR/COLAR e a linha LIVE do PASTOR) caiba 100% no celular E respire bonito no PC!
          if (typeof so.calcGeometry === 'function') so.calcGeometry();
          const availH = so.h || (isBig ? 820 : 680);
          const hasUdp = Boolean(isBig && so.udp && so.udp.enabled);

          const minTotal = isBig ? (hasUdp ? 718 : 680) : 626;
          const t = Math.max(0, Math.min(1, (availH - minTotal) / 210));
          const tight = availH < minTotal;
          const innerGap = tight ? 1 : Math.round(2 + t * 4);  // 1..6px entre linhas dentro de um mesmo bloco
          const secGap = tight ? 14 : Math.round(16 + t * 10); // 14..26px para cabeçalhos com título
          const divGap = tight ? 6 : Math.round(8 + t * 9);    // 6..17px para divisórias sem título
          const chBtnH = tight ? 23 : Math.round(25 + t * 5);  // 23..30px
          const copyH = tight ? 23 : Math.round(24 + t * 5);   // 23..29px
          const vipH = tight ? 24 : Math.round(26 + t * 6);    // 24..32px

          so.__studioSecGap = secGap;
          so.__studioDivGap = divGap;

          let y = tight ? 4 : Math.round(6 + t * 6);

          // 1) Utilidades (PRESETS / SALVAR / DUCK / BACKUP — 2 linhas de 37px)
          const utilStep = (tight ? 35 : 37) + innerGap;
          if (so.bank_s) so.bank_s.setAnchors(41, y);
          if (so.bank_e) so.bank_e.setAnchors(null, y, 41);
          if (so.bank_l) so.bank_l.setAnchors(41, y + utilStep);
          if (so.bank_r) so.bank_r.setAnchors(null, y + utilStep, 41);
          y += utilStep + (tight ? 35 : 37);

          // 2) Em Big Desktop: EDITAR VIEW (somente GAIN e SENDS)
          if (isBig && so.gain && so.sends) {
            y += secGap;
            so.gain.setPos(c, y);
            so.sends.setPos(c + 104, y);
            y += 36;
            if (hasUdp && so.udp) {
              y += innerGap;
              so.udp.setPos(c, y);
              y += 36;
            }
          }

          // 3) GROUPS (6 View Groups + 6 Mute Groups)
          y += secGap;
          const rowStep = (tight ? 34 : 36) + innerGap;
          for (let f = 0; f < so.MGS.length; f++) {
            if (so.MGS[f]) so.MGS[f].setPos(c, y + rowStep * f);
            if (so.VGS[f]) so.VGS[f].setPos(c + 104, y + rowStep * f);
          }
          y += rowStep * so.MGS.length - innerGap;

          // 4) Bloco FX: FX MASTERS largo (192x36) em cima de MUTAR FX e TAP TEMPO
          y += divGap;
          if (window.res && window.res.SO_L_BTN_OFF && window.res.SO_L_BTN_TUR) {
            so.fx.setImages(window.res.SO_L_BTN_OFF, window.res.SO_L_BTN_TUR);
          }
          so.fx.setAnchors(c, y, null, null);
          so.fx.setPos(c, y);
          so.fx.text = (window.lang && window.lang.FX_MASTERS) || 'FX MASTERS';
          so.fx.textColor = '#76A8D6';
          if (so.fx.textParam) {
            so.fx.textParam.font = '12pt open_sans_condensedbold';
            so.fx.textParam.offsetX = 0;
            so.fx.textParam.offsetY = -3;
          }
          if (window.CheckBox && window.CheckBox.prototype && window.CheckBox.prototype.contains) {
            so.fx.contains = window.CheckBox.prototype.contains;
          }
          so.fx.onToggleUp = function () {
            if (window.mode !== window.E_MODE.MIX && window.mode !== window.E_MODE.BIG) {
              window.setMode(window.E_MODE.MIX);
            }
            if (window.mixerWidget) window.mixerWidget.showFxGroup();
          };
          so.fx.show();

          y += (tight ? 34 : 36) + innerGap;
          if (so.mutefx) so.mutefx.setPos(c, y);
          if (so.tap) {
            so.tap.setAnchors(null, y, c);
            so.tap.y = y;
          }
          y += (tight ? 34 : 36);

          // 5) Bloco Controles: DIM PA + REC / BAIXAR SOM + MUTE SUAVE
          y += divGap;
          so.__studioCtrlY = y;
          if (so.stDimPa) { so.stDimPa.setPos(c, y); so.stDimPa.show(); }
          if (so.stRec2Trk) { so.stRec2Trk.setPos(c + 104, y); so.stRec2Trk.show(); }
          y += (tight ? 34 : 36) + innerGap;
          if (so.stAmbDim) { so.stAmbDim.setPos(c, y); so.stAmbDim.show(); }
          if (so.stAmbMute) { so.stAmbMute.setPos(c + 104, y); so.stAmbMute.show(); }
          y += (tight ? 34 : 36);

          // 6) Atalhos do Canal Selecionado (EQ, GATE, COMP, AUX + COPIAR / COLAR)
          y += secGap;
          so.__studioChBtnsY = y;
          if (Array.isArray(so.stChBtns)) {
            so.stChBtns.forEach((b, idx) => {
              b.setPos(c + idx * 49, y);
              b.setSize(45, chBtnH);
              b.show();
            });
          }
          y += chBtnH + innerGap;
          if (so.stChCopy) { so.stChCopy.setPos(c, y); so.stChCopy.setSize(94, copyH); so.stChCopy.show(); }
          if (so.stChPaste) { so.stChPaste.setPos(c + 98, y); so.stChPaste.setSize(94, copyH); so.stChPaste.show(); }
          y += copyH;

          // 7) Microfone VIP Fixo — 2 linhas 100% independentes: Linha 1 = PA | Linha 2 = LIVE
          y += secGap;
          so.__studioVipY = y;
          if (so.stVipPaMinus) { so.stVipPaMinus.setPos(c, y); so.stVipPaMinus.setSize(50, vipH); so.stVipPaMinus.show(); }
          if (so.stVipPaMute) { so.stVipPaMute.setPos(c + 54, y); so.stVipPaMute.setSize(84, vipH); so.stVipPaMute.show(); }
          if (so.stVipPaPlus) { so.stVipPaPlus.setPos(c + 142, y); so.stVipPaPlus.setSize(50, vipH); so.stVipPaPlus.show(); }
          y += vipH + innerGap;

          if (so.stVipLiveMinus) { so.stVipLiveMinus.setPos(c, y); so.stVipLiveMinus.setSize(50, vipH); so.stVipLiveMinus.show(); }
          if (so.stVipLiveMute) { so.stVipLiveMute.setPos(c + 54, y); so.stVipLiveMute.setSize(84, vipH); so.stVipLiveMute.show(); }
          if (so.stVipLivePlus) { so.stVipLivePlus.setPos(c + 142, y); so.stVipLivePlus.setSize(50, vipH); so.stVipLivePlus.show(); }

          // Esconde LIMPAR SOLOS, LIMPAR MUTES e o bloco MASTERS inferior (SUB, AUX, VCA, HOME, INPUTS)
          [so.clearsolo, so.clearmute, so.sub, so.aux, so.vca, so.home, so.inp].forEach((w) => {
            if (w) { w.hide(); w.disabled = true; }
          });

          so.__studioLastLayoutH = availH;
          if (typeof so.updateGeometry === 'function') so.updateGeometry();
          so.cachedStripHeight = -1;
          if (typeof so.cachePaint === 'function') so.cachePaint();
          if (typeof window.regUpdate === 'function') window.regUpdate(so);
        };

        // Impede alternar para PLAYER/FUNCTIONS
        so.setView = function () {
          this.view = 0;
          if (Array.isArray(this.PLAYER_B)) this.PLAYER_B.forEach((b) => b && b.hide());
          if (Array.isArray(this.FUNCS_B)) this.FUNCS_B.forEach((b) => b && b.hide());
          if (Array.isArray(this.BANKS_B)) this.BANKS_B.forEach((b) => b && b.show());
          if (typeof window.regUpdate === 'function') window.regUpdate(this);
        };
        so.nextMode = function () {};

        // Atualiza paint() da barra lateral (sem relógio aqui, pois foi para a barra superior!)
        so.paint = function () {
          if (this.__studioLastLayoutH && this.h && Math.abs(this.__studioLastLayoutH - this.h) > 8) {
            applyCleanSidebarLayout();
          }
          if (this.cachedStripHeight !== this.h) this.cachePaint();
          if (this.cachedStrip) window.ctx.drawImage(this.cachedStrip, 0, 0, this.w, this.h);
          const hdrOff = Math.max(9, Math.round((this.__studioSecGap || 20) * 0.52));
          if (window.settings && window.settings.bigD && this.gain) {
            this.drawHeader((window.lang && window.lang.EDIT_VIEW) || 'EDITAR VIEW', this.gain.y - hdrOff, window.ctx);
          }

          const ctx = window.ctx;
          if (ctx) {
            // Cabeçalho dinâmico com o nome do canal selecionado acima dos atalhos EQ/GATE/COMP/AUX
            if (this.__studioChBtnsY) {
              const st = window.selectedStrip;
              let chTitle = st && typeof st.getName === 'function' ? String(st.getName() || '').trim() : 'CANAL';
              if (!chTitle) chTitle = 'CANAL';
              if (chTitle.length > 14) chTitle = chTitle.slice(0, 13) + '…';
              this.drawHeader(chTitle.toUpperCase(), this.__studioChBtnsY - hdrOff, ctx);
            }

            // Cabeçalho dinâmico com o nome do Microfone VIP Fixo (PA + Live)
            if (this.__studioVipY) {
              const vipCh = (S.vipMic && S.vipMic.channel) || 'i.8';
              let vipNm = window.getValue && window.getValue(vipCh + '.name');
              vipNm = vipNm && String(vipNm).trim() ? String(vipNm).trim() : vipCh.toUpperCase();
              if (vipNm.length > 14) vipNm = vipNm.slice(0, 13) + '…';
              this.drawHeader(vipNm.toUpperCase(), this.__studioVipY - hdrOff, ctx);
            }
          }
        };

        // Atualiza cachePaint para alinhar todas as divisórias e remover o título órfão "MASTERS"
        so.cachePaint = function () {
          if (!this.w || !this.h) return;
          if (this.cachedStrip != null) delete this.cachedStrip;
          this.cachedStrip = document.createElement('canvas');
          const a = this.cachedStrip.getContext('2d');
          if (window.isRetina) {
            this.cachedStrip.width = 2 * this.w;
            this.cachedStrip.height = 2 * this.h;
            a.scale(2, 2);
          } else {
            this.cachedStrip.width = this.w;
            this.cachedStrip.height = this.h;
          }
          a.fillStyle = '#2353A2';
          a.fillRect(0, 0, this.w, this.h);
          if (window.res && window.res.SO2_TILE) window.fillVertPatternCtx(window.res.SO2_TILE, this.h, a);
          if (window.res && window.res.SO2_BOTTOM && window.res.soBottom) window.drawImageCtx(window.res.SO2_BOTTOM, 0, this.h - window.res.soBottom.h(), a);
          if (window.res && window.res.SO2_TOP) window.drawImageCtx(window.res.SO2_TOP, 0, 0, a);
          a.fillStyle = '#010101';
          a.fillRect(0, this.h - 1, this.w, 1);

          const hdrOff = Math.max(9, Math.round((this.__studioSecGap || 20) * 0.52));
          const divOff = Math.max(5, Math.round((this.__studioDivGap || 12) * 0.52));
          if (this.MGS && this.MGS[0]) this.drawHeader((window.lang && window.lang.GROUPS) || 'GROUPS', this.MGS[0].y - hdrOff, a);
          if (this.fx && this.fx.y) this.drawHeader('', this.fx.y - divOff, a);
          if (this.__studioCtrlY) this.drawHeader('', this.__studioCtrlY - divOff, a);
          this.cachedStripHeight = this.h;
        };

        const origOnShow = so.onShow ? so.onShow.bind(so) : null;
        so.onShow = function () {
          if (origOnShow) origOnShow();
          applyCleanSidebarLayout();
        };

        applyCleanSidebarLayout();
      }
      if (typeof window.regUpdate === 'function') window.regUpdate(so);
    };
    patchSo(window.slideOutWidget);
    patchSo(window.bmSlideOut);
  }

  // ==================== MODAL DE QR CODE OFFLINE PARA PERFIS ====================
  let qrLoadPromise = null;
  function ensureQrLibrary() {
    if (window.__STUDIO_QR__) return Promise.resolve(window.__STUDIO_QR__);
    if (qrLoadPromise) return qrLoadPromise;
    qrLoadPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = '/studio/qrcode.js?v=' + Date.now();
      s.onload = () => {
        if (window.__STUDIO_QR__) resolve(window.__STUDIO_QR__);
        else { qrLoadPromise = null; reject(new Error('QR não carregou')); }
      };
      s.onerror = () => { qrLoadPromise = null; reject(new Error('Falha ao carregar qrcode.js')); };
      document.head.appendChild(s);
    });
    return qrLoadPromise;
  }

  function openProfileQrModal(profileObj) {
    releaseCanvasPointer();
    const backdrop = document.getElementById('st-qr-backdrop');
    const modal = document.getElementById('st-qr-modal');
    if (!backdrop || !modal || !profileObj) return;

    const validLanIps = (S.network.ips || []).filter((ip) => !ip.startsWith('169.254.'));
    const preferredIp = validLanIps.find((ip) => ip.startsWith('192.168.')) || validLanIps[0];
    const baseLan = preferredIp
      ? `http://${preferredIp}:${S.network.port}/mixer.html`
      : `${location.origin}/mixer.html`;
    const localUrl = `${baseLan}?profile=${encodeURIComponent(profileObj.id)}`;
    const hasRemote = Boolean(S.remote && S.remote.status === 'running' && S.remote.url && S.remote.url.startsWith('https://'));
    const remoteUrl = hasRemote ? `${S.remote.url}/mixer.html?profile=${encodeURIComponent(profileObj.id)}` : null;

    let useRemote = false;

    const drawQr = () => {
      const targetUrl = (useRemote && remoteUrl) ? remoteUrl : localUrl;
      modal.innerHTML = `
        <div class="st-tap-header">
          <div style="text-align:left">
            <div class="st-chmenu-badge">ESCANEIE COM A CÂMERA</div>
            <div style="font-size:20px;color:${safeColor(profileObj.color, '#7ee3ff')};text-transform:uppercase">${escapeHtml(profileObj.name)}</div>
          </div>
          <button type="button" class="ui-btn sm on-red" id="st-qr-x">✕</button>
        </div>

        ${hasRemote ? `
          <div class="ui-row" style="justify-content:center;margin-top:8px">
            <button type="button" class="ui-btn sm ${!useRemote ? 'on-blue' : ''}" id="st-qr-lan">WI-FI LOCAL</button>
            <button type="button" class="ui-btn sm ${useRemote ? 'on-green' : ''}" id="st-qr-rem">LINK REMOTO (HTTPS)</button>
          </div>
        ` : ''}

        <div class="st-qr-box"><canvas id="st-qr-canvas" width="250" height="250"></canvas></div>
        <div class="st-qr-url">${escapeHtml(targetUrl)}</div>

        <div class="ui-row" style="justify-content:center;margin-bottom:0">
          <button type="button" class="ui-btn sm on-green" id="st-qr-copy">COPIAR LINK</button>
          <button type="button" class="ui-btn sm" id="st-qr-close">FECHAR</button>
        </div>
      `;

      const cv = document.getElementById('st-qr-canvas');
      if (cv) {
        ensureQrLibrary()
          .then((qr) => qr.renderToCanvas(cv, targetUrl, 250))
          .catch((err) => showToast('Erro ao gerar QR: ' + err.message, 'error'));
      }

      const close = () => { backdrop.classList.remove('open'); releaseCanvasPointer(); };
      document.getElementById('st-qr-x').onclick = close;
      document.getElementById('st-qr-close').onclick = close;
      backdrop.onclick = (e) => { if (e.target === backdrop) close(); };
      document.getElementById('st-qr-copy').onclick = () => copyTextToClipboard(targetUrl, 'Link copiado!');
      const bLan = document.getElementById('st-qr-lan');
      const bRem = document.getElementById('st-qr-rem');
      if (bLan) bLan.onclick = () => { useRemote = false; drawQr(); };
      if (bRem) bRem.onclick = () => { useRemote = true; drawQr(); };
    };

    backdrop.classList.add('open');
    drawQr();
  }

  // ==================== MODAL GRANDE DE OPÇÕES DO CANAL ====================
  function translateChannelMenuItem(text) {
    if (!text) return { label: '', cls: '' };
    const t = String(text).toUpperCase();
    if (t.includes('PRESET')) return { label: 'PRESETS DO CANAL', cls: 'accent' };
    if (t === 'RENAME' || t === 'RENOMEAR') return { label: 'RENOMEAR', cls: '' };
    if (t.includes('COPY') || t.includes('COPIAR')) return { label: 'COPIAR AJUSTES', cls: '' };
    if (t.includes('PASTE') || t.includes('COLAR')) return { label: 'COLAR AJUSTES', cls: 'accent' };
    if (t.includes('RESET')) return { label: 'RESETAR CANAL', cls: 'danger' };
    if (t === 'COLOR' || t === 'COR DO CANAL') return { label: 'COR DO CANAL', cls: '' };
    if (t === 'ASSIGN ME') return { label: 'MARCAR COMO "MEU"', cls: '' };
    if (t === 'UNASSIGN ME') return { label: 'DESMARCAR "MEU"', cls: '' };
    if (t === 'SHOW ALL CHANNELS') return { label: 'MOSTRAR TODOS OS CANAIS', cls: '' };
    if (t === 'HIDE CHANNEL') return { label: 'OCULTAR CANAL', cls: '' };
    if (t === 'STEREO LINK') return { label: 'LIGAR ESTÉREO', cls: '' };
    if (t === 'DISABLE STEREO LINK') return { label: 'DESLIGAR ESTÉREO', cls: '' };
    return { label: text, cls: '' };
  }

  function describeStripTag(strip) {
    if (!strip) return 'CANAL';
    const E = window.E_STRIP_TYPE || {};
    const num = strip.subId !== undefined ? strip.subId + 1 : '';
    if (strip.type === E.IN) return `ENTRADA · CH ${num}`;
    if (strip.type === E.AUX) return `AUX · AUX ${num}`;
    if (strip.type === E.SUB) return `SUBGRUPO · SUB ${num}`;
    if (strip.type === E.FX) return `EFEITO · FX ${num}`;
    if (strip.type === E.VCA) return `GRUPO VCA · VCA ${num}`;
    if (strip.type === E.LINEIN) return `LINE IN · ${num === 1 ? 'L' : 'R'}`;
    if (strip.type === E.MEDIA) return `PLAYER · ${num === 1 ? 'L' : 'R'}`;
    if (strip.type === E.MASTER) return 'SAÍDA PRINCIPAL · MASTER';
    return 'CANAL';
  }

  function openBigChannelMenu(menuInstance) {
    releaseCanvasPointer();
    const backdrop = document.getElementById('st-chmenu-backdrop');
    const modal = document.getElementById('st-chmenu-modal');
    if (!backdrop || !modal || !menuInstance) return;

    const target = menuInstance.target;
    const chName = (target && typeof target.getName === 'function' ? target.getName() : menuInstance.title) || 'CANAL';
    const chColor = getRealUserChannelColor(target) || '#e2c94b';
    const chTag = describeStripTag(target);
    const items = Array.isArray(menuInstance.items) ? menuInstance.items : [];

    modal.style.setProperty('--ch-color', chColor);
    modal.innerHTML = `
      <div class="st-chmenu-head">
        <div>
          <div class="st-chmenu-badge">${escapeHtml(chTag)}</div>
          <div class="st-chmenu-name">${escapeHtml(chName)}</div>
        </div>
        <button type="button" class="ui-btn sm on-red" id="st-chmenu-x">✕</button>
      </div>
      <div class="st-chmenu-list">
        ${items.map((raw, i) => {
          const info = translateChannelMenuItem(raw);
          return `<button type="button" class="st-chmenu-item ${info.cls}" data-chm-idx="${i}">${escapeHtml(info.label)}</button>`;
        }).join('')}
      </div>
      <div class="st-chmenu-foot">
        <button type="button" class="ui-btn" id="st-chmenu-cancel" style="width:100%">FECHAR</button>
      </div>
    `;

    backdrop.classList.add('open');

    const closeMenu = () => {
      backdrop.classList.remove('open');
      if (typeof window.clearModals === 'function') window.clearModals();
      releaseCanvasPointer();
    };
    document.getElementById('st-chmenu-x').onclick = closeMenu;
    document.getElementById('st-chmenu-cancel').onclick = closeMenu;
    backdrop.onclick = (e) => { if (e.target === backdrop) closeMenu(); };

    modal.querySelectorAll('[data-chm-idx]').forEach((btn) => {
      btn.onclick = () => {
        const idx = Number(btn.getAttribute('data-chm-idx'));
        const originalItem = items[idx];
        backdrop.classList.remove('open');
        releaseCanvasPointer();
        menuInstance.selected = idx;
        if (typeof menuInstance.doFunc === 'function') menuInstance.doFunc(originalItem);
      };
    });
  }

  function patchBigChannelMenu() {
    if (window.__STUDIO_PATCHED_STRIPMENU__ || !window.STRIPMENU) return;
    window.__STUDIO_PATCHED_STRIPMENU__ = true;
    const proto = window.STRIPMENU.prototype;
    const origInit = proto.initialize;
    proto.initialize = function () {
      origInit.apply(this, arguments);
      this.paint = function () {};
      this.onDown = function () {};
      this.onUp = function () {};
      this.ignoreEvents = true;
      const self = this;
      setTimeout(() => openBigChannelMenu(self), 10);
    };
  }

  // ==================== VIEW GROUPS ORDENADOS NO FX SENDS (IGUAL AO MIX E AUX SENDS!) ====================
  function patchFxSendsViewGroups() {
    if (window.__STUDIO_PATCHED_FX_VG__ || !window.fxSendsWidget || !window.fxSendsWidget.page) return;
    window.__STUDIO_PATCHED_FX_VG__ = true;

    const fxWidget = window.fxSendsWidget;
    const fxPage = fxWidget.page;

    fxPage.arrangeStrips = function () {
      const stw = this.stw = (window.measures && window.measures.mixerStripWidth) || 112;
      const strips = this.strips || [];
      const hasVg = typeof window.activeViewGroup === 'number' &&
        window.activeViewGroup >= 0 &&
        window.activeViewGroup < 10 &&
        Array.isArray(window.inView) &&
        window.inView.length > 0;

      if (hasVg && typeof window.checkOrderedVG === 'function') {
        try { window.checkOrderedVG(); } catch {}
      }

      const byId = {};
      for (let i = 0; i < strips.length; i++) byId[strips[i].id] = strips[i];

      const orderedIds = [];
      if (hasVg) {
        for (let i = 0; i < window.inView.length; i++) {
          const id = window.inView[i];
          if (byId[id] && orderedIds.indexOf(id) === -1) orderedIds.push(id);
        }
      }

      if (hasVg && orderedIds.length > 0) {
        this.__studioOrderedIds = orderedIds;
        for (let i = 0; i < strips.length; i++) {
          const s = strips[i];
          const pos = orderedIds.indexOf(s.id);
          if (pos !== -1) {
            s.enabled = true;
            s.x = pos * stw;
            s.firstInGroup = true;
            s.lastInGroup = true;
          } else {
            s.enabled = false;
          }
        }
        this.vis = orderedIds.length;
        this.realWidth = orderedIds.length * stw;
      } else {
        this.__studioOrderedIds = null;
        let lastColor = null;
        let prev = null;
        for (let i = 0; i < strips.length; i++) {
          const s = strips[i];
          s.enabled = true;
          s.x = i * stw;
          if (lastColor !== s.color) {
            s.firstInGroup = true;
            s.lastInGroup = false;
            if (prev) prev.lastInGroup = true;
            lastColor = s.color;
          } else {
            s.firstInGroup = false;
            s.lastInGroup = false;
          }
          prev = s;
        }
        if (prev) prev.lastInGroup = true;
        this.vis = strips.length;
        this.realWidth = strips.length * stw;
      }

      const maxOff = Math.max(0, this.realWidth - this.w);
      if (this.offsetX > maxOff) this.offsetXold = this.offsetX = maxOff;
    };

    fxPage.setOffset = function (a) {
      const stw = this.stw || (window.measures && window.measures.mixerStripWidth) || 112;
      const count = typeof this.vis === 'number' ? this.vis : this.strips.length;
      this.offsetX = a;
      if (this.offsetX < 0) this.offsetX = 0;
      const maxOff = Math.max(0, count * stw - this.w);
      if (this.offsetX > maxOff) this.offsetX = maxOff;
      this.offsetXold = this.offsetX;
      if (typeof window.regUpdate === 'function') window.regUpdate(this);
    };

    fxPage.calcGeometry = function () {
      this.w = this.parent.w - this.x;
      this.h = this.parent.h - this.y;
      this.setOffset(this.offsetX);
    };

    fxPage.paint = function () {
      const ctx = window.ctx;
      const stw = this.stw || (window.measures && window.measures.mixerStripWidth) || 112;
      const count = typeof this.vis === 'number' ? this.vis : this.strips.length;
      ctx.fillStyle = window.color.eqBg;
      ctx.fillRect(this.offsetX, 0, this.w, this.h);
      if (count * stw < this.w && window.res && window.res.blStripTile) {
        for (let a = count * stw; a < this.w; a += stw) {
          window.fillVertPattern(window.res.blStripTile, this.h, a);
          window.drawImage(window.res.blStripBottom, a, this.h - window.res.blStripBottom.h());
          window.drawImage(window.res.blStripTop, a, 0);
        }
      }
    };

    // Sincroniza os nomes na barra inferior (BottomWidget2) com a ordem exata do View Group no FX SENDS!
    if (window.bottomWidget && typeof window.bottomWidget.upd === 'function' && !window.bottomWidget.__STUDIO_FX_VG_UPD__) {
      window.bottomWidget.__STUDIO_FX_VG_UPD__ = true;
      const bw = window.bottomWidget;
      const origUpd = bw.upd.bind(bw);
      bw.upd = function () {
        if (window.mode === window.E_MODE.FXSENDS) {
          fxPage.arrangeStrips();
        }
        origUpd();
        if (this.enabled && window.mode === window.E_MODE.FXSENDS && Array.isArray(fxPage.__studioOrderedIds) && fxPage.__studioOrderedIds.length > 0) {
          const ET = window.E_STRIP_TYPE || {};
          this.IDS = [];
          this.COLORS = [];
          this.ownColor = true;
          this.color = window.color.blue;
          for (let i = 0; i < fxPage.__studioOrderedIds.length; i++) {
            const id = fxPage.__studioOrderedIds[i];
            const st = window.allStrips && window.allStrips[id];
            if (!st) continue;
            this.IDS.push(id);
            if (st.type === ET.LINEIN) this.COLORS.push(window.color.LINEIN);
            else if (st.type === ET.MEDIA) this.COLORS.push(window.color.media);
            else if (st.type === ET.SUB) this.COLORS.push(window.color.sub);
            else this.COLORS.push(fxPage.color || window.color.blue);
          }
          this.calcContent();
          this.setOffset(Math.min(this.offsetX, this.maxOffset));
        }
      };
    }

    const refreshFxSendsIfActive = (resetScroll) => {
      fxPage.arrangeStrips();
      if (window.mode === window.E_MODE.FXSENDS) {
        if (window.bottomWidget) {
          window.bottomWidget.upd();
          if (resetScroll) window.bottomWidget.gotoStart();
          if (typeof window.regUpdate === 'function') window.regUpdate(window.bottomWidget);
        }
        if (typeof window.regUpdate === 'function') window.regUpdate(fxWidget);
      }
    };

    if (window.mixerWidget && !window.mixerWidget.__STUDIO_FX_VG_SYNC__) {
      window.mixerWidget.__STUDIO_FX_VG_SYNC__ = true;
      const origApplyVG = window.mixerWidget.applyVG.bind(window.mixerWidget);
      window.mixerWidget.applyVG = function () {
        const r = origApplyVG.apply(this, arguments);
        refreshFxSendsIfActive(true);
        return r;
      };
      const origShowAll = window.mixerWidget.showAll.bind(window.mixerWidget);
      window.mixerWidget.showAll = function () {
        const r = origShowAll.apply(this, arguments);
        refreshFxSendsIfActive(true);
        return r;
      };
    }

    if (typeof window.onVGupdate === 'function' && !window.__STUDIO_FX_VG_ONUPD__) {
      window.__STUDIO_FX_VG_ONUPD__ = true;
      const origOnVg = window.onVGupdate;
      window.onVGupdate = function () {
        const r = origOnVg.apply(this, arguments);
        refreshFxSendsIfActive(false);
        return r;
      };
    }

    fxPage.arrangeStrips();
  }

  // ==================== DESATIVA ATALHOS DE TECLADO NATIVOS (EVITA BACKSPACE/TECLAS TROCAREM DE TELA) ====================
  function patchDisableMixerKeyboard() {
    if (window.__STUDIO_DISABLED_KBD__ || typeof window.handleKey !== 'function') return;
    window.__STUDIO_DISABLED_KBD__ = true;
    window.handleKey = function () {};
  }

  // ==================== 2 CLIQUES NO FADER DO MASTER -> 0 dB & DESATIVA CLIQUE DUPLO NO MASTER AUX ====================
  function patchMasterDoubleClick() {
    if (!window.__STUDIO_PATCHED_MASTER_DBL__ && window.masterWidget && window.masterWidget.sl) {
      window.__STUDIO_PATCHED_MASTER_DBL__ = true;
      const sl = window.masterWidget.sl;
      const resetZero = function () {
        if (this.disabled || this.locked) return;
        if (typeof window.zeroDbPos === 'number') this.setValue(window.zeroDbPos);
      };
      sl.onDoubleKnob = resetZero;
      sl.onDouble = resetZero;
    }
    if (!window.__STUDIO_PATCHED_AUXOUT_DBL__ && window.auxoutWidget && window.auxoutWidget.sl) {
      window.__STUDIO_PATCHED_AUXOUT_DBL__ = true;
      window.auxoutWidget.sl.onDoubleKnob = function () {};
      window.auxoutWidget.sl.onDouble = function () {};
    }
  }

  // ==================== TRAVA INDEPENDENTE DE CADA MASTER AUX (BOTÃO NATIVO NA TELA DO AUX!) ====================
  function getLockedAuxes() {
    return Array.isArray(S.safety && S.safety.lockedAuxes) ? S.safety.lockedAuxes : [];
  }

  function isAuxLocked(auxIdx) {
    return getLockedAuxes().includes(Number(auxIdx));
  }

  function toggleAuxLockForIndex(auxIdx) {
    const idx = Number(auxIdx);
    if (!Number.isInteger(idx) || idx < 0 || idx > 9) return;
    const prevList = getLockedAuxes().slice();
    const list = prevList.slice();
    const pos = list.indexOf(idx);
    const nowLocked = pos === -1;
    if (nowLocked) list.push(idx);
    else list.splice(pos, 1);
    list.sort((a, b) => a - b);
    S.safety.lockedAuxes = list;
    syncAuxMasterLock();
    apiFetch('/api/settings', { method: 'POST', body: JSON.stringify({ safety: S.safety }) }).then(() => {
      const auxStrip = Array.isArray(window.auxStrips) ? window.auxStrips[idx] : null;
      const auxName = auxStrip && typeof auxStrip.getName === 'function' ? auxStrip.getName() : `AUX ${idx + 1}`;
      showToast(
        nowLocked ? `${auxName} (AUX ${idx + 1}): Master TRAVADO (segure 1s para mover)` : `${auxName} (AUX ${idx + 1}): Master DESTRAVADO`,
        nowLocked ? 'warn' : 'success',
        1800
      );
    }).catch(() => {
      S.safety.lockedAuxes = prevList;
      syncAuxMasterLock();
    });
  }

  function syncAuxMasterLock() {
    let changed = false;
    const applySl = (sl, locked) => {
      if (!sl) return;
      if (sl.__studioAuxLock !== locked) { sl.__studioAuxLock = locked; changed = true; }
      if (sl.locked !== locked) { sl.locked = locked; changed = true; }
    };
    if (window.auxoutWidget && window.auxoutWidget.sl) {
      const activeIdx = typeof window.auxoutWidget.idx === 'number'
        ? window.auxoutWidget.idx
        : (window.auxWidget && typeof window.auxWidget.mode === 'number' ? window.auxWidget.mode : 0);
      applySl(window.auxoutWidget.sl, isAuxLocked(activeIdx));
      if (window.auxoutWidget.lockBtn) {
        const shouldShow = !isMusicianOnlyProfile();
        if (Boolean(window.auxoutWidget.lockBtn.enabled) !== shouldShow) {
          if (shouldShow) window.auxoutWidget.lockBtn.show();
          else window.auxoutWidget.lockBtn.hide();
          changed = true;
        }
      }
    }
    if (Array.isArray(window.auxStrips)) {
      for (let i = 0; i < window.auxStrips.length; i++) {
        if (window.auxStrips[i] && window.auxStrips[i].sl) {
          applySl(window.auxStrips[i].sl, isAuxLocked(i));
        }
      }
    }
    if (changed) {
      if (window.auxoutWidget && typeof window.regUpdate === 'function') window.regUpdate(window.auxoutWidget);
      if (window.mixerWidget && typeof window.regUpdate === 'function') window.regUpdate(window.mixerWidget);
    }
  }

  function patchAuxMasterLock() {
    const hookAuxSlider = (sl, ownerWidget, getIdxFn) => {
      if (!sl || sl.__STUDIO_AUXLOCK_PATCHED__) return;
      sl.__STUDIO_AUXLOCK_PATCHED__ = true;
      sl.__studioAuxLock = isAuxLocked(getIdxFn());
      sl.locked = sl.__studioAuxLock;

      const origDown = sl.onDown.bind(sl);
      const origUp = sl.onUp.bind(sl);
      const origWheel = sl.onWheel ? sl.onWheel.bind(sl) : null;
      const origPaint = sl.paint.bind(sl);

      sl.onDown = function (a, b, c) {
        this.__studioAuxLock = isAuxLocked(getIdxFn());
        const res = origDown(a, b, c);
        if (this.__studioAuxLock && !this.disabled) {
          const wasKnob = this.slide;
          this.locked = true;
          this.slide = false;
          // Permite destravar temporariamente segurando 1s no knob do fader (mesmo comportamento do Master PA!)
          if (wasKnob) {
            const self = this;
            clearTimeout(this.holdTimer);
            this.holdTimer = setTimeout(function () {
              if (!self.holdBreak && self.pressed && self.locked) {
                self.locked = false;
                self.slide = true;
                self.oldValue = self.getVal();
                if (typeof window.regUpdate === 'function') window.regUpdate(ownerWidget || self);
              }
            }, 900);
          }
        }
        return res;
      };

      sl.onUp = function (a) {
        const res = origUp(a);
        this.__studioAuxLock = isAuxLocked(getIdxFn());
        if (this.__studioAuxLock) {
          this.locked = true;
          this.slide = false;
          if (typeof window.regUpdate === 'function') window.regUpdate(ownerWidget || this);
        }
        return res;
      };

      if (origWheel) {
        sl.onWheel = function (a) {
          if (isAuxLocked(getIdxFn()) && this.locked) return;
          return origWheel(a);
        };
      }

      sl.paint = function () {
        origPaint();
        if (this.__studioAuxLock && this.locked && window.ctx && window.res && window.res.lock) {
          window.ctx.save();
          if (typeof window.ctx.setShadow === 'function') window.ctx.setShadow('#000', 4, 2, 2);
          if (typeof window.drawImage === 'function') window.drawImage(window.res.lock, this.faderX + 5.5, this.h - 25);
          window.ctx.restore();
        }
      };
    };

    if (window.auxoutWidget && window.auxoutWidget.sl) {
      const ao = window.auxoutWidget;
      hookAuxSlider(ao.sl, ao, () => (typeof ao.idx === 'number' ? ao.idx : 0));

      // Botão nativo de TRAVA independente diretamente na barra do Master Aux (logo acima do nome do Aux!)
      if (!ao.lockBtn && typeof window.Button === 'function') {
        const lb = new window.Button(ao);
        lb.widgetName = 'AUX_LOCK_BTN';
        lb.w = 64;
        lb.h = 22;
        lb.onPress = function () {
          if (isMusicianOnlyProfile()) return;
          toggleAuxLockForIndex(typeof ao.idx === 'number' ? ao.idx : 0);
        };
        lb.paint = function () {
          if (isMusicianOnlyProfile() || !this.enabled || !this.visible) return;
          const locked = isAuxLocked(typeof ao.idx === 'number' ? ao.idx : 0);
          const c = window.ctx;
          if (!c) return;
          c.save();
          const r = 4;
          const w = this.w;
          const h = this.h;
          c.beginPath();
          c.moveTo(r, 0);
          c.lineTo(w - r, 0);
          c.quadraticCurveTo(w, 0, w, r);
          c.lineTo(w, h - r);
          c.quadraticCurveTo(w, h, w - r, h);
          c.lineTo(r, h);
          c.quadraticCurveTo(0, h, 0, h - r);
          c.lineTo(0, r);
          c.quadraticCurveTo(0, 0, r, 0);
          c.closePath();

          const grad = c.createLinearGradient(0, 0, 0, h);
          if (locked) {
            grad.addColorStop(0, this.pressed ? '#85600c' : '#73530a');
            grad.addColorStop(1, '#3d2b05');
          } else {
            grad.addColorStop(0, this.pressed ? '#3e4656' : '#313744');
            grad.addColorStop(1, '#1d212a');
          }
          c.fillStyle = grad;
          c.fill();
          c.lineWidth = 1;
          c.strokeStyle = locked ? '#e2b63b' : '#525c6e';
          c.stroke();

          // Ícone de cadeado vetorial nítido à esquerda
          const ix = 11;
          const iy = 10;
          c.strokeStyle = locked ? '#ffe082' : '#9aa6b8';
          c.fillStyle = locked ? '#ffe082' : '#9aa6b8';
          c.lineWidth = 1.6;
          c.beginPath();
          if (locked) {
            c.arc(ix, iy - 1, 3.2, Math.PI, 0, false);
          } else {
            c.arc(ix + 1.2, iy - 2.2, 3.2, Math.PI, -0.35, false);
          }
          c.stroke();
          c.fillRect(ix - 4, iy - 0.5, 8, 6.2);

          c.font = 'bold 10px open_sans_condensedbold, sans-serif';
          c.textAlign = 'left';
          c.textBaseline = 'middle';
          c.fillStyle = locked ? '#ffe082' : '#c6d0de';
          c.fillText(locked ? 'TRAVA' : 'LIVRE', 20, h / 2 + 0.5);
          c.restore();
        };
        ao.lockBtn = lb;

        // Mantém lockBtn posicionado sempre acima do rótulo inferior do AUXOUTStrip (sem encostar no fader!)
        const positionLockBtn = () => {
          if (!ao.lockBtn) return;
          const botLbl = ao.botLabelHeight || 35;
          ao.lockBtn.setPos(56, Math.max(130, ao.h - botLbl - 25));
          ao.lockBtn.setSize(64, 22);
          if (isMusicianOnlyProfile()) ao.lockBtn.hide();
          else ao.lockBtn.show();
        };

        const origCalcGeo = ao.calcGeometry.bind(ao);
        ao.calcGeometry = function () {
          origCalcGeo();
          positionLockBtn();
        };

        const origSetAux = ao.setAux.bind(ao);
        ao.setAux = function (a) {
          origSetAux(a);
          syncAuxMasterLock();
        };

        positionLockBtn();
      }
    }
    if (Array.isArray(window.auxStrips)) {
      for (let i = 0; i < window.auxStrips.length; i++) {
        if (window.auxStrips[i] && window.auxStrips[i].sl) {
          const auxIdx = i;
          hookAuxSlider(window.auxStrips[i].sl, window.auxStrips[i], () => auxIdx);
        }
      }
    }
  }

  // ==================== SEGURAR NA ÁREA VISUAL DO CANAL (NÃO NO FADER) ABRE OPÇÕES DO CANAL ====================
  function patchVisualStripLongPress() {
    if (window.__STUDIO_PATCHED_STRIP_HOLD__ || !window.Slider) return;
    window.__STUDIO_PATCHED_STRIP_HOLD__ = true;
    const proto = window.Slider.prototype;
    const origDown = proto.onDown;
    const origMove = proto.onMove;
    const origUp = proto.onUp;

    proto.onDown = function (a, b, c) {
      origDown.apply(this, arguments);
      if (this.__stHoldTimer) { clearTimeout(this.__stHoldTimer); this.__stHoldTimer = null; }

      // Só ativa quando o toque NÃO foi no knob do fader (!this.slide), não é Master e não é Modo Músico
      if (this.slide || this.master || this.disabled || isMusicianOnlyProfile()) return;
      const parent = this.parent;
      if (!parent) return;
      const owner = parent.st || parent;
      if (!owner || typeof owner.id !== 'number' || owner.id < 0 || typeof owner.getName !== 'function') return;

      this.__stHoldX = a;
      this.__stHoldY = b;
      const self = this;
      this.__stHoldTimer = setTimeout(() => {
        self.__stHoldTimer = null;
        if (window.mWidgets && window.mWidgets.length > 0) return;
        if (window.bottomWidget) window.bottomWidget.move = false;
        if (window.gainMixer) window.gainMixer.move = false;
        if (typeof window.setSelected === 'function') window.setSelected(owner.id);
        releaseCanvasPointer();
        if (typeof window.STRIPMENU === 'function') new window.STRIPMENU(null, owner);
      }, 450);
    };

    proto.onMove = function (a, b, c) {
      if (this.__stHoldTimer) {
        if (Math.abs(a - this.__stHoldX) > 10 || Math.abs(b - this.__stHoldY) > 10) {
          clearTimeout(this.__stHoldTimer);
          this.__stHoldTimer = null;
        }
      }
      return origMove.apply(this, arguments);
    };

    proto.onUp = function (a) {
      if (this.__stHoldTimer) { clearTimeout(this.__stHoldTimer); this.__stHoldTimer = null; }
      return origUp.apply(this, arguments);
    };
  }

  // ==================== CONFIRMAÇÃO DE +48V ANTES DE ACENDER O RAIO AMARELO ====================
  function clearPhantomBlockVisual(key) {
    const src = String(key || '').replace('.phantom', '');
    const clearList = (list) => {
      if (!Array.isArray(list)) return;
      for (let i = 0; i < list.length; i++) {
        const f = list[i];
        if (!f) continue;
        const match =
          f.name === src + '.' ||
          f.gainName === src + '.' ||
          (typeof f.getNameValue === 'function' && f.getNameValue('src') === src);
        if (match) {
          clearTimeout(f.btimer);
          f.blocked_gain = false;
          if (f.slGain) f.slGain.disabled = false;
          f.NEED_UPDATE = true;
        }
      }
    };
    clearList(window.gainStrips);
    clearList(window.gainStrips2);
    clearList(window.inStrips);
  }

  function patchPhantomConfirmation() {
    // Impede que desligar o +48V deixe o raio amarelo preso por 17s parecendo que ainda está ligado!
    if (typeof window.blockGainBySrc === 'function' && !window.__STUDIO_PATCHED_BLOCKGAIN__) {
      window.__STUDIO_PATCHED_BLOCKGAIN__ = true;
      const origBlock = window.blockGainBySrc;
      window.blockGainBySrc = function (src) {
        const isOn = typeof window.getValue === 'function' && Boolean(window.getValue(src + '.phantom'));
        if (!isOn) {
          clearPhantomBlockVisual(src);
          forceFullMixerRedraw();
          return;
        }
        return origBlock.apply(this, arguments);
      };
    }

    const hookList = (list) => {
      if (!Array.isArray(list)) return;
      for (let i = 0; i < list.length; i++) {
        const st = list[i];
        const ph = st && st.phantom;
        if (!ph || ph.__STUDIO_PHANTOM_HOOK__) continue;
        ph.__STUDIO_PHANTOM_HOOK__ = true;
        const origDown = ph.onDown.bind(ph);
        ph.onDown = function () {
          if (this.disabled) return;
          const isCurrentlyOn = Boolean(this.getVal && this.getVal());
          if (S.safety.confirmPhantom && !isCurrentlyOn) {
            const label = (st.getName && st.getName()) || st.text || String(this.key || '+48V').toUpperCase();
            openModal({
              title: 'CONFIRMAR +48V PHANTOM',
              text: `Deseja ativar +48V Phantom Power em "${label}"?`,
              confirmLabel: 'Ativar +48V',
              danger: true
            }).then((ok) => {
              if (ok) {
                S.safetyBypassOnce = true;
                try { origDown(); } finally { S.safetyBypassOnce = false; }
                forceFullMixerRedraw();
              }
            });
            return;
          }
          const res = origDown();
          if (isCurrentlyOn) {
            // Desativou +48V -> remove o raio amarelo imediatamente!
            clearPhantomBlockVisual(this.key);
            forceFullMixerRedraw();
          }
          return res;
        };
      }
    };
    hookList(window.gainStrips);
    hookList(window.gainStrips2);
  }

  // ==================== 1. MUTE GROUPS NATIVOS 100% BLINDADOS ====================
  function patchNativeMuteGroups() {
    if (window.__STUDIO_PATCHED_MUTES__ || !window.modalsWidget || !window.E_MODAL_MODE) return;
    const mutesPage = window.modalsWidget.pages[window.E_MODAL_MODE.MUTES];
    if (!mutesPage || !mutesPage.BUTTONS || !window.CHECKBUTTON) return;
    window.__STUDIO_PATCHED_MUTES__ = true;

    mutesPage.studioTargetBtns = [];

    const refreshTargetButtons = () => {
      for (const b of mutesPage.studioTargetBtns) b.getState();
      if (typeof window.regUpdate === 'function') window.regUpdate(mutesPage);
    };

    // Ao trocar entre Mute Group 1..6 no topo direito, sincroniza todos os botões de destino na hora!
    const origSetMode = mutesPage.setMode.bind(mutesPage);
    mutesPage.setMode = function (a) {
      origSetMode(a);
      refreshTargetButtons();
    };

    const mkTargetBtn = (label, isMaster, auxIdx, col, row) => {
      const btn = new window.CHECKBUTTON(mutesPage);
      btn.setSize(112, 42);
      btn.setPos(865 + col * 120, 128 + row * 52);
      btn.isMasterTarget = isMaster;
      btn.auxIdx = auxIdx;
      btn.color = isMaster ? '#b53c3c' : '#2c7a9e';
      btn.textColor = isMaster ? '#ffdede' : '#e2c94b';
      btn.text = label;
      btn.getState = function () {
        const mg = S.nativeMutes[mutesPage.mode] || { targets: { master: true, auxes: [] } };
        if (this.isMasterTarget) {
          this.state = Boolean(mg.targets.master);
          this.text = 'MASTER (PA)';
        } else {
          this.state = (mg.targets.auxes || []).includes(this.auxIdx);
          const liveName = typeof window.getValue === 'function' ? window.getValue(`a.${this.auxIdx}.name`) : '';
          this.text = liveName || `AUX ${this.auxIdx + 1}`;
        }
      };
      // Sobrescreve onDown para ler sempre o estado real de S.nativeMutes (zero dessincronia ao trocar 1..6!)
      btn.onDown = function () {
        if (this.disabled || !this.enabled || !this.visible) return;
        const idx = mutesPage.mode;
        const mg = S.nativeMutes[idx] || { targets: { master: true, auxes: [] } };
        const prevTargets = { master: Boolean(mg.targets.master), auxes: [...(mg.targets.auxes || [])] };
        const prevCustom = Boolean(mg.isCustomRouted);
        const nextTargets = {
          master: Boolean(mg.targets.master),
          auxes: [...(mg.targets.auxes || [])]
        };
        if (this.isMasterTarget) {
          nextTargets.master = !nextTargets.master;
          this.state = nextTargets.master;
        } else {
          const had = nextTargets.auxes.includes(this.auxIdx);
          if (had) nextTargets.auxes = nextTargets.auxes.filter((x) => x !== this.auxIdx);
          else nextTargets.auxes.push(this.auxIdx);
          this.state = !had;
        }
        mg.targets = nextTargets;
        mg.isCustomRouted = !nextTargets.master || nextTargets.auxes.length > 0;
        if (typeof window.regUpdate === 'function') window.regUpdate(mutesPage);

        apiFetch(`/api/native-mutes/${idx}/targets`, {
          method: 'POST',
          body: JSON.stringify({ targets: nextTargets })
        }).then((res) => {
          S.nativeMutes = res.nativeMutes;
          refreshTargetButtons();
          if (window.slideOutWidget && typeof window.regUpdate === 'function') window.regUpdate(window.slideOutWidget);
        }).catch(() => {
          mg.targets = prevTargets;
          mg.isCustomRouted = prevCustom;
          refreshTargetButtons();
        });
      };
      mutesPage.studioTargetBtns.push(btn);
    };

    mkTargetBtn('MASTER (PA)', true, -1, 0, 0);
    mutesPage.studioTargetBtns[0].setSize(232, 42);
    for (let a = 0; a < 10; a++) mkTargetBtn(`AUX ${a + 1}`, false, a, a % 2, 1 + Math.floor(a / 2));

    const origPaint = mutesPage.paint.bind(mutesPage);
    mutesPage.paint = function () {
      origPaint();
      const ctx = window.ctx;
      if (!ctx) return;
      const sx = this.__stTargetX || 865;
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(sx - 12, 96);
      ctx.lineTo(sx - 12, 445);
      ctx.stroke();

      ctx.font = 'bold 14px open_sans_condensedbold';
      ctx.textAlign = 'left';
      ctx.fillStyle = '#e2c94b';
      ctx.fillText('DESTINOS DO MUTE:', sx, 114);
      ctx.restore();
    };

    const origCalc = mutesPage.calcGeometry.bind(mutesPage);
    mutesPage.calcGeometry = function () {
      origCalc();
      const compact = this.w < 1105;
      const btnW = compact ? 84 : 112;
      const gapX = compact ? 6 : 8;
      const totalW = btnW * 2 + gapX;
      const startX = Math.max(820, Math.min(this.w - totalW - 10, 865));
      this.__stTargetX = startX;
      if (this.studioTargetBtns && this.studioTargetBtns.length === 11) {
        this.studioTargetBtns[0].setSize(totalW, 42);
        this.studioTargetBtns[0].setPos(startX, 128);
        for (let a = 0; a < 10; a++) {
          this.studioTargetBtns[a + 1].setSize(btnW, 42);
          this.studioTargetBtns[a + 1].setPos(startX + (a % 2) * (btnW + gapX), 128 + (1 + Math.floor(a / 2)) * 52);
        }
      }
    };
    mutesPage.calcGeometry();

    // Intercepta estado e clique dos 6 Mute Groups na barra lateral azul
    const origGetState = window.getMGroupState;
    const origMgOn = window.muteGroupON;
    const origMgOff = window.muteGroupOFF;

    window.getMGroupState = function (idx) {
      const mg = S.nativeMutes[idx];
      if (mg && (mg.isCustomRouted || mg.active)) return mg.active ? 1 : 0;
      return origGetState ? origGetState(idx) : 0;
    };

    function getAssignedStrips(idx) {
      const bit = 1 << idx;
      const out = [];
      const seen = new Set();
      const strips = (window.mixerWidget && window.mixerWidget.strips) || [];
      for (let i = 0; i < strips.length; i++) {
        const st = strips[i];
        if ((st.getNameValue('mgmask') & bit) !== 0) {
          if (st.type === window.E_STRIP_TYPE.VCA) {
            for (let k = 0; k < window.inStrips.length; k++) {
              const ins = window.inStrips[k];
              if (ins.getNameValue('vca') === st.subId && !seen.has(ins.name)) {
                seen.add(ins.name);
                out.push(ins);
              }
            }
          } else if (!seen.has(st.name)) {
            seen.add(st.name);
            out.push(st);
          }
        }
      }
      return out;
    }

    function getAssignedChannelNames(idx) {
      return getAssignedStrips(idx).map((st) => st.name.slice(0, -1));
    }

    window.muteGroupON = function (idx) {
      const mg = S.nativeMutes[idx];
      if (mg && mg.isCustomRouted) {
        const chs = getAssignedChannelNames(idx);
        if (chs.length === 0) {
          if (typeof window.showPopupMsg === 'function') window.showPopupMsg(`MUTE GROUP ${idx + 1} VAZIO`, 800);
          return;
        }
        mg.active = true;
        if (window.slideOutWidget && typeof window.regUpdate === 'function') window.regUpdate(window.slideOutWidget);
        apiFetch(`/api/native-mutes/${idx}/toggle`, {
          method: 'POST',
          body: JSON.stringify({ active: true, channels: chs })
        }).then((res) => {
          S.nativeMutes = res.nativeMutes;
          const nm = window.getValue(`mg.${idx}.name`) || `MUTE ${idx + 1}`;
          if (typeof window.showPopupMsg === 'function') window.showPopupMsg(`${nm} MUTADO`, 700);
          forceFullMixerRedraw();
        }).catch(() => {
          mg.active = false;
          if (window.slideOutWidget && typeof window.regUpdate === 'function') window.regUpdate(window.slideOutWidget);
        });
        return;
      }
      return origMgOn && origMgOn(idx);
    };

    window.muteGroupOFF = function (idx) {
      const mg = S.nativeMutes[idx];
      if (mg && (mg.isCustomRouted || mg.active)) {
        const prevActive = mg.active;
        mg.active = false;
        if (window.slideOutWidget && typeof window.regUpdate === 'function') window.regUpdate(window.slideOutWidget);
        apiFetch(`/api/native-mutes/${idx}/toggle`, {
          method: 'POST',
          body: JSON.stringify({ active: false })
        }).then((res) => {
          S.nativeMutes = res.nativeMutes;
          const nm = window.getValue(`mg.${idx}.name`) || `MUTE ${idx + 1}`;
          if (typeof window.showPopupMsg === 'function') window.showPopupMsg(`${nm} LIBERADO`, 700);
          forceFullMixerRedraw();
        }).catch(() => {
          mg.active = prevActive;
          if (window.slideOutWidget && typeof window.regUpdate === 'function') window.regUpdate(window.slideOutWidget);
        });
        return;
      }
      const res = origMgOff && origMgOff(idx);
      // Se canais do Mute Group nativo vieram mutados (ex: carregados de um Preset com mutes),
      // ao desativar o Mute Group desmuta-os se nenhum outro Mute Group/VCA ativo ainda os mantiver mutados.
      const assigned = getAssignedStrips(idx);
      const activeCustomMasterBits = (S.nativeMutes || []).reduce((mask, g) => {
        if (g && g.active && g.isCustomRouted && g.targets && g.targets.master) {
          return mask | (1 << g.index);
        }
        return mask;
      }, 0);
      let clearedAny = false;
      for (let i = 0; i < assigned.length; i++) {
        const st = assigned[i];
        if (typeof st.getMuteState === 'function' && st.getMuteState(true, true)) continue;
        if (activeCustomMasterBits) {
          let chMask = Number(st.getNameValue('mgmask') || 0);
          if (st.haveVCA && Array.isArray(window.vcaStrips)) {
            const vcaId = st.getNameValue('vca');
            if (window.vcaStrips[vcaId]) chMask |= Number(window.vcaStrips[vcaId].getNameValue('mgmask') || 0);
          }
          if ((chMask & activeCustomMasterBits) !== 0) continue;
        }
        if (st.getNameValue('mute') == 1) {
          st.setNameValue('mute', 0);
          clearedAny = true;
        }
        if (st.getNameValue('forceunmute') == 1) {
          st.setNameValue('forceunmute', 0);
          clearedAny = true;
        }
      }
      if (clearedAny) {
        if (typeof window.handle_mgmask === 'function') window.handle_mgmask(false);
        forceFullMixerRedraw();
      }
      return res;
    };

    // Hook direto nos botões buttonsMG da barra lateral para nunca dessincronizar estado do CheckBox!
    const patchSlideoutMgBtns = (so) => {
      if (!so || !Array.isArray(so.buttonsMG)) return;
      for (const b of so.buttonsMG) {
        if (b.__STUDIO_MG_HOOK__) continue;
        b.__STUDIO_MG_HOOK__ = true;
        b.onDown = function () {
          if (this.disabled) return;
          const cur = window.getMGroupState(this.idx);
          if (cur) window.muteGroupOFF(this.idx);
          else window.muteGroupON(this.idx);
          this.state = window.getMGroupState(this.idx);
          if (typeof window.regUpdate === 'function') window.regUpdate(so);
        };
      }
    };
    patchSlideoutMgBtns(window.slideOutWidget);
    patchSlideoutMgBtns(window.bmSlideOut);

    if (window.mixerWidget && typeof window.mixerWidget.clearAllMutes === 'function') {
      const origClear = window.mixerWidget.clearAllMutes.bind(window.mixerWidget);
      window.mixerWidget.clearAllMutes = function () {
        apiFetch('/api/native-mutes/clear-all', { method: 'POST', body: '{}' }).catch(() => {});
        return origClear();
      };
    }
  }

  // ==================== 2. EDITOR 100% EDITÁVEL DE VIEW GROUPS (DENTRO DA TELA VIEWS!) ====================
  function isViewsPageOpen() {
    return (
      typeof window.mode !== 'undefined' &&
      window.E_MODE &&
      window.mode === window.E_MODE.MODALS &&
      window.modalsWidget &&
      window.E_MODAL_MODE &&
      window.modalsWidget.mode === window.E_MODAL_MODE.VIEWS
    );
  }

  function syncViewsOrderPanel(forceRender = false) {
    const panel = document.getElementById('st-views-order-panel');
    if (!panel) return;
    if (!isViewsPageOpen() || !window.modalsWidget || typeof window.getVG !== 'function') {
      if (panel.classList.contains('open')) {
        panel.classList.remove('open');
        S.viewsPanelSignature = '';
      }
      return;
    }

    const viewsPage = window.modalsWidget.pages[window.E_MODAL_MODE.VIEWS];
    if (!viewsPage) return;

    const scale = getCurrentScale();
    const topH = (window.measures && window.measures.topWidgetHeight) || 64;
    const topPx = Math.round((topH + 40 + 82) * scale);
    const leftPx = Math.round(855 * scale);

    if (window.innerWidth - leftPx < 190) {
      // Tela muito estreita: coloca na parte inferior
      panel.style.left = '10px';
      panel.style.right = '10px';
      panel.style.top = 'auto';
      panel.style.bottom = '10px';
      panel.style.height = '220px';
    } else {
      panel.style.left = leftPx + 'px';
      panel.style.right = '0px';
      panel.style.top = topPx + 'px';
      panel.style.bottom = '0px';
      panel.style.height = 'auto';
    }
    panel.classList.add('open');

    const vgIdx = viewsPage.mode;
    const ids = window.getVG(vgIdx) || [];
    const sig = `${vgIdx}:${ids.join(',')}`;
    if (forceRender || S.viewsPanelSignature !== sig) {
      S.viewsPanelSignature = sig;
      renderViewsOrderPanel(panel, viewsPage, vgIdx, ids);
    }
  }

  function renderViewsOrderPanel(panel, viewsPage, vgIdx, ids) {
    const vgName = (typeof window.getVGName === 'function' && window.getVGName(vgIdx)) || `VIEW ${vgIdx + 1}`;
    const strips = window.allStrips || [];

    panel.innerHTML = `
      <div class="ui-section-title" style="margin-bottom:6px">
        <span>ORDEM: ${escapeHtml(vgName)} (${ids.length})</span>
      </div>
      <div class="ui-help" style="margin-bottom:8px">Arraste ou use <b>⤒ ▲ ▼</b> para mover qualquer canal de lugar sem precisar remover os outros!</div>
      <div class="st-order-list" id="st-vg-list">
        ${ids.length === 0
          ? '<div class="ui-help">Clique nos canais à esquerda para adicionar neste View Group.</div>'
          : ids.map((id, pos) => {
              const st = strips[id];
              const nm = st ? st.getName() : `CH ${id + 1}`;
              const col = getRealUserChannelColor(st) || (st && st.color) || '#4cb8e8';
              return `
                <div class="st-order-item" draggable="true" data-vg-pos="${pos}" style="--item-color:${escapeHtml(col)}">
                  <span class="st-order-num">${pos + 1}</span>
                  <span class="st-order-name">${escapeHtml(nm)}</span>
                  <div class="st-order-btns">
                    <button type="button" class="st-ord-btn" data-vg-top="${pos}" title="Mover para o início">⤒</button>
                    <button type="button" class="st-ord-btn" data-vg-up="${pos}" title="Subir">▲</button>
                    <button type="button" class="st-ord-btn" data-vg-dn="${pos}" title="Descer">▼</button>
                    <button type="button" class="st-ord-btn del" data-vg-rm="${pos}" title="Remover">✕</button>
                  </div>
                </div>
              `;
            }).join('')}
      </div>
    `;

    const commitOrder = (newIds) => {
      window.saveVG(vgIdx, newIds);
      if (window.activeViewGroup === vgIdx && window.mixerWidget) {
        window.mixerWidget.showViewGroup(vgIdx);
      }
      if (typeof window.onVGupdate === 'function') window.onVGupdate();
      if (typeof window.regUpdate === 'function') window.regUpdate(viewsPage);
      syncViewsOrderPanel(true);
    };

    panel.querySelectorAll('[data-vg-top]').forEach((b) => {
      b.onclick = () => {
        const i = Number(b.getAttribute('data-vg-top'));
        if (i <= 0) return;
        const arr = [...ids];
        const [item] = arr.splice(i, 1);
        arr.unshift(item);
        commitOrder(arr);
      };
    });
    panel.querySelectorAll('[data-vg-up]').forEach((b) => {
      b.onclick = () => {
        const i = Number(b.getAttribute('data-vg-up'));
        if (i <= 0) return;
        const arr = [...ids];
        [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]];
        commitOrder(arr);
      };
    });
    panel.querySelectorAll('[data-vg-dn]').forEach((b) => {
      b.onclick = () => {
        const i = Number(b.getAttribute('data-vg-dn'));
        if (i >= ids.length - 1) return;
        const arr = [...ids];
        [arr[i + 1], arr[i]] = [arr[i], arr[i + 1]];
        commitOrder(arr);
      };
    });
    panel.querySelectorAll('[data-vg-rm]').forEach((b) => {
      b.onclick = () => {
        const i = Number(b.getAttribute('data-vg-rm'));
        const arr = [...ids];
        arr.splice(i, 1);
        commitOrder(arr);
      };
    });

    // Drag & Drop fluido para reordenar!
    let dragFrom = -1;
    panel.querySelectorAll('.st-order-item').forEach((row) => {
      row.ondragstart = (e) => {
        dragFrom = Number(row.getAttribute('data-vg-pos'));
        row.classList.add('dragging');
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
      };
      row.ondragend = () => {
        row.classList.remove('dragging');
        panel.querySelectorAll('.drag-over').forEach((x) => x.classList.remove('drag-over'));
      };
      row.ondragover = (e) => {
        e.preventDefault();
        row.classList.add('drag-over');
      };
      row.ondragleave = () => row.classList.remove('drag-over');
      row.ondrop = (e) => {
        e.preventDefault();
        row.classList.remove('drag-over');
        const dragTo = Number(row.getAttribute('data-vg-pos'));
        if (dragFrom >= 0 && dragTo >= 0 && dragFrom !== dragTo) {
          const arr = [...ids];
          const [moved] = arr.splice(dragFrom, 1);
          arr.splice(dragTo, 0, moved);
          commitOrder(arr);
        }
      };
    });
  }

  // ==================== 3. CHANNEL, AUX & MAIN PRESETS 100% NA TELA ORIGINAL PRESET_MENU2 ====================
  function patchNativeChannelPresets() {
    if (window.__STUDIO_PATCHED_PRESETS__ || !window.mixerWidget || !window.PRESET_MENU2) return;
    window.__STUDIO_PATCHED_PRESETS__ = true;

    const mw = window.mixerWidget;

    mw.showPresets = function () {
      const isAux = window.selectedStrip && window.selectedStrip.type === window.E_STRIP_TYPE.AUX;
      const presetType = isAux ? `chaux_${window.selectedStrip.subId}` : 'ch';
      window.cuurentPresetDir = 1;
      this.menu = new window.PRESET_MENU2(null, presetType, this);
      this.menu.center = true;
      this.menu.color = window.selectedStrip ? window.selectedStrip.color : '#e2c94b';
      this.menu.title = isAux ? `PRESETS DO AUX (${window.selectedStrip.getName()})` : 'PRESETS DO CANAL';
      this.menu.updateGeometry();
      if (typeof window.regUpdate === 'function') window.regUpdate(this.menu);
    };

    mw.savePreset = function () {
      const st = window.selectedStrip;
      if (!st) return {};
      const prefix = st.name;
      const out = {};

      if (st.type === window.E_STRIP_TYPE.AUX) {
        const auxIdx = st.subId;
        const mus = isMusicianOnlyProfile();
        out.__presetKind = 'aux';
        out.__auxIdx = auxIdx;
        out.__auxSends = {};
        const sendProps = mus ? ['value', 'pan'] : ['value', 'pan', 'post', 'postproc'];
        for (const g of [{ p: 'i', n: 24 }, { p: 'l', n: 2 }, { p: 'p', n: 2 }, { p: 'f', n: 4 }]) {
          for (let i = 0; i < g.n; i++) {
            const ch = `${g.p}.${i}`;
            const sendObj = {};
            for (const prop of sendProps) {
              const v = window.getValue(`${ch}.aux.${auxIdx}.${prop}`);
              if (v !== null && v !== undefined) sendObj[prop] = v;
            }
            if (Object.keys(sendObj).length > 0) out.__auxSends[ch] = sendObj;
          }
        }
        const masterProps = mus ? ['mix'] : ['mix', 'pan'];
        for (const prop of masterProps) {
          const v = window.getValue(prefix + prop);
          if (v !== null && v !== undefined) out['.' + prop] = v;
        }
        if (!mus) {
          const keys = []
            .concat(window.getKeys(prefix + 'eq.'))
            .concat(window.getKeys(prefix + 'dyn.'))
            .concat(window.getKeys(prefix + 'gate.'))
            .filter((k) => !k.includes('.prmod') && !k.includes('.prname'));
          for (const k of keys) out[k.replace(prefix, '.')] = window.getValue(k);
        }
        return out;
      }

      out.__presetKind = 'channel';
      for (const prop of ['mix', 'pan']) {
        const v = window.getValue(prefix + prop);
        if (v !== null && v !== undefined) out['.' + prop] = v;
      }
      const allKeys = []
        .concat(window.getKeys(prefix + 'aux.'))
        .concat(window.getKeys(prefix + 'fx.'))
        .concat(window.getKeys(prefix + 'eq.'))
        .concat(window.getKeys(prefix + 'dyn.'))
        .concat(window.getKeys(prefix + 'gate.'))
        .concat(window.getKeys(prefix + 'deesser.'))
        .filter((k) => !k.includes('.prmod') && !k.includes('.prname') && !k.endsWith('.mute') && !k.endsWith('.forceunmute'));
      for (const k of allKeys) out[k.replace(prefix, '.')] = window.getValue(k);
      return out;
    };

    mw.loadPreset = function (data, name) {
      const st = window.selectedStrip;
      if (!st || !data) return false;
      const base = st.name.slice(0, -1);
      const mus = isMusicianOnlyProfile();

      if (data.__presetKind === 'aux' && st.type === window.E_STRIP_TYPE.AUX) {
        const targetAux = st.subId;
        const sends = data.__auxSends || {};
        for (const [ch, props] of Object.entries(sends)) {
          for (const [prop, val] of Object.entries(props)) {
            if (prop === 'mute') continue;
            if (mus && (prop === 'post' || prop === 'postproc')) continue;
            const key = `${ch}.aux.${targetAux}.${prop}`;
            if (window.dataValue && key in window.dataValue) {
              window.setValue(key, val);
              window.updateByKey(key);
            }
          }
        }
        if (mus) {
          if (data['.mix'] !== undefined) {
            const mk = `${base}.mix`;
            window.setValue(mk, data['.mix']);
            window.updateByKey(mk);
          }
          forceFullMixerRedraw();
          showToast(`Preset "${name}" carregado em ${st.getName()}!`, 'success', 2000);
          return true;
        }
      }

      const cleanObj = {};
      for (const [k, v] of Object.entries(data)) {
        if (k.startsWith('__') || k.endsWith('.mute') || k.endsWith('.forceunmute')) continue;
        cleanObj[k] = v;
      }
      if (typeof window.applyPreset === 'function') window.applyPreset(base, cleanObj, name);
      st.setNameValue('eq.prmod', 0);
      st.setNameValue('dyn.prmod', 0);
      st.setNameValue('gate.prmod', 0);
      forceFullMixerRedraw();
      showToast(`Preset "${name}" carregado em ${st.getName()}!`, 'success', 2000);
      return true;
    };

    // MASTER / MAIN (PA) — 100% interligado na tela original PRESET_MENU2 ('chm')!
    if (window.masterWidget) {
      const mast = window.masterWidget;
      mast.showPresets = function () {
        window.cuurentPresetDir = 1;
        this.menu = new window.PRESET_MENU2(null, 'chm', this);
        this.menu.color = this.color;
        this.menu.title = 'PRESETS DO MAIN (PA)';
        this.menu.center = true;
        this.menu.updateGeometry();
        if (typeof window.regUpdate === 'function') window.regUpdate(this.menu);
      };

      mast.savePreset = function () {
        const out = { __presetKind: 'main', __mainMix: {} };
        const groups = [
          { p: 'i', n: 24, props: ['mix', 'pan'] },
          { p: 'l', n: 2, props: ['mix', 'pan'] },
          { p: 'p', n: 2, props: ['mix', 'pan'] },
          { p: 'f', n: 4, props: ['mix', 'pan'] },
          { p: 's', n: 6, props: ['mix', 'pan'] },
          { p: 'v', n: 6, props: ['mix'] }
        ];
        for (const g of groups) {
          for (let i = 0; i < g.n; i++) {
            for (const prop of g.props) {
              const k = `${g.p}.${i}.${prop}`;
              const v = window.getValue(k);
              if (v !== null && v !== undefined) out.__mainMix[k] = v;
            }
          }
        }
        for (const prop of ['mix', 'pan']) {
          const v = window.getValue('m.' + prop);
          if (v !== null && v !== undefined) out['.' + prop] = v;
        }
        const mKeys = []
          .concat(window.getKeys('m.eq.'))
          .concat(window.getKeys('m.dyn.'))
          .concat(window.getKeys('m.afs.'))
          .filter((k) => !k.includes('.prmod') && !k.includes('.prname'));
        for (const k of mKeys) out[k.replace(/^m\./, '.')] = window.getValue(k);
        return out;
      };

      mast.loadPreset = function (data, name) {
        if (!data) return false;
        if (data.__mainMix && typeof data.__mainMix === 'object') {
          for (const [k, val] of Object.entries(data.__mainMix)) {
            if (k.endsWith('.mute') || k.endsWith('.forceunmute')) continue;
            if (window.dataValue && k in window.dataValue) {
              window.setValue(k, val);
              window.updateByKey(k);
            }
          }
        }
        const cleanObj = {};
        for (const [k, v] of Object.entries(data)) {
          if (k.startsWith('__') || k.endsWith('.mute') || k.endsWith('.forceunmute')) continue;
          cleanObj[k] = v;
        }
        if (typeof window.applyPreset === 'function') window.applyPreset('m', cleanObj, name);
        forceFullMixerRedraw();
        showToast(`Preset do Main "${name}" carregado!`, 'success', 2000);
        return true;
      };
    }
  }

  // ==================== 4. ABAS PRÓPRIAS EM CONFIG. (STUDIO | DUCKING | PERFIS) ====================
  function patchNativeSettings() {
    if (window.__STUDIO_PATCHED_SETTINGS__ || !window.settingsWidget) return;
    const cfgPage = window.settingsWidget.pages && window.settingsWidget.pages[3];
    if (!cfgPage || !cfgPage.pages || !cfgPage.tabButtons) return;
    window.__STUDIO_PATCHED_SETTINGS__ = true;

    const addNativeSubTab = (title, colorHex) => {
      const idx = cfgPage.pages.length;
      const tab = new window.TabButton(cfgPage);
      tab.color = tab.textColor = colorHex;
      tab.mode = idx;
      tab.text = title;
      tab.setSize(96, 30);
      cfgPage.tabButtons.push(tab);

      const page = new window.Widget(cfgPage);
      page.widgetName = `STUDIO_${title}`;
      page.y = 40;
      page.enabled = false;
      page.calcGeometry = function () { this.w = this.parent.w - this.x; this.h = this.parent.h - this.y; };
      page.paint = function () { window.ctx.fillStyle = window.color.eqBg; window.ctx.fillRect(0, 0, this.w, this.h); };
      page.onShow = function () { syncEmbeddedView(true); };
      page.onHide = function () { syncEmbeddedView(true); };
      cfgPage.pages.push(page);
      return idx;
    };

    S.studioPageIdx = addNativeSubTab('STUDIO', '#4caf50');
    S.networkPageIdx = addNativeSubTab('REDE', '#a78bfa');
    S.duckingPageIdx = addNativeSubTab('DUCKING', '#e2a83b');
    S.profilesPageIdx = addNativeSubTab('PERFIS', '#4cb8e8');
    cfgPage.calcGeometry();

    const origCfgSetMode = cfgPage.setMode.bind(cfgPage);
    cfgPage.setMode = function (m) { origCfgSetMode(m); syncEmbeddedView(true); };
    const origSetSetMode = window.settingsWidget.setMode.bind(window.settingsWidget);
    window.settingsWidget.setMode = function (m) { origSetSetMode(m); syncEmbeddedView(true); };

    if (typeof window.setMode === 'function' && !window.__STUDIO_PATCHED_SETMODE__) {
      window.__STUDIO_PATCHED_SETMODE__ = true;
      const origGlobalSetMode = window.setMode;
      window.setMode = function (m) {
        // No Modo Músico Limpo, impede qualquer ação (ex: duplo clique em nome/fader) de piscar EQ/MIX!
        if (isMusicianOnlyProfile() && window.E_MODE && m !== window.E_MODE.AUX) {
          return;
        }
        const prevMode = window.mode;
        const prevSlideOut = window.slideOutWidget ? window.slideOutWidget.enabled : false;
        const res = origGlobalSetMode.apply(this, arguments);
        const curSlideOut = window.slideOutWidget ? window.slideOutWidget.enabled : false;
        if (
          typeof window.resize === 'function' &&
          window.E_MODE &&
          (prevMode !== window.mode || prevSlideOut !== curSlideOut) &&
          (window.mode === window.E_MODE.MIX || window.mode === window.E_MODE.AUX || window.mode === window.E_MODE.GAIN || window.mode === window.E_MODE.FXSENDS || window.mode === window.E_MODE.BIG)
        ) {
          window.resize();
          updateMusicianScaleLabel();
        }
        syncEmbeddedView(true);
        syncViewsOrderPanel(false);
        updateLiveMixButtonState();
        return res;
      };
    }
  }

  function getActiveEmbeddedKey() {
    if (typeof window.mode === 'undefined' || !window.E_MODE || window.mode !== window.E_MODE.SETTINGS) return null;
    if (!window.settingsWidget || window.settingsWidget.mode !== 3) return null;
    const cfgPage = window.settingsWidget.pages[3];
    if (!cfgPage) return null;
    if (cfgPage.mode === S.studioPageIdx) return 'studio';
    if (cfgPage.mode === S.networkPageIdx) return 'network';
    if (cfgPage.mode === S.duckingPageIdx) return 'ducking';
    if (cfgPage.mode === S.profilesPageIdx) return 'profiles';
    return null;
  }

  function syncEmbeddedView(forceRender = false) {
    const panel = document.getElementById('st-embedded-page');
    if (!panel) return;
    const key = getActiveEmbeddedKey();
    if (!key) {
      if (S.embeddedKey !== null) {
        S.embeddedKey = null;
        panel.classList.remove('open');
      }
      return;
    }

    const scale = getCurrentScale();
    const topH = (window.measures && window.measures.topWidgetHeight) || 64;
    const topPx = Math.round((topH + 40 + 38) * scale);

    panel.style.top = topPx + 'px';
    panel.style.left = '0px';
    panel.style.right = '0px';
    panel.style.bottom = '0px';
    panel.classList.add('open');

    if (forceRender || S.embeddedKey !== key) {
      S.embeddedKey = key;
      if (key === 'studio') renderEmbeddedStudio(panel);
      else if (key === 'network') renderEmbeddedNetwork(panel);
      else if (key === 'ducking') renderEmbeddedDucking(panel);
      else if (key === 'profiles') renderEmbeddedProfiles(panel);
    }
  }

  // ---------- ABA 1: CONFIG. -> STUDIO (3 SUB-ABAS ORGANIZADAS: TELA | LIVE & AMBIENTE | SEGURANÇA & CÓPIA) ----------
  function renderEmbeddedStudio(el) {
    const curScale = Math.round(getCurrentScale() * 100);
    const bigD = Boolean(window.settings && window.settings.bigD);
    const noRetina = Boolean(window.settings && window.settings.disableRetina);
    const auxes = S.catalog.auxes || [];
    const chs = S.catalog.channels || [];
    const hud = S.liveHudCfg;
    const sub = S.studioSubTab || 'visual';

    const auxLabel = (a) => {
      const nm = (window.getValue && window.getValue(`a.${a.index}.name`)) || a.name;
      return `AUX ${a.number} — ${nm}`;
    };

    // Lista única sem duplicatas para seleção de canais do Som Ambiente
    const ambItems = [];
    const seenAmb = {};
    const addAmbItem = (id, label) => {
      if (seenAmb[id]) return;
      seenAmb[id] = true;
      ambItems.push({ id, label });
    };
    chs.forEach((c) => {
      if (!/^(?:i|l|p|s)\.\d+$/.test(c.id)) return;
      const liveNm = (window.getValue && window.getValue(c.id + '.name')) || c.name || c.defaultLabel;
      addAmbItem(c.id, liveNm);
    });
    addAmbItem('p.0', 'PLAYER L');
    addAmbItem('p.1', 'PLAYER R');
    addAmbItem('l.0', 'LINE IN L');
    addAmbItem('l.1', 'LINE IN R');

    let contentHtml = '';
    if (sub === 'visual') {
      contentHtml = `
        <div class="ui-grid-2">
          <div class="ui-section">
            <div class="ui-section-title">
              <span>TELA, TAMANHO DA INTERFACE E APP</span>
              <button type="button" class="ui-btn sm on-blue" id="st-s-fs">⛶ TELA CHEIA</button>
            </div>
            <div class="ui-row">
              <span class="ui-lbl">ESCALA DA INTERFACE: <b id="st-s-sc-val" style="color:#7ee3ff">${window.__STUDIO_SCALE__ ? curScale + '%' : 'AUTO (' + curScale + '%)'}</b></span>
            </div>
            <div class="ui-row">
              <input type="range" class="ui-range" id="st-s-scale" min="45" max="140" step="5" value="${curScale}" style="flex:1">
            </div>
            <div class="ui-row">
              ${[0, 55, 65, 75, 85, 100, 120].map((p) => {
                const active = p === 0 ? !window.__STUDIO_SCALE__ : Math.round((window.__STUDIO_SCALE__ || 0) * 100) === p;
                return `<button type="button" class="ui-btn sm ${active ? 'on-blue' : ''}" data-s-sc="${p / 100}">${p === 0 ? 'AUTO' : p + '%'}</button>`;
              }).join('')}
            </div>

            <div class="ui-row" style="margin-top:10px">
              <button type="button" class="ui-btn sm ${bigD ? 'on-green' : ''}" id="st-s-bigd">BIG DESKTOP: ${bigD ? 'LIGADO' : 'DESLIGADO'}</button>
              <button type="button" class="ui-btn sm on-green" id="st-s-pwa">⬇ INSTALAR APP (PWA)</button>
            </div>
            <div class="ui-row">
              <button type="button" class="ui-btn sm ${S.bigPanPopup ? 'on-green' : ''}" id="st-s-panpop">CONTROLE AMPLO DE PAN: ${S.bigPanPopup ? 'LIGADO' : 'DESLIGADO'}</button>
              <button type="button" class="ui-btn sm ${S.vividColors ? 'on-green' : ''}" id="st-s-vivid">DESTAQUE DE CORES: ${S.vividColors ? 'LIGADO' : 'DESLIGADO'}</button>
            </div>
            <div class="ui-row">
              <button type="button" class="ui-btn sm ${S.portraitDeck ? 'on-green' : ''}" id="st-s-pdeck">ATALHOS NO MODO RETRATO (NO LUGAR DO MORE ME): ${S.portraitDeck ? 'LIGADO' : 'DESLIGADO'}</button>
            </div>
            <div class="ui-help">Dica: No <b>Big Desktop</b> em tablet ou notebook, use escala <b>65%–75%</b>. Com o modo retrato ligado, virar o celular em pé abre o painel de atalhos rápidos no lugar do More Me!</div>
          </div>

          <div class="ui-section">
            <div class="ui-section-title"><span>DESEMPENHO & FLUIDEZ</span></div>
            <div class="ui-row">
              <button type="button" class="ui-btn sm ${S.rtaAuto ? 'on-green' : ''}" id="st-s-rta">FILTRO AUTOMÁTICO DE RTA: ${S.rtaAuto ? 'LIGADO' : 'DESLIGADO'}</button>
              <button type="button" class="ui-btn sm ${noRetina ? 'on-yellow' : ''}" id="st-s-gpu">MODO GPU LEVE: ${noRetina ? 'LIGADO' : 'DESLIGADO'}</button>
            </div>
            <div class="ui-row">
              <span class="ui-lbl">TAXA DOS VUs:</span>
              ${[[25, '40 FPS'], [45, '22 FPS'], [80, '12 FPS'], [120, '8 FPS']].map(([ms, lbl]) =>
                `<button type="button" class="ui-btn sm ${S.vuThrottleMs === ms ? 'on-blue' : ''}" data-s-vu="${ms}">${lbl}</button>`
              ).join('')}
            </div>
            <div class="ui-help">O <b>Filtro Automático de RTA</b> só trafega dados do analisador quando você abre a tela de EQ, evitando travamentos no celular/tablet e economizando banda no acesso remoto.</div>
          </div>
        </div>
      `;
    } else if (sub === 'live') {
      contentHtml = `
        <div class="ui-grid-2">
          <div class="ui-section">
            <div class="ui-section-title">
              <span>ATALHO DA MIX DA LIVE & MONITOR SUPERIOR</span>
              <button type="button" class="ui-btn sm ${hud.enabled ? 'on-green' : 'on-red'}" id="st-s-huden">${hud.enabled ? 'MONITOR: LIGADO' : 'MONITOR: DESLIGADO'}</button>
            </div>
            <div class="ui-row">
              <span class="ui-lbl">NOME DO BOTÃO:</span>
              <input class="ui-input" id="st-s-btnname" value="${escapeHtml(hud.buttonName || 'MIX LIVE')}" placeholder="Ex: MIX LIVE" style="width:150px">
              <span class="ui-lbl">AUX DA LIVE:</span>
              <select class="ui-select" id="st-s-liveaux" style="flex:1">
                ${auxes.map((a) => `<option value="${a.index}" ${Number(hud.liveMixAux ?? hud.auxLeft) === a.index ? 'selected' : ''}>${escapeHtml(auxLabel(a))}</option>`).join('')}
              </select>
            </div>
            <div class="ui-row">
              <span class="ui-lbl">MEDIDOR L:</span>
              <select class="ui-select" id="st-s-hl" style="flex:1">
                ${auxes.map((a) => `<option value="${a.index}" ${hud.auxLeft === a.index ? 'selected' : ''}>${escapeHtml(auxLabel(a))}</option>`).join('')}
              </select>
              <span class="ui-lbl">MEDIDOR R:</span>
              <select class="ui-select" id="st-s-hr" style="flex:1">
                ${auxes.map((a) => `<option value="${a.index}" ${hud.auxRight === a.index ? 'selected' : ''}>${escapeHtml(auxLabel(a))}</option>`).join('')}
              </select>
            </div>
            <div class="ui-row">
              <span class="ui-lbl">ALERTA DE SILÊNCIO (SEG):</span>
              <input type="number" class="ui-input" id="st-s-hsec" min="2" max="120" value="${hud.silenceSeconds}" style="width:74px">
              <button type="button" class="ui-btn sm on-blue" id="st-s-hsave" style="margin-left:auto">SALVAR LIVE</button>
            </div>
            ${S.status.mode === 'simulator' ? `
              <div class="ui-row" style="margin-top:8px">
                <span class="ui-lbl">TESTAR NO SIMULADOR:</span>
                <button type="button" class="ui-btn sm on-red" id="st-s-tclip">TESTAR CLIP</button>
                <button type="button" class="ui-btn sm on-yellow" id="st-s-tsil">TESTAR SILÊNCIO</button>
                <button type="button" class="ui-btn sm" id="st-s-tnorm">NORMAL</button>
              </div>
            ` : ''}
          </div>

          <div class="ui-section">
            <div class="ui-section-title">
              <span>SOM AMBIENTE (BAIXAR SOM & MUTE SUAVE)</span>
              <span style="font-size:12px;color:#7ee3ff">${(S.ambientFade.channels || []).length} CANAL(IS)</span>
            </div>
            <div class="ui-row">
              <span class="ui-lbl">REDUÇÃO (BAIXAR SOM):</span>
              ${[-10, -15, -20, -25].map((db) =>
                `<button type="button" class="ui-btn sm ${Number(S.ambientFade.dimDb) === db ? 'on-yellow' : ''}" data-s-ambdb="${db}">${db} dB</button>`
              ).join('')}
            </div>
            <div class="ui-row">
              <span class="ui-lbl">TEMPO DO FADE:</span>
              ${[[1500, '1.5s'], [2200, '2.2s'], [3500, '3.5s'], [5000, '5.0s']].map(([ms, lbl]) =>
                `<button type="button" class="ui-btn sm ${Number(S.ambientFade.fadeMs) === ms ? 'on-blue' : ''}" data-s-ambms="${ms}">${lbl}</button>`
              ).join('')}
            </div>
            <div class="ui-help">Toque nos canais que os botões <b>BAIXAR SOM</b> e <b>MUTE SUAVE</b> da barra lateral devem controlar:</div>
            <div class="ui-ch-grid" id="st-s-amb-chs">
              ${ambItems.map((item) => {
                const sel = Array.isArray(S.ambientFade.channels) && S.ambientFade.channels.includes(item.id);
                return `<button type="button" class="ui-ch-btn ${sel ? 'active-blue' : ''}" data-s-ambch="${escapeHtml(item.id)}" title="${escapeHtml(item.id)}">${escapeHtml(item.label)}</button>`;
              }).join('')}
            </div>
          </div>
        </div>
      `;
    } else if (sub === 'vip') {
      const vip = S.vipMic || { channel: 'i.8', includeMaster: true, auxes: [8, 9], stepDb: 2 };
      const inputChs = chs.filter((c) => /^i\.\d+$/.test(c.id));
      contentHtml = `
        <div class="ui-grid-2">
          <div class="ui-section">
            <div class="ui-section-title"><span>MICROFONE VIP FIXO (CONTROLES INDEPENDENTES)</span></div>
            <div class="ui-help">Fica fixo no rodapé da barra lateral azul com <b>duas linhas independentes</b>: uma para controlar <b>PA</b> (MUTE e ±dB) e outra para controlar a <b>LIVE</b> (MUTE e ±dB) separadamente.</div>
            <div class="ui-row">
              <span class="ui-lbl">CANAL VIP:</span>
              <select class="ui-select" id="st-s-vipch" style="flex:1">
                ${inputChs.map((c) => {
                  const nm = (window.getValue && window.getValue(c.id + '.name')) || c.name || c.defaultLabel;
                  return `<option value="${escapeHtml(c.id)}" ${vip.channel === c.id ? 'selected' : ''}>${escapeHtml(c.defaultLabel)} — ${escapeHtml(nm)}</option>`;
                }).join('')}
              </select>
            </div>
            <div class="ui-row">
              <span class="ui-lbl">PASSO DE VOLUME:</span>
              ${[1, 1.5, 2, 3].map((db) =>
                `<button type="button" class="ui-btn sm ${Number(vip.stepDb) === db ? 'on-yellow' : ''}" data-s-vipstep="${db}">±${db} dB</button>`
              ).join('')}
            </div>
          </div>

          <div class="ui-section">
            <div class="ui-section-title"><span>AUXES CONTROLADOS PELA LINHA "LIVE" DO VIP</span></div>
            <div class="ui-help">Escolha quais Auxes a linha <b>LIVE</b> do Microfone VIP controla (ex.: <b>LIVE L</b> e <b>LIVE R</b>). A linha <b>PA</b> sempre controla o Master (PA).</div>
            <div class="ui-ch-grid">
              ${auxes.map((a) => {
                const sel = Array.isArray(vip.auxes) && vip.auxes.includes(a.index);
                const nm = (window.getValue && window.getValue(`a.${a.index}.name`)) || a.name;
                return `<button type="button" class="ui-ch-btn aux-color ${sel ? 'active-green' : ''}" data-s-vipaux="${a.index}">${escapeHtml(nm)}</button>`;
              }).join('')}
            </div>
          </div>
        </div>
      `;
    } else {
      contentHtml = `
        <div class="ui-grid-2">
          <div class="ui-section">
            <div class="ui-section-title"><span>TRAVAS DE SEGURANÇA</span></div>
            <div class="ui-row">
              <button type="button" class="ui-btn sm ${S.safety.confirmMuteAll ? 'on-green' : ''}" data-s-sf="confirmMuteAll">CONFIRMAR MUTAR TUDO: ${S.safety.confirmMuteAll ? 'SIM' : 'NÃO'}</button>
              <button type="button" class="ui-btn sm ${S.safety.confirmPhantom ? 'on-green' : ''}" data-s-sf="confirmPhantom">CONFIRMAR +48V: ${S.safety.confirmPhantom ? 'SIM' : 'NÃO'}</button>
            </div>
            <div class="ui-row">
              <button type="button" class="ui-btn sm ${S.safety.confirmLoadSnapshot ? 'on-green' : ''}" data-s-sf="confirmLoadSnapshot">CONFIRMAR SNAPSHOT: ${S.safety.confirmLoadSnapshot ? 'SIM' : 'NÃO'}</button>
              <button type="button" class="ui-btn sm ${S.safety.protectMasterFader ? 'on-green' : ''}" data-s-sf="protectMasterFader">TRAVA MASTER PA (1s): ${S.safety.protectMasterFader ? 'SIM' : 'NÃO'}</button>
            </div>
            <div class="ui-help">A trava independente de cada <b>Master Aux</b> fica diretamente na base do fader da tela <b>AUX SENDS</b> (botão <b>LIVRE / TRAVA</b>).</div>
          </div>

          <div class="ui-section">
            <div class="ui-section-title"><span>CÓPIA RÁPIDA (AUX E CANAIS)</span></div>
            <div class="ui-help">Copie uma mix inteira entre Auxes (ou do Master PA para um Aux) em 1 clique:</div>
            <div class="ui-row">
              <select class="ui-select" id="st-s-asrc" style="flex:1">
                <option value="master">MASTER (PA)</option>
                ${auxes.map((a) => `<option value="${a.index}" ${a.index === 8 ? 'selected' : ''}>${escapeHtml(auxLabel(a))}</option>`).join('')}
              </select>
              <span>→</span>
              <select class="ui-select" id="st-s-adst" style="flex:1">
                ${auxes.map((a) => `<option value="${a.index}" ${a.index === 9 ? 'selected' : ''}>${escapeHtml(auxLabel(a))}</option>`).join('')}
              </select>
              <button type="button" class="ui-btn sm on-blue" id="st-s-ago">COPIAR AUX</button>
            </div>
            <div class="ui-help" style="margin-top:8px">Copie <b>EQ + Compressor + Gate</b> de um canal para outro:</div>
            <div class="ui-row">
              <select class="ui-select" id="st-s-csrc" style="flex:1">${chs.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.defaultLabel)} — ${escapeHtml((window.getValue && window.getValue(c.id + '.name')) || c.name)}</option>`).join('')}</select>
              <span>→</span>
              <select class="ui-select" id="st-s-cdst" style="flex:1">${chs.map((c, i) => `<option value="${escapeHtml(c.id)}" ${i === 1 ? 'selected' : ''}>${escapeHtml(c.defaultLabel)} — ${escapeHtml((window.getValue && window.getValue(c.id + '.name')) || c.name)}</option>`).join('')}</select>
              <button type="button" class="ui-btn sm on-blue" id="st-s-cgo">COPIAR CANAL</button>
            </div>
          </div>
        </div>
      `;
    }

    el.innerHTML = `
      <div class="ui-subtabs">
        <button type="button" class="ui-subtab ${sub === 'visual' ? 'active' : ''}" data-s-sub="visual">TELA & DESEMPENHO</button>
        <button type="button" class="ui-subtab ${sub === 'live' ? 'active' : ''}" data-s-sub="live">LIVE & AMBIENTE</button>
        <button type="button" class="ui-subtab ${sub === 'vip' ? 'active' : ''}" data-s-sub="vip">MIC VIP</button>
        <button type="button" class="ui-subtab ${sub === 'safety' ? 'active' : ''}" data-s-sub="safety">SEGURANÇA & CÓPIA</button>
      </div>
      ${contentHtml}
    `;

    el.querySelectorAll('[data-s-sub]').forEach((b) => {
      b.onclick = () => {
        S.studioSubTab = b.getAttribute('data-s-sub');
        renderEmbeddedStudio(el);
      };
    });

    if (sub === 'visual') {
      document.getElementById('st-s-fs').onclick = toggleFullscreen;
      document.getElementById('st-s-scale').oninput = (e) => {
        applyScale(Number(e.target.value) / 100);
        document.getElementById('st-s-sc-val').textContent = e.target.value + '%';
      };
      el.querySelectorAll('[data-s-sc]').forEach((b) => {
        b.onclick = () => { applyScale(Number(b.getAttribute('data-s-sc'))); renderEmbeddedStudio(el); };
      });
      document.getElementById('st-s-bigd').onclick = toggleBigDesktop;
      document.getElementById('st-s-pwa').onclick = triggerPwaInstall;
      document.getElementById('st-s-panpop').onclick = () => {
        S.bigPanPopup = !S.bigPanPopup;
        setLs(LS.bigPanPopup, S.bigPanPopup ? '1' : '0');
        renderEmbeddedStudio(el);
      };
      document.getElementById('st-s-vivid').onclick = () => {
        S.vividColors = !S.vividColors;
        setLs(LS.vividColors, S.vividColors ? '1' : '0');
        forceFullMixerRedraw();
        renderEmbeddedStudio(el);
      };
      document.getElementById('st-s-pdeck').onclick = () => {
        S.portraitDeck = !S.portraitDeck;
        setLs(LS.portraitDeck, S.portraitDeck ? '1' : '0');
        S.portraitDismissed = false;
        syncPortraitDeck(true);
        renderEmbeddedStudio(el);
      };
      document.getElementById('st-s-rta').onclick = () => {
        S.rtaAuto = !S.rtaAuto;
        setLs(LS.rtaAuto, S.rtaAuto ? '1' : '0');
        S.lastRtaSent = null;
        if (!S.rtaAuto) sendSessionControl(); else updateRtaAutoFilter();
        renderEmbeddedStudio(el);
      };
      document.getElementById('st-s-gpu').onclick = () => {
        const next = !(window.settings && window.settings.disableRetina);
        if (window.settingsStorage) window.settingsStorage.set('disableRetina', next);
        else if (window.settings) window.settings.disableRetina = next;
        if (typeof window.resize === 'function') window.resize();
        renderEmbeddedStudio(el);
      };
      el.querySelectorAll('[data-s-vu]').forEach((b) => {
        b.onclick = () => {
          S.vuThrottleMs = Number(b.getAttribute('data-s-vu'));
          setLs(LS.vuThrottleMs, String(S.vuThrottleMs));
          sendSessionControl();
          renderEmbeddedStudio(el);
        };
      });
    } else if (sub === 'live') {
      const saveLiveHudNow = () => {
        apiFetch('/api/settings', {
          method: 'POST',
          body: JSON.stringify({
            liveHud: {
              buttonName: document.getElementById('st-s-btnname').value.trim() || 'MIX LIVE',
              liveMixAux: Number(document.getElementById('st-s-liveaux').value),
              auxLeft: Number(document.getElementById('st-s-hl').value),
              auxRight: Number(document.getElementById('st-s-hr').value),
              silenceSeconds: Number(document.getElementById('st-s-hsec').value) || 8
            }
          })
        }).then((r) => { S.liveHudCfg = r.liveHud; renderTopNavSlot(); showToast('Configuração da Live sincronizada!', 'success', 1400); }).catch(() => {});
      };
      document.getElementById('st-s-huden').onclick = () => {
        apiFetch('/api/settings', { method: 'POST', body: JSON.stringify({ liveHud: { enabled: !S.liveHudCfg.enabled } }) })
          .then((r) => { S.liveHudCfg = r.liveHud; renderTopNavSlot(); renderEmbeddedStudio(el); })
          .catch(() => {});
      };
      document.getElementById('st-s-hsave').onclick = saveLiveHudNow;
      document.getElementById('st-s-liveaux').onchange = saveLiveHudNow;
      document.getElementById('st-s-hl').onchange = saveLiveHudNow;
      document.getElementById('st-s-hr').onchange = saveLiveHudNow;

      const tc = document.getElementById('st-s-tclip');
      const ts = document.getElementById('st-s-tsil');
      const tn = document.getElementById('st-s-tnorm');
      if (tc) tc.onclick = () => apiFetch('/api/simulator/live-test', { method: 'POST', body: JSON.stringify({ mode: 'clip' }) }).catch(() => {});
      if (ts) ts.onclick = () => apiFetch('/api/simulator/live-test', { method: 'POST', body: JSON.stringify({ mode: 'silence' }) }).catch(() => {});
      if (tn) tn.onclick = () => apiFetch('/api/simulator/live-test', { method: 'POST', body: JSON.stringify({ mode: null }) }).catch(() => {});

      const saveAmbientFade = () => {
        apiFetch('/api/settings', { method: 'POST', body: JSON.stringify({ ambientFade: S.ambientFade }) })
          .then(() => renderEmbeddedStudio(el))
          .catch(() => {});
      };
      el.querySelectorAll('[data-s-ambdb]').forEach((b) => {
        b.onclick = () => { S.ambientFade.dimDb = Number(b.getAttribute('data-s-ambdb')); saveAmbientFade(); };
      });
      el.querySelectorAll('[data-s-ambms]').forEach((b) => {
        b.onclick = () => { S.ambientFade.fadeMs = Number(b.getAttribute('data-s-ambms')); saveAmbientFade(); };
      });
      el.querySelectorAll('[data-s-ambch]').forEach((chip) => {
        chip.onclick = () => {
          const ch = chip.getAttribute('data-s-ambch');
          const list = Array.isArray(S.ambientFade.channels) ? S.ambientFade.channels.slice() : [];
          const i = list.indexOf(ch);
          if (i === -1) list.push(ch);
          else list.splice(i, 1);
          S.ambientFade.channels = list;
          saveAmbientFade();
        };
      });
    } else if (sub === 'vip') {
      const saveVipCfg = () => {
        apiFetch('/api/settings', {
          method: 'POST',
          body: JSON.stringify({ vipMic: S.vipMic })
        }).then(() => {
          syncVipSidebarKeys(window.slideOutWidget);
          redrawSidebarsGlobal();
          syncPortraitDeck(true);
          renderEmbeddedStudio(el);
        }).catch(() => {});
      };
      document.getElementById('st-s-vipch').onchange = (e) => {
        S.vipMic.channel = e.target.value;
        saveVipCfg();
      };
      el.querySelectorAll('[data-s-vipstep]').forEach((b) => {
        b.onclick = () => {
          S.vipMic.stepDb = Number(b.getAttribute('data-s-vipstep'));
          saveVipCfg();
        };
      });
      el.querySelectorAll('[data-s-vipaux]').forEach((b) => {
        b.onclick = () => {
          const idx = Number(b.getAttribute('data-s-vipaux'));
          const list = Array.isArray(S.vipMic.auxes) ? S.vipMic.auxes.slice() : [];
          const p = list.indexOf(idx);
          if (p === -1) list.push(idx);
          else list.splice(p, 1);
          S.vipMic.auxes = list.sort((a, c) => a - c);
          saveVipCfg();
        };
      });
    } else {
      el.querySelectorAll('[data-s-sf]').forEach((b) => {
        b.onclick = () => {
          const k = b.getAttribute('data-s-sf');
          const prev = S.safety[k];
          S.safety[k] = !prev;
          syncMasterLockSetting();
          apiFetch('/api/settings', { method: 'POST', body: JSON.stringify({ safety: S.safety }) })
            .then(() => renderEmbeddedStudio(el))
            .catch(() => { S.safety[k] = prev; syncMasterLockSetting(); renderEmbeddedStudio(el); });
        };
      });
      document.getElementById('st-s-ago').onclick = () => {
        const s = document.getElementById('st-s-asrc').value;
        const d = Number(document.getElementById('st-s-adst').value);
        const url = s === 'master' ? '/api/copy/master-to-aux' : '/api/copy/aux';
        const body = s === 'master' ? { dstAux: d } : { srcAux: Number(s), dstAux: d };
        apiFetch(url, { method: 'POST', body: JSON.stringify(body) }).then((r) => showToast(`Copiados ${r.copiedParams} parâmetros!`, 'success')).catch(() => {});
      };
      document.getElementById('st-s-cgo').onclick = () => {
        apiFetch('/api/copy/channel', {
          method: 'POST',
          body: JSON.stringify({ srcChannel: document.getElementById('st-s-csrc').value, dstChannel: document.getElementById('st-s-cdst').value, sections: ['eq', 'dyn', 'gate'] })
        }).then((r) => showToast(`Canal copiado (${r.copiedParams} parâmetros)!`, 'success')).catch(() => {});
      };
    }
  }

  // ---------- ABA 1B: CONFIG. -> REDE (CONEXÃO Ui24R, TAILSCALE REMOTO & BACKUPS) ----------
  function renderEmbeddedNetwork(el) {
    const isAdmin = !S.profile || S.profile.isAdmin || S.profile.permissions.all;
    const lanUrls = (S.network.ips || []).map((ip) => `http://${ip}:${S.network.port}/mixer.html`);
    const rm = S.remote || {};
    const isRunning = rm.status === 'running';
    const isBusy = rm.status === 'starting';
    const remoteFullUrl = isRunning && rm.url && rm.url.startsWith('https://') ? `${rm.url}/mixer.html` : null;
    const vpnFullUrl = rm.vpnUrl ? `${rm.vpnUrl}/mixer.html` : null;
    const stText =
      rm.status === 'running' ? 'ONLINE — LINK FIXO HTTPS (TAILSCALE FUNNEL)' :
      rm.status === 'starting' ? 'ATIVANDO TAILSCALE FUNNEL...' :
      rm.status === 'not_installed' ? 'TAILSCALE NÃO INSTALADO' :
      rm.status === 'needs_login' ? 'FAÇA LOGIN NO TAILSCALE' :
      rm.status === 'needs_funnel' ? 'LIBERAR FUNNEL NA CONTA (1 CLIQUE)' :
      rm.status === 'error' ? 'ERRO' : 'DESLIGADO';
    const stColor =
      rm.status === 'running' ? '#66bb6a' :
      isBusy || rm.status === 'needs_funnel' || rm.status === 'needs_login' ? '#ffca28' :
      rm.status === 'error' || rm.status === 'not_installed' ? '#ef5350' : '#8f9aa8';

    el.innerHTML = `
      <div class="ui-grid-2">
        <div>
          ${isAdmin ? `
            <div class="ui-section">
              <div class="ui-section-title"><span>CONEXÃO COM A Ui24R & WI-FI LOCAL</span></div>
              <div class="ui-row">
                <button type="button" class="ui-btn sm ${S.connection.mode === 'simulator' ? 'on-blue' : ''}" id="st-s-csim">SIMULADOR OFFLINE</button>
                <button type="button" class="ui-btn sm ${S.connection.mode === 'live' ? 'on-green' : ''}" id="st-s-clive">MODO LIVE (Ui24R REAL)</button>
              </div>
              <div class="ui-row">
                <span class="ui-lbl">IP DA MESA:</span>
                <input class="ui-input" id="st-s-chost" value="${escapeHtml(S.connection.mixerHost)}" style="width:140px">
                <span class="ui-lbl">PORTA:</span>
                <input class="ui-input" id="st-s-cport" type="number" value="${escapeHtml(S.connection.mixerPort)}" style="width:72px">
                <button type="button" class="ui-btn sm on-yellow" id="st-s-capply">APLICAR</button>
              </div>
              <div class="ui-help">Status: <b>${escapeHtml(S.status.statusMessage || '')}</b><br>Abrir na rede Wi-Fi: ${lanUrls.map((u) => `<code style="color:#7ee3ff">${escapeHtml(u)}</code>`).join(' | ')}</div>
            </div>

            <div class="ui-section">
              <div class="ui-section-title">
                <span>🌐 ACESSO REMOTO FIXO (TAILSCALE FUNNEL)</span>
                <span style="color:${stColor};font-size:12px">● ${escapeHtml(stText)}</span>
              </div>
              <div class="ui-row">
                <span class="ui-lbl">SENHA REMOTA:</span>
                <input type="password" class="ui-input" id="st-s-rpw" placeholder="${rm.hasPassword ? '•••••••• (já definida — digite para trocar)' : 'Crie uma senha (mín. 4 caracteres)'}" style="flex:1;min-width:170px">
                <button type="button" class="ui-btn sm on-blue" id="st-s-rpw-save">SALVAR</button>
              </div>
              <div class="ui-row">
                ${rm.status === 'not_installed'
                  ? `<a class="ui-btn on-blue" href="https://tailscale.com/download/windows" target="_blank" rel="noopener">⬇ BAIXAR TAILSCALE</a>`
                  : isRunning || isBusy
                    ? `<button type="button" class="ui-btn on-red" id="st-s-rstop">⏹ DESLIGAR FUNNEL</button>`
                    : `<button type="button" class="ui-btn on-green" id="st-s-rstart">🌐 ATIVAR LINK FIXO</button>`}
                <button type="button" class="ui-btn sm" id="st-s-rref">↻ STATUS</button>
                <button type="button" class="ui-btn sm" id="st-s-rrev">ENCERRAR SESSÕES</button>
              </div>
              ${safeHttpsUrl(rm.enableFunnelUrl) ? `
                <div class="ui-row" style="background:#1e1a0e;border:1px solid #e2c94b;border-radius:4px;padding:8px 10px">
                  <span style="flex:1;font-size:12px;color:#ffe082">Libere o Tailscale Funnel na conta (só 1 vez) e depois clique em <b>ATIVAR LINK FIXO</b>:</span>
                  <a class="ui-btn sm on-yellow" href="${escapeHtml(safeHttpsUrl(rm.enableFunnelUrl))}" target="_blank" rel="noopener">ABRIR PAINEL</a>
                </div>
              ` : ''}
              ${remoteFullUrl ? `
                <div class="ui-row" style="background:#11141a;border:1px solid #2e7d32;border-radius:4px;padding:8px 10px">
                  <span class="ui-lbl" style="color:#66bb6a">LINK:</span>
                  <code style="flex:1;color:#7ee3ff;font-size:13px;word-break:break-all">${escapeHtml(remoteFullUrl)}</code>
                  <button type="button" class="ui-btn sm on-green" id="st-s-rcopy">COPIAR</button>
                  <a class="ui-btn sm on-blue" href="${escapeHtml(remoteFullUrl)}" target="_blank" rel="noopener">ABRIR</a>
                </div>
              ` : ''}
              ${vpnFullUrl ? `<div class="ui-help">IP privado Tailscale: <code style="color:#7ee3ff">${escapeHtml(vpnFullUrl)}</code></div>` : ''}
              ${rm.error ? `<div class="ui-help" style="color:#ff8a80">⚠ ${escapeHtml(rm.error)}</div>` : ''}
            </div>
          ` : '<div class="ui-section"><div class="ui-help">Apenas o perfil Administrador pode alterar rede e acesso remoto.</div></div>'}
        </div>

        <div class="ui-section">
          <div class="ui-section-title">
            <span>BACKUPS DA MESA & PORTABILIDADE</span>
            ${isAdmin ? `
              <div style="display:flex;gap:6px">
                <a class="ui-btn sm on-blue" href="/api/studio/export" download>⬇ EXPORTAR TUDO</a>
                <button type="button" class="ui-btn sm on-yellow" id="st-s-imp-btn">⬆ IMPORTAR</button>
                <input type="file" id="st-s-imp-file" accept=".json,application/json" style="display:none">
              </div>
            ` : ''}
          </div>
          <div class="ui-row">
            <input class="ui-input" id="st-s-blbl" placeholder="Nome opcional (ex: Culto_Domingo)" style="flex:1">
            <button type="button" class="ui-btn on-green" id="st-s-bnow">💾 BACKUP AGORA</button>
          </div>
          ${S.backups.slice(0, 12).map((b) => `
            <div class="ui-list-row">
              <div style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px">${escapeHtml(b.filename)} <span style="color:#8f9aa8">(${b.keyCount} params)</span></div>
              <button type="button" class="ui-btn sm on-blue" data-s-brest="${escapeHtml(b.filename)}">RESTAURAR</button>
              <a class="ui-btn sm" href="/api/backups/${encodeURIComponent(b.filename)}/download" download>BAIXAR</a>
              <button type="button" class="ui-btn sm on-red" data-s-bdel="${escapeHtml(b.filename)}">✕</button>
            </div>
          `).join('') || '<div class="ui-help">Nenhum backup criado ainda.</div>'}
        </div>
      </div>
    `;

    if (isAdmin) {
      let modeSel = S.connection.mode;
      document.getElementById('st-s-csim').onclick = () => { modeSel = 'simulator'; document.getElementById('st-s-csim').classList.add('on-blue'); document.getElementById('st-s-clive').classList.remove('on-green'); };
      document.getElementById('st-s-clive').onclick = () => { modeSel = 'live'; document.getElementById('st-s-clive').classList.add('on-green'); document.getElementById('st-s-csim').classList.remove('on-blue'); };
      document.getElementById('st-s-capply').onclick = () => {
        apiFetch('/api/connection', {
          method: 'POST',
          body: JSON.stringify({
            mode: modeSel,
            mixerHost: document.getElementById('st-s-chost').value.trim(),
            mixerPort: parseInt(document.getElementById('st-s-cport').value, 10) || 80
          })
        }).then((r) => { S.connection = r.connection; S.status = r.status; showToast(`Modo: ${modeSel.toUpperCase()}`, 'success'); renderTopNavSlot(); renderEmbeddedNetwork(el); }).catch(() => {});
      };

      const rpwSave = document.getElementById('st-s-rpw-save');
      if (rpwSave) {
        rpwSave.onclick = () => {
          const pw = (document.getElementById('st-s-rpw').value || '').trim();
          if (pw.length < 4) { showToast('A senha deve ter pelo menos 4 caracteres', 'warn'); return; }
          apiFetch('/api/remote/config', { method: 'POST', body: JSON.stringify({ password: pw }) })
            .then((r) => { S.remote = r.remote; showToast('Senha remota salva! Sessões antigas encerradas.', 'success'); renderEmbeddedNetwork(el); })
            .catch(() => {});
        };
      }
      const rRef = document.getElementById('st-s-rref');
      if (rRef) {
        rRef.onclick = () => {
          apiFetch('/api/remote/status').then((r) => { S.remote = r; renderEmbeddedNetwork(el); showToast('Status do Tailscale atualizado', 'info', 1400); }).catch(() => {});
        };
      }
      const rStart = document.getElementById('st-s-rstart');
      if (rStart) {
        rStart.onclick = () => {
          rStart.disabled = true;
          rStart.textContent = 'ATIVANDO...';
          apiFetch('/api/remote/start', { method: 'POST', body: '{}' })
            .then((r) => {
              S.remote = r.remote;
              if (r.remote.status === 'running') showToast('Link fixo HTTPS ativo via Tailscale Funnel!', 'success');
              renderEmbeddedNetwork(el);
            })
            .catch(() => renderEmbeddedNetwork(el));
        };
      }
      const rStop = document.getElementById('st-s-rstop');
      if (rStop) {
        rStop.onclick = () => {
          apiFetch('/api/remote/stop', { method: 'POST', body: '{}' })
            .then((r) => { S.remote = r.remote; showToast('Tailscale Funnel desligado', 'info'); renderEmbeddedNetwork(el); })
            .catch(() => {});
        };
      }
      const rRev = document.getElementById('st-s-rrev');
      if (rRev) {
        rRev.onclick = () => {
          apiFetch('/api/remote/revoke', { method: 'POST', body: '{}' })
            .then((r) => { S.remote = r.remote; showToast('Todas as sessões remotas foram desconectadas!', 'warn'); })
            .catch(() => {});
        };
      }
      const rCopy = document.getElementById('st-s-rcopy');
      if (rCopy && S.remote && S.remote.url) {
        rCopy.onclick = () => {
          const full = `${S.remote.url}/mixer.html`;
          copyTextToClipboard(full, `Link copiado: ${full}`);
        };
      }
    }

    document.getElementById('st-s-bnow').onclick = () => {
      apiFetch('/api/backups', { method: 'POST', body: JSON.stringify({ label: document.getElementById('st-s-blbl').value.trim() || 'manual' }) })
        .then((r) => { S.backups = r.backups; renderEmbeddedNetwork(el); })
        .catch(() => {});
    };
    el.querySelectorAll('[data-s-brest]').forEach((b) => {
      b.onclick = async () => {
        const fn = b.getAttribute('data-s-brest');
        const ok = await openModal({ title: 'RESTAURAR BACKUP', text: `Restaurar todos os parâmetros de "${fn}"?`, confirmLabel: 'Restaurar', danger: true });
        if (ok) apiFetch(`/api/backups/${encodeURIComponent(fn)}/restore`, { method: 'POST', body: '{}' }).then((r) => showToast(`Restaurados ${r.restoredParams} parâmetros!`, 'success')).catch(() => {});
      };
    });
    el.querySelectorAll('[data-s-bdel]').forEach((b) => {
      b.onclick = async () => {
        const fn = b.getAttribute('data-s-bdel');
        const ok = await openModal({ title: 'EXCLUIR BACKUP', text: `Deseja excluir permanentemente o backup "${fn}"?`, confirmLabel: 'Excluir', danger: true });
        if (ok) {
          apiFetch(`/api/backups/${encodeURIComponent(fn)}`, { method: 'DELETE' })
            .then((r) => { S.backups = r.backups; renderEmbeddedNetwork(el); showToast('Backup excluído', 'info', 1400); })
            .catch(() => {});
        }
      };
    });

    const impBtn = document.getElementById('st-s-imp-btn');
    const impFile = document.getElementById('st-s-imp-file');
    if (impBtn && impFile) {
      impBtn.onclick = () => impFile.click();
      impFile.onchange = async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        let parsed;
        try {
          parsed = JSON.parse(await file.text());
        } catch {
          showToast('Arquivo JSON inválido', 'error');
          impFile.value = '';
          return;
        }
        const ok = await openModal({
          title: 'IMPORTAR CONFIGURAÇÕES DO STUDIO',
          text: `Importar perfis, ducking, mutes e presets de "${file.name}"? As configurações atuais do Studio serão substituídas.`,
          confirmLabel: 'Importar',
          danger: true
        });
        if (ok) {
          apiFetch('/api/studio/import', { method: 'POST', body: JSON.stringify(parsed) })
            .then(() => {
              showToast('Configurações importadas com sucesso!', 'success', 2600);
              loadBootstrap();
            })
            .catch(() => {});
        }
        impFile.value = '';
      };
    }
  }

  // ---------- ABA 2: CONFIG. -> DUCKING ----------
  function renderEmbeddedDucking(el) {
    const cfg = S.ducking.config || { enabled: false, triggerChannels: ['i.4'], auxConfigs: {} };
    const triggers = Array.isArray(cfg.triggerChannels) && cfg.triggerChannels.length
      ? cfg.triggerChannels
      : (cfg.triggerChannel ? [cfg.triggerChannel] : []);
    const tel = S.ducking.telemetry || { triggerDb: -80, auxStatus: {} };
    const auxIdx = String(S.selectedDuckAux);
    const auxCfg = (cfg.auxConfigs && cfg.auxConfigs[auxIdx]) || {
      enabled: false, thresholdDb: -32, reductionDb: -12, attackMs: 60, holdMs: 350, releaseMs: 600, targetChannels: []
    };

    const inputs = (S.catalog.channels || []).filter((c) => c.prefix === 'i' || c.prefix === 'l');
    const auxChannels = (S.catalog.channels || []).filter((c) => c.hasAux);
    const auxes = S.catalog.auxes || [];
    const curAuxObj = auxes[S.selectedDuckAux] || { number: S.selectedDuckAux + 1, name: `AUX ${S.selectedDuckAux + 1}` };
    const curAuxLiveName = (window.getValue && window.getValue(`a.${S.selectedDuckAux}.name`)) || curAuxObj.name;
    const threshPct = Math.max(0, Math.min(100, ((auxCfg.thresholdDb + 70) / 70) * 100));

    el.innerHTML = `
      <div class="ui-section">
        <div class="ui-section-title">
          <span>AUTO-DUCKING DE TALKBACK (SINCRONIZADO EM TEMPO REAL)</span>
          <div style="display:flex;gap:8px;align-items:center">
            ${S.status.mode === 'simulator'
              ? `<button type="button" class="ui-btn sm ${S.status.simTalkbackActive ? 'on-yellow' : 'on-blue'}" id="st-dk-sim">${S.status.simTalkbackActive ? 'PARAR TESTE TALK' : 'SIMULAR FALA TALK'}</button>`
              : ''}
            <button type="button" class="ui-btn sm ${cfg.enabled ? 'on-green' : 'on-red'}" id="st-dk-master">${cfg.enabled ? 'DUCKING: LIGADO' : 'DUCKING: DESLIGADO'}</button>
          </div>
        </div>

        <div class="ui-help">Marque <b>todos os canais de Talkback</b> que disparam o ducking (ex: TALK JULIO, TALK NENÊ, TALK FAVILLE). Todas as alterações salvam e sincronizam na hora em todas as telas abertas.</div>

        <div class="ui-row" style="margin-bottom:6px">
          <span class="ui-lbl">SINAL DOS TALKBACKS:</span>
          <strong id="st-dk-db" style="color:#7ee3ff;min-width:65px">${tel.triggerDb} dB</strong>
          <div style="flex:1;min-width:200px">
            <div class="ui-meter-bar">
              <div class="ui-meter-fill" id="st-dk-fill"></div>
              <div class="ui-meter-thresh" id="st-dk-thresh-line" style="left:${threshPct}%"></div>
            </div>
          </div>
        </div>

        <div class="ui-lbl" style="margin:8px 0 6px">1. CANAIS GATILHO / TALKBACK (${triggers.length} SELECIONADOS):</div>
        <div class="ui-ch-grid">
          ${inputs.map((c) => {
            const liveName = (typeof window.getValue === 'function' && window.getValue(`${c.id}.name`)) || c.name;
            const on = triggers.includes(c.id);
            return `<button type="button" class="ui-ch-btn ${on ? 'active-green' : ''}" data-dk-trig="${escapeHtml(c.id)}" title="${escapeHtml(c.defaultLabel)}">${escapeHtml(liveName)}</button>`;
          }).join('')}
        </div>
      </div>

      <div class="ui-section">
        <div class="ui-section-title">
          <span>2. CONFIGURAÇÃO POR AUX — ${escapeHtml(curAuxLiveName)} (AUX ${curAuxObj.number})</span>
          <span id="st-dk-aux-st" style="font-size:13px"></span>
        </div>

        <div class="ui-ch-grid" style="grid-template-columns:repeat(auto-fill, minmax(105px, 1fr))">
          ${auxes.map((a) => {
            const ac = (cfg.auxConfigs && cfg.auxConfigs[String(a.index)]) || {};
            const liveName = (typeof window.getValue === 'function' && window.getValue(`a.${a.index}.name`)) || a.name;
            const cls = S.selectedDuckAux === a.index ? 'active-blue' : ac.enabled ? 'active' : '';
            return `<button type="button" class="ui-ch-btn aux-color ${cls}" data-dk-aux="${a.index}">${escapeHtml(liveName)}${ac.enabled ? ' ●' : ''}</button>`;
          }).join('')}
        </div>

        <div class="ui-row" style="margin-top:10px">
          <button type="button" class="ui-btn ${auxCfg.enabled ? 'on-green' : ''}" id="st-dk-aux-en">
            ${auxCfg.enabled ? `ATIVO NO ${escapeHtml(curAuxLiveName)}` : `DESATIVADO NO ${escapeHtml(curAuxLiveName)}`}
          </button>

          <div style="display:flex;align-items:center;gap:8px;flex:1;min-width:210px">
            <span class="ui-lbl">THRESHOLD: <b id="st-dk-th-v" style="color:#ffeb3b">${auxCfg.thresholdDb} dB</b></span>
            <input type="range" class="ui-range" id="st-dk-th" min="-60" max="-5" value="${auxCfg.thresholdDb}" style="flex:1">
          </div>

          <div style="display:flex;align-items:center;gap:8px;flex:1;min-width:210px">
            <span class="ui-lbl">REDUÇÃO: <b id="st-dk-red-v" style="color:#ff8a80">${auxCfg.reductionDb} dB</b></span>
            <input type="range" class="ui-range" id="st-dk-red" min="-36" max="-2" value="${auxCfg.reductionDb}" style="flex:1">
          </div>
        </div>

        <div class="ui-row">
          <span class="ui-lbl">ATTACK (MS):</span>
          <input type="number" class="ui-input" id="st-dk-att" value="${auxCfg.attackMs}" style="width:82px">
          <span class="ui-lbl">HOLD (MS):</span>
          <input type="number" class="ui-input" id="st-dk-hold" value="${auxCfg.holdMs}" style="width:82px">
          <span class="ui-lbl">RELEASE (MS):</span>
          <input type="number" class="ui-input" id="st-dk-rel" value="${auxCfg.releaseMs}" style="width:82px">
        </div>

        <div class="ui-lbl" style="margin:8px 0 6px">CANAIS QUE ABAIXAM NO ${escapeHtml(curAuxLiveName)} (${(auxCfg.targetChannels || []).length} SELECIONADOS):</div>
        <div class="ui-ch-grid">
          ${auxChannels.map((c) => {
            const liveName = (typeof window.getValue === 'function' && window.getValue(`${c.id}.name`)) || c.name;
            const on = (auxCfg.targetChannels || []).includes(c.id);
            return `<button type="button" class="ui-ch-btn ${on ? 'active' : ''}" data-dk-ch="${escapeHtml(c.id)}" title="${escapeHtml(c.defaultLabel)}">${escapeHtml(liveName)}</button>`;
          }).join('')}
        </div>
      </div>
    `;

    let localTriggers = [...triggers];
    let localTargets = [...(auxCfg.targetChannels || [])];
    let localEnabled = !!cfg.enabled;
    let localAuxEnabled = !!auxCfg.enabled;

    const buildDuckPayload = () => {
      const thEl = document.getElementById('st-dk-th');
      const redEl = document.getElementById('st-dk-red');
      const attEl = document.getElementById('st-dk-att');
      const holdEl = document.getElementById('st-dk-hold');
      const relEl = document.getElementById('st-dk-rel');
      if (!thEl) return null;
      const numOr = (raw, fb) => { const n = Number(raw); return Number.isFinite(n) ? n : fb; };
      return {
        enabled: localEnabled,
        triggerChannels: [...localTriggers],
        auxConfigs: {
          [auxIdx]: {
            enabled: localAuxEnabled,
            thresholdDb: numOr(thEl.value, -32),
            reductionDb: numOr(redEl.value, -12),
            attackMs: numOr(attEl.value, 60),
            holdMs: numOr(holdEl.value, 350),
            releaseMs: numOr(relEl.value, 600),
            targetChannels: [...localTargets]
          }
        }
      };
    };

    const persistDucking = (immediate = true) => {
      const payload = buildDuckPayload();
      if (!payload) return;
      const doSend = () => {
        S.duckSaveTimer = null;
        apiFetch('/api/ducking', { method: 'POST', body: JSON.stringify(payload) })
          .then((res) => { S.ducking = { config: res.config, telemetry: res.telemetry }; renderTopNavSlot(); })
          .catch(() => { syncDuckingDomInPlace(); });
      };
      if (S.duckSaveTimer) { clearTimeout(S.duckSaveTimer); S.duckSaveTimer = null; }
      if (immediate) doSend();
      else S.duckSaveTimer = setTimeout(doSend, 140);
    };

    document.getElementById('st-dk-master').onclick = () => { localEnabled = !localEnabled; persistDucking(true); };
    document.getElementById('st-dk-aux-en').onclick = () => { localAuxEnabled = !localAuxEnabled; persistDucking(true); };
    const thInp = document.getElementById('st-dk-th');
    const redInp = document.getElementById('st-dk-red');
    const bindRangeDrag = (inp) => {
      if (!inp) return;
      const startDrag = () => { S.duckDragging = true; };
      const endDrag = () => { S.duckDragging = false; persistDucking(true); };
      inp.addEventListener('pointerdown', startDrag);
      inp.addEventListener('touchstart', startDrag, { passive: true });
      inp.addEventListener('pointerup', endDrag);
      inp.addEventListener('touchend', endDrag, { passive: true });
      inp.addEventListener('pointercancel', endDrag);
      inp.addEventListener('change', endDrag);
    };
    bindRangeDrag(thInp);
    bindRangeDrag(redInp);

    thInp.oninput = (e) => {
      document.getElementById('st-dk-th-v').textContent = e.target.value + ' dB';
      const tl = document.getElementById('st-dk-thresh-line');
      if (tl) tl.style.left = `${Math.max(0, Math.min(100, ((Number(e.target.value) + 70) / 70) * 100))}%`;
      persistDucking(false);
    };
    redInp.oninput = (e) => {
      document.getElementById('st-dk-red-v').textContent = e.target.value + ' dB';
      persistDucking(false);
    };
    ['st-dk-att', 'st-dk-hold', 'st-dk-rel'].forEach((id) => {
      document.getElementById(id).onchange = () => persistDucking(true);
    });
    el.querySelectorAll('[data-dk-trig]').forEach((b) => {
      b.onclick = () => {
        const id = b.getAttribute('data-dk-trig');
        if (localTriggers.includes(id)) localTriggers = localTriggers.filter((x) => x !== id);
        else localTriggers.push(id);
        persistDucking(true);
      };
    });
    el.querySelectorAll('[data-dk-aux]').forEach((b) => {
      b.onclick = () => {
        if (S.duckSaveTimer) {
          clearTimeout(S.duckSaveTimer);
          S.duckSaveTimer = null;
          persistDucking(true);
        }
        S.duckDragging = false;
        S.selectedDuckAux = Number(b.getAttribute('data-dk-aux'));
        renderEmbeddedDucking(el);
      };
    });
    el.querySelectorAll('[data-dk-ch]').forEach((b) => {
      b.onclick = () => {
        const id = b.getAttribute('data-dk-ch');
        if (localTargets.includes(id)) localTargets = localTargets.filter((x) => x !== id);
        else localTargets.push(id);
        b.classList.toggle('active', localTargets.includes(id));
        persistDucking(true);
      };
    });

    const simBtn = document.getElementById('st-dk-sim');
    if (simBtn) {
      simBtn.onclick = () => {
        apiFetch('/api/simulator/talkback', {
          method: 'POST',
          body: JSON.stringify({ active: !S.status.simTalkbackActive, channels: localTriggers })
        }).then((r) => { S.status.simTalkbackActive = r.simTalkbackActive; renderEmbeddedDucking(el); }).catch(() => {});
      };
    }

    updateDuckingVisuals();
  }

  function syncDuckingDomInPlace() {
    const el = document.getElementById('st-embedded-page');
    if (!el || S.embeddedKey !== 'ducking') return;
    if (S.duckDragging) return;
    const activeEl = document.activeElement;
    const isEditingInput = activeEl && activeEl.tagName === 'INPUT' && el.contains(activeEl);
    if (!isEditingInput) renderEmbeddedDucking(el);
  }

  // ---------- ABA 3: CONFIG. -> PERFIS (INCLUINDO CANAIS VISÍVEIS E ORDEM DO MODO MÚSICO!) ----------
  function renderEmbeddedProfiles(el) {
    const isAdmin = !S.profile || S.profile.isAdmin || S.profile.permissions.all;
    const auxes = S.catalog.auxes || [];
    const auxChs = (S.catalog.channels || []).filter((c) => c.hasAux);
    const pf = S.profileForm;
    if (!Array.isArray(pf.visibleChannels)) pf.visibleChannels = [];
    const baseLan = (S.network.ips && S.network.ips[0])
      ? `http://${S.network.ips[0]}:${S.network.port}/mixer.html`
      : `${location.origin}/mixer.html`;

    const chNameById = (id) => {
      const live = typeof window.getValue === 'function' && window.getValue(`${id}.name`);
      if (live) return live;
      const found = auxChs.find((c) => c.id === id);
      return found ? found.name : id;
    };

    el.innerHTML = `
      <div class="ui-grid-2">
        <div class="ui-section">
          <div class="ui-section-title"><span>PERFIS DE USUÁRIO (BLOQUEIO NO SERVIDOR)</span></div>
          <div class="ui-help">Perfis restritos a Aux (Músicos) abrem em <b>Modo Limpo</b>: tela cheia mostrando apenas a mix e o master do Aux dele, na ordem de canais que você escolher!</div>
          ${S.profiles.map((p) => {
            const isAct = S.profile && S.profile.id === p.id;
            const link = `${baseLan}?profile=${encodeURIComponent(p.id)}`;
            const visCount = (p.permissions.visibleChannels || []).length;
            const desc = p.permissions.all
              ? 'ACESSO TOTAL (ADMIN)'
              : [
                  p.permissions.master ? 'MASTER' : null,
                  p.permissions.mixLevels ? 'PA' : null,
                  p.permissions.smartMutes ? 'MUTE GROUPS' : null,
                  p.permissions.ducking ? 'DUCKING' : null,
                  p.permissions.allowedAuxes.length
                    ? 'AUX: ' + p.permissions.allowedAuxes.map((a) => (window.getValue && window.getValue(`a.${a}.name`)) || `AUX ${a + 1}`).join(', ')
                    : null,
                  visCount > 0 ? `${visCount} canais ordenados` : null
                ].filter(Boolean).join(' • ') || 'SOMENTE LEITURA';
            const isEditingThis = S.editingProfileId === p.id;
            return `
              <div class="ui-list-row" style="${isEditingThis ? 'border-color:#29b6f6;background:rgba(41,182,246,0.12)' : ''}">
                <div style="flex:1;min-width:0">
                  <div style="font-size:15px;color:#fff">
                    <span class="st-dot" style="background:${escapeHtml(p.color)};margin-right:6px"></span>
                    ${escapeHtml(p.name)} ${p.hasPin ? '🔒' : ''} ${isAct ? '<span style="color:#66bb6a">(ATIVO)</span>' : ''} ${isEditingThis ? '<span style="color:#7ee3ff">(EDITANDO)</span>' : ''}
                  </div>
                  <div class="ui-help" style="margin:2px 0 0">${escapeHtml(desc)}</div>
                </div>
                ${!isAct ? `<button type="button" class="ui-btn sm on-blue" data-pf-use="${escapeHtml(p.id)}">ENTRAR</button>` : ''}
                <button type="button" class="ui-btn sm on-yellow" data-pf-qr="${escapeHtml(p.id)}">QR CODE</button>
                <button type="button" class="ui-btn sm" data-pf-link="${escapeHtml(link)}">COPIAR LINK</button>
                ${S.remote && S.remote.status === 'running' && S.remote.url && S.remote.url.startsWith('https://')
                  ? `<button type="button" class="ui-btn sm on-green" data-pf-link="${escapeHtml(`${S.remote.url}/mixer.html?profile=${encodeURIComponent(p.id)}`)}">LINK REMOTO</button>`
                  : ''}
                ${isAdmin ? `<button type="button" class="ui-btn sm ${isEditingThis ? 'on-blue' : ''}" data-pf-edit="${escapeHtml(p.id)}">EDITAR</button>` : ''}
                ${isAdmin && p.id !== 'admin' ? `<button type="button" class="ui-btn sm on-red" data-pf-del="${escapeHtml(p.id)}">X</button>` : ''}
              </div>
            `;
          }).join('')}
        </div>

        ${isAdmin ? `
          <div class="ui-section">
            <div class="ui-section-title">
              <span>${S.editingProfileId ? `EDITANDO PERFIL: ${escapeHtml(pf.name || S.editingProfileId)}` : 'CRIAR NOVO PERFIL'}</span>
              ${S.editingProfileId ? '<button type="button" class="ui-btn sm" id="st-pf-new">+ NOVO PERFIL</button>' : ''}
            </div>
            <div class="ui-row">
              <input class="ui-input" id="st-pf-name" value="${escapeHtml(pf.name)}" placeholder="Ex: Músico Violão" style="flex:1">
              <input class="ui-input" id="st-pf-pin" value="${escapeHtml(pf.pin)}" placeholder="${pf.clearPin ? 'PIN será removido' : 'PIN (opcional)'}" style="width:120px">
              ${S.editingProfileId && (S.profiles.find((x) => x.id === S.editingProfileId)?.hasPin) ? `<button type="button" class="ui-btn sm ${pf.clearPin ? 'on-red' : ''}" id="st-pf-clrpin" title="Remover PIN deste perfil">${pf.clearPin ? 'REMOVER PIN: SIM' : 'LIMPAR PIN'}</button>` : ''}
              <input type="color" class="ui-input" id="st-pf-color" value="${safeColor(pf.color, '#66bb6a')}" style="width:48px;padding:2px">
            </div>

            <div class="ui-lbl" style="margin:6px 0">PERMISSÕES COMBINÁVEIS:</div>
            <div class="ui-ch-grid" style="grid-template-columns:repeat(auto-fill, minmax(115px, 1fr))">
              ${[
                ['all', 'ACESSO TOTAL'], ['master', 'MASTER PA'], ['mixLevels', 'FADERS PA'],
                ['mixProc', 'EQ / COMP / GATE'], ['gain', 'GAIN / +48V'], ['player', 'PLAYER / REC'],
                ['snapshots', 'SNAPSHOTS'], ['smartMutes', 'MUTE GROUPS'], ['ducking', 'DUCKING'],
                ['presets', 'PRESETS'], ['copyTools', 'CÓPIA RÁPIDA'], ['backups', 'BACKUPS']
              ].map(([k, lbl]) => `<button type="button" class="ui-ch-btn ${pf[k] ? 'active-blue' : ''}" data-pf-perm="${k}">${lbl}</button>`).join('')}
            </div>

            <div class="ui-lbl" style="margin:6px 0">AUXES PERMITIDOS (VOLUMES / MUTE):</div>
            <div class="ui-ch-grid">
              ${auxes.map((a) => {
                const nm = (window.getValue && window.getValue(`a.${a.index}.name`)) || a.name;
                return `<button type="button" class="ui-ch-btn aux-color ${pf.allowedAuxes.includes(a.index) ? 'active-green' : ''}" data-pf-aux="${a.index}">${escapeHtml(nm)}</button>`;
              }).join('')}
            </div>

            <div class="ui-lbl" style="margin:6px 0">AUXES COM PERMISSÃO DE EQ / COMP / GATE:</div>
            <div class="ui-ch-grid">
              ${auxes.map((a) => {
                const nm = (window.getValue && window.getValue(`a.${a.index}.name`)) || a.name;
                return `<button type="button" class="ui-ch-btn aux-color ${pf.allowedAuxProc.includes(a.index) ? 'active-blue' : ''}" data-pf-auxp="${a.index}">EQ ${escapeHtml(nm)}</button>`;
              }).join('')}
            </div>

            <div class="ui-section-title" style="margin-top:10px">
              <span>CANAIS VISÍVEIS E ORDEM NO MODO MÚSICO (${pf.visibleChannels.length ? pf.visibleChannels.length + ' SELEC.' : 'TODOS'})</span>
              ${pf.visibleChannels.length ? '<button type="button" class="ui-btn sm on-red" id="st-pf-clrvis">MOSTRAR TODOS</button>' : ''}
            </div>
            <div class="ui-help">Deixe vazio para mostrar todos os canais, ou clique abaixo nos canais que o músico deve ver e ordene com <b>⤒ ▲ ▼</b>:</div>
            <div class="ui-ch-grid" style="max-height:130px;overflow-y:auto">
              ${auxChs.map((c) => {
                const nm = chNameById(c.id);
                const on = pf.visibleChannels.includes(c.id);
                return `<button type="button" class="ui-ch-btn ${on ? 'active-green' : ''}" data-pf-vis="${escapeHtml(c.id)}">${escapeHtml(nm)}</button>`;
              }).join('')}
            </div>

            ${pf.visibleChannels.length ? `
              <div class="st-order-list" style="max-height:175px;margin-bottom:10px">
                ${pf.visibleChannels.map((chId, pos) => `
                  <div class="st-order-item" style="--item-color:#66bb6a">
                    <span class="st-order-num">${pos + 1}</span>
                    <span class="st-order-name">${escapeHtml(chNameById(chId))}</span>
                    <div class="st-order-btns">
                      <button type="button" class="st-ord-btn" data-pfv-top="${pos}" title="Início">⤒</button>
                      <button type="button" class="st-ord-btn" data-pfv-up="${pos}" title="Subir">▲</button>
                      <button type="button" class="st-ord-btn" data-pfv-dn="${pos}" title="Descer">▼</button>
                      <button type="button" class="st-ord-btn del" data-pfv-rm="${pos}" title="Remover">✕</button>
                    </div>
                  </div>
                `).join('')}
              </div>
            ` : ''}

            <div style="display:flex;justify-content:flex-end;margin-top:8px">
              <button type="button" class="ui-btn on-green" id="st-pf-save">${S.editingProfileId ? 'SALVAR ALTERAÇÕES' : 'CRIAR PERFIL'}</button>
            </div>
          </div>
        ` : ''}
      </div>
    `;

    el.querySelectorAll('[data-pf-use]').forEach((b) => (b.onclick = () => switchProfile(b.getAttribute('data-pf-use'))));
    el.querySelectorAll('[data-pf-qr]').forEach((b) => {
      b.onclick = () => {
        const p = S.profiles.find((x) => x.id === b.getAttribute('data-pf-qr'));
        if (p) openProfileQrModal(p);
      };
    });
    el.querySelectorAll('[data-pf-link]').forEach((b) => {
      b.onclick = () => {
        const u = b.getAttribute('data-pf-link');
        copyTextToClipboard(u, `Link copiado: ${u}`);
      };
    });

    if (isAdmin) {
      el.querySelectorAll('[data-pf-edit]').forEach((b) => {
        b.onclick = () => {
          const p = S.profiles.find((x) => x.id === b.getAttribute('data-pf-edit'));
          if (!p) return;
          S.editingProfileId = p.id;
          S.profileForm = Object.assign({ name: p.name, pin: '', clearPin: false, color: safeColor(p.color, '#66bb6a') }, p.permissions, {
            allowedAuxes: [...(p.permissions.allowedAuxes || [])],
            allowedAuxProc: [...(p.permissions.allowedAuxProc || [])],
            visibleChannels: [...(p.permissions.visibleChannels || [])]
          });
          renderEmbeddedProfiles(el);
        };
      });
      el.querySelectorAll('[data-pf-del]').forEach((b) => {
        b.onclick = async () => {
          const delId = b.getAttribute('data-pf-del');
          const pObj = S.profiles.find((x) => x.id === delId);
          const ok = await openModal({
            title: 'EXCLUIR PERFIL',
            text: `Deseja excluir permanentemente o perfil "${pObj ? pObj.name : delId}"?`,
            confirmLabel: 'Excluir',
            danger: true
          });
          if (!ok) return;
          apiFetch(`/api/profiles/${encodeURIComponent(delId)}`, { method: 'DELETE' }).then(() => {
            if (S.editingProfileId === delId) S.editingProfileId = null;
            showToast('Perfil excluído', 'info', 1500);
            loadBootstrap();
          }).catch(() => {});
        };
      });
      const nbtn = document.getElementById('st-pf-new');
      if (nbtn) {
        nbtn.onclick = () => {
          S.editingProfileId = null;
          S.profileForm = {
            name: '', pin: '', clearPin: false, color: '#66bb6a',
            all: false, master: false, mixLevels: false, mixProc: false, gain: false,
            player: false, snapshots: false, smartMutes: false, ducking: false,
            presets: false, copyTools: false, backups: false,
            allowedAuxes: [0], allowedAuxProc: [], visibleChannels: []
          };
          renderEmbeddedProfiles(el);
        };
      }
      document.getElementById('st-pf-name').oninput = (e) => (S.profileForm.name = e.target.value);
      document.getElementById('st-pf-pin').oninput = (e) => {
        S.profileForm.pin = e.target.value;
        if (e.target.value) S.profileForm.clearPin = false;
      };
      const clrPinBtn = document.getElementById('st-pf-clrpin');
      if (clrPinBtn) {
        clrPinBtn.onclick = () => {
          S.profileForm.clearPin = !S.profileForm.clearPin;
          if (S.profileForm.clearPin) S.profileForm.pin = '';
          renderEmbeddedProfiles(el);
        };
      }
      document.getElementById('st-pf-color').oninput = (e) => (S.profileForm.color = e.target.value);
      el.querySelectorAll('[data-pf-perm]').forEach((b) => {
        b.onclick = () => { const k = b.getAttribute('data-pf-perm'); S.profileForm[k] = !S.profileForm[k]; renderEmbeddedProfiles(el); };
      });
      el.querySelectorAll('[data-pf-aux]').forEach((b) => {
        b.onclick = () => {
          const idx = Number(b.getAttribute('data-pf-aux'));
          if (S.profileForm.allowedAuxes.includes(idx)) S.profileForm.allowedAuxes = S.profileForm.allowedAuxes.filter((x) => x !== idx);
          else S.profileForm.allowedAuxes.push(idx);
          renderEmbeddedProfiles(el);
        };
      });
      el.querySelectorAll('[data-pf-auxp]').forEach((b) => {
        b.onclick = () => {
          const idx = Number(b.getAttribute('data-pf-auxp'));
          if (S.profileForm.allowedAuxProc.includes(idx)) S.profileForm.allowedAuxProc = S.profileForm.allowedAuxProc.filter((x) => x !== idx);
          else S.profileForm.allowedAuxProc.push(idx);
          renderEmbeddedProfiles(el);
        };
      });
      const clrVis = document.getElementById('st-pf-clrvis');
      if (clrVis) clrVis.onclick = () => { S.profileForm.visibleChannels = []; renderEmbeddedProfiles(el); };
      el.querySelectorAll('[data-pf-vis]').forEach((b) => {
        b.onclick = () => {
          const id = b.getAttribute('data-pf-vis');
          if (S.profileForm.visibleChannels.includes(id)) S.profileForm.visibleChannels = S.profileForm.visibleChannels.filter((x) => x !== id);
          else S.profileForm.visibleChannels.push(id);
          renderEmbeddedProfiles(el);
        };
      });
      el.querySelectorAll('[data-pfv-top]').forEach((b) => {
        b.onclick = () => { const i = Number(b.getAttribute('data-pfv-top')); if (i > 0) { const [x] = S.profileForm.visibleChannels.splice(i, 1); S.profileForm.visibleChannels.unshift(x); renderEmbeddedProfiles(el); } };
      });
      el.querySelectorAll('[data-pfv-up]').forEach((b) => {
        b.onclick = () => { const i = Number(b.getAttribute('data-pfv-up')); if (i > 0) { const a = S.profileForm.visibleChannels; [a[i - 1], a[i]] = [a[i], a[i - 1]]; renderEmbeddedProfiles(el); } };
      });
      el.querySelectorAll('[data-pfv-dn]').forEach((b) => {
        b.onclick = () => { const i = Number(b.getAttribute('data-pfv-dn')); const a = S.profileForm.visibleChannels; if (i < a.length - 1) { [a[i + 1], a[i]] = [a[i], a[i + 1]]; renderEmbeddedProfiles(el); } };
      });
      el.querySelectorAll('[data-pfv-rm]').forEach((b) => {
        b.onclick = () => { const i = Number(b.getAttribute('data-pfv-rm')); S.profileForm.visibleChannels.splice(i, 1); renderEmbeddedProfiles(el); };
      });

      document.getElementById('st-pf-save').onclick = () => {
        const f = S.profileForm;
        const payload = {
          id: S.editingProfileId || undefined,
          name: f.name || 'Novo Perfil',
          color: f.color,
          permissions: {
            all: f.all, master: f.master, mixLevels: f.mixLevels, mixProc: f.mixProc,
            gain: f.gain, player: f.player, snapshots: f.snapshots, smartMutes: f.smartMutes,
            ducking: f.ducking, presets: f.presets, copyTools: f.copyTools, backups: f.backups,
            allowedAuxes: f.allowedAuxes, allowedAuxProc: f.allowedAuxProc,
            visibleChannels: f.visibleChannels
          }
        };
        if (f.clearPin) payload.pin = '';
        else if (f.pin !== '' || !S.editingProfileId) payload.pin = f.pin;
        apiFetch('/api/profiles', { method: 'POST', body: JSON.stringify(payload) }).then((res) => {
          if (res && res.savedId) S.editingProfileId = res.savedId;
          S.profileForm.clearPin = false;
          showToast('Alterações salvas no perfil!', 'success', 1800);
          loadBootstrap();
        }).catch(() => {});
      };
    }
  }

  // ==================== 5. VÃO METÁLICO LIVRE DA TOPNAV ====================
  // ==================== RELÓGIO ESPELHADO PRETO (7-SEGMENTOS BRANCOS) ====================
  function drawMirrorClockTo(cv, rw, rh) {
    if (!cv) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;

    const dpr = 2;
    if (cv.width !== rw * dpr || cv.height !== rh * dpr) {
      cv.width = rw * dpr;
      cv.height = rh * dpr;
    }

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rw, rh);

    const drawRR = (x, y, w, h, r) => {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + w - r, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r);
      ctx.lineTo(x + w, y + h - r);
      ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      ctx.lineTo(x + r, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - r);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.closePath();
    };

    ctx.save();
    drawRR(0, 0, rw, rh, 4);
    ctx.clip();

    const bg = ctx.createLinearGradient(0, 0, rw, rh);
    bg.addColorStop(0, '#060709');
    bg.addColorStop(0.5, '#111318');
    bg.addColorStop(1, '#08090c');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, rw, rh);

    const gl = ctx.createLinearGradient(rw * 0.3, 0, rw, rh);
    gl.addColorStop(0, 'rgba(255,255,255,0.15)');
    gl.addColorStop(0.45, 'rgba(255,255,255,0.05)');
    gl.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.beginPath();
    ctx.moveTo(rw * 0.32, 0);
    ctx.lineTo(rw, 0);
    ctx.lineTo(rw, rh);
    ctx.lineTo(rw * 0.55, rh);
    ctx.closePath();
    ctx.fillStyle = gl;
    ctx.fill();

    const SEG = {
      '0': [1, 1, 1, 1, 1, 1, 0], '1': [0, 1, 1, 0, 0, 0, 0],
      '2': [1, 1, 0, 1, 1, 0, 1], '3': [1, 1, 1, 1, 0, 0, 1],
      '4': [0, 1, 1, 0, 0, 1, 1], '5': [1, 0, 1, 1, 0, 1, 1],
      '6': [1, 0, 1, 1, 1, 1, 1], '7': [1, 1, 1, 0, 0, 0, 0],
      '8': [1, 1, 1, 1, 1, 1, 1], '9': [1, 1, 1, 1, 0, 1, 1]
    };
    const drawH = (x, y, len, t) => {
      const k = t / 2;
      ctx.beginPath();
      ctx.moveTo(x + k, y); ctx.lineTo(x + len - k, y); ctx.lineTo(x + len, y + k);
      ctx.lineTo(x + len - k, y + t); ctx.lineTo(x + k, y + t); ctx.lineTo(x, y + k);
      ctx.closePath(); ctx.fill();
    };
    const drawV = (x, y, len, t) => {
      const k = t / 2;
      ctx.beginPath();
      ctx.moveTo(x + k, y); ctx.lineTo(x + t, y + k); ctx.lineTo(x + t, y + len - k);
      ctx.lineTo(x + k, y + len); ctx.lineTo(x, y + len - k); ctx.lineTo(x, y + k);
      ctx.closePath(); ctx.fill();
    };
    const drawDigit = (ch, dx, dy, dw, dh) => {
      const segs = SEG[ch] || SEG['0'];
      const t = Math.max(2.6, dh * 0.115);
      const g = Math.max(0.75, dh * 0.032);
      const half = dh / 2;
      const hLen = dw - t - g * 2;
      const vLen = half - t / 2 - g * 2;
      const drawOne = (i) => {
        switch (i) {
          case 0: drawH(dx + t / 2 + g, dy, hLen, t); break;
          case 1: drawV(dx + dw - t, dy + t / 2 + g, vLen, t); break;
          case 2: drawV(dx + dw - t, dy + half + g, vLen, t); break;
          case 3: drawH(dx + t / 2 + g, dy + dh - t, hLen, t); break;
          case 4: drawV(dx, dy + half + g, vLen, t); break;
          case 5: drawV(dx, dy + t / 2 + g, vLen, t); break;
          case 6: drawH(dx + t / 2 + g, dy + half - t / 2, hLen, t); break;
        }
      };
      ctx.shadowBlur = 0;
      ctx.fillStyle = 'rgba(255,255,255,0.035)';
      for (let i = 0; i < 7; i++) if (!segs[i]) drawOne(i);
      ctx.shadowColor = 'rgba(255,255,255,0.32)';
      ctx.shadowBlur = 3;
      ctx.fillStyle = '#f2f5fa';
      for (let i = 0; i < 7; i++) if (segs[i]) drawOne(i);
    };

    const now = new Date();
    const pad2 = (n) => (n < 10 ? '0' + n : '' + n);
    const hh = pad2(now.getHours());
    const mm = pad2(now.getMinutes());
    const blink = (now.getSeconds() % 2) === 0;
    const dH = Math.round(rh * 0.72);
    const dW = Math.round(dH * 0.62);
    const dY = Math.round((rh - dH) / 2);
    const midX = rw / 2;
    const colonGap = Math.round(dW * 0.45);
    const digitGap = Math.round(dW * 0.28);

    drawDigit(hh[0], midX - colonGap - dW * 2 - digitGap, dY, dW, dH);
    drawDigit(hh[1], midX - colonGap - dW, dY, dW, dH);
    drawDigit(mm[0], midX + colonGap, dY, dW, dH);
    drawDigit(mm[1], midX + colonGap + dW + digitGap, dY, dW, dH);

    ctx.shadowColor = blink ? 'rgba(255,255,255,0.45)' : 'transparent';
    ctx.shadowBlur = blink ? 4 : 0;
    ctx.fillStyle = blink ? '#f2f5fa' : 'rgba(242,245,250,0.22)';
    ctx.beginPath();
    ctx.arc(midX, rh / 2 - rh * 0.15, 1.9, 0, Math.PI * 2);
    ctx.arc(midX, rh / 2 + rh * 0.15, 1.9, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    drawRR(0.5, 0.5, rw - 1, rh - 1, 4);
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#2d323c';
    ctx.stroke();
    ctx.restore();
  }

  function drawTopNavMirrorClock() {
    const deckOpen = document.getElementById('st-portrait-deck')?.classList.contains('open');
    if (deckOpen) {
      drawMirrorClockTo(document.getElementById('st-pt-clock'), 104, 34);
    } else {
      drawMirrorClockTo(document.getElementById('st-nav-clock'), 112, 36);
    }
  }

  // ==================== MODAL DE PRESETS (PA E LIVE) DENTRO DO PAINEL RETRATO ====================
  function openPortraitPresetsModal(kind) {
    const backdrop = document.getElementById('st-mixpr-backdrop');
    const modal = document.getElementById('st-mixpr-modal');
    if (!backdrop || !modal) return;

    const isLive = kind === 'live';
    const liveAuxIdx = Number(S.liveHudCfg.liveMixAux ?? S.liveHudCfg.auxLeft ?? 8);
    const auxStrip = Array.isArray(window.auxStrips) ? window.auxStrips[liveAuxIdx] : null;
    const liveName = (auxStrip && typeof auxStrip.getName === 'function' ? auxStrip.getName() : `AUX ${liveAuxIdx + 1}`);
    const presetType = isLive ? `chaux_${liveAuxIdx}` : 'chm';
    const title = isLive ? `PRESETS DA LIVE (${liveName})` : 'PRESETS DO PA (MAIN)';

    const closeModal = () => backdrop.classList.remove('open');

    const loadList = () => {
      modal.innerHTML = `
        <div class="st-tap-header" style="border-bottom-color:${isLive ? '#d6c25b' : '#32b6e2'}">
          <div class="st-tap-title" style="color:${isLive ? '#e2c94b' : '#7ee3ff'}">${escapeHtml(title)}</div>
          <button type="button" class="ui-btn sm on-red" id="st-prp-x">✕</button>
        </div>
        <div class="ui-row" style="margin-bottom:4px">
          <input class="ui-input" id="st-prp-name" placeholder="Nome para salvar novo preset..." style="flex:1">
          <button type="button" class="ui-btn sm on-green" id="st-prp-save">SALVAR</button>
        </div>
        <div class="st-mixpr-list" id="st-prp-list"><div class="ui-help">Carregando presets...</div></div>
        <div style="display:flex;justify-content:flex-end;margin-top:4px">
          <button type="button" class="ui-btn sm" id="st-prp-close">FECHAR</button>
        </div>
      `;
      document.getElementById('st-prp-x').onclick = closeModal;
      document.getElementById('st-prp-close').onclick = closeModal;
      backdrop.onclick = (e) => { if (e.target === backdrop) closeModal(); };

      const doSavePrp = () => {
        const name = (document.getElementById('st-prp-name').value || '').trim();
        if (!name) { showToast('Digite um nome para o preset', 'warn'); return; }
        let data = null;
        if (!isLive && window.masterWidget && typeof window.masterWidget.savePreset === 'function') {
          data = window.masterWidget.savePreset();
        } else if (isLive && auxStrip && window.mixerWidget && typeof window.mixerWidget.savePreset === 'function') {
          const prevSel = window.selectedStrip;
          window.selectedStrip = auxStrip;
          try { data = window.mixerWidget.savePreset(); } finally { window.selectedStrip = prevSel; }
        }
        if (!data) { showToast('Não foi possível capturar os parâmetros agora', 'error'); return; }
        apiFetch('/api/native-presets/save', {
          method: 'POST',
          body: JSON.stringify({ type: presetType, name, data })
        }).then(() => {
          showToast(`Preset "${name}" salvo!`, 'success', 1800);
          loadList();
        }).catch(() => {});
      };
      document.getElementById('st-prp-save').onclick = doSavePrp;
      const prpInp = document.getElementById('st-prp-name');
      if (prpInp) prpInp.onkeydown = (e) => { if (e.key === 'Enter') doSavePrp(); };

      apiFetch(`/api/native-presets?type=${encodeURIComponent(presetType)}`).then((res) => {
        const listEl = document.getElementById('st-prp-list');
        if (!listEl) return;
        const names = (res && Array.isArray(res.names)) ? res.names : [];
        if (!names.length) {
          listEl.innerHTML = '<div class="ui-help">Nenhum preset salvo aqui ainda. Digite um nome acima para salvar o estado atual!</div>';
          return;
        }
        listEl.innerHTML = names.map((nm) => `
          <div class="ui-list-row">
            <div style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:15px">${escapeHtml(nm)}</div>
            <button type="button" class="ui-btn sm on-blue" data-prp-load="${escapeHtml(nm)}">CARREGAR</button>
            <button type="button" class="ui-btn sm on-red" data-prp-del="${escapeHtml(nm)}">✕</button>
          </div>
        `).join('');

        listEl.querySelectorAll('[data-prp-load]').forEach((b) => {
          b.onclick = () => {
            const nm = b.getAttribute('data-prp-load');
            apiFetch(`/api/native-presets/read?type=${encodeURIComponent(presetType)}&name=${encodeURIComponent(nm)}`).then((r) => {
              if (!r || !r.data) return;
              if (!isLive && window.masterWidget && typeof window.masterWidget.loadPreset === 'function') {
                window.masterWidget.loadPreset(r.data, nm);
              } else if (isLive && auxStrip && window.mixerWidget && typeof window.mixerWidget.loadPreset === 'function') {
                const prevSel = window.selectedStrip;
                window.selectedStrip = auxStrip;
                try { window.mixerWidget.loadPreset(r.data, nm); } finally { window.selectedStrip = prevSel; }
              }
              syncPortraitDeck(true);
              closeModal();
            }).catch(() => {});
          };
        });

        listEl.querySelectorAll('[data-prp-del]').forEach((b) => {
          b.onclick = async () => {
            const nm = b.getAttribute('data-prp-del');
            const ok = await openModal({ title: 'EXCLUIR PRESET', text: `Excluir o preset "${nm}"?`, confirmLabel: 'Excluir', danger: true });
            if (ok) {
              apiFetch(`/api/native-presets?type=${encodeURIComponent(presetType)}&name=${encodeURIComponent(nm)}`, { method: 'DELETE' })
                .then(() => { showToast(`Preset "${nm}" excluído`, 'info', 1400); loadList(); })
                .catch(() => {});
            }
          };
        });
      }).catch(() => {});
    };

    backdrop.classList.add('open');
    loadList();
  }

  // ==================== PAINEL RÁPIDO NO MODO RETRATO (NO LUGAR DO MORE ME) ====================
  function syncPortraitDeck(forceRender = false) {
    const deck = document.getElementById('st-portrait-deck');
    const backBtn = document.getElementById('st-portrait-reopen');
    if (!deck) return;
    const isPortNow = typeof window.isPortrait === 'boolean'
      ? window.isPortrait
      : (window.innerHeight > window.innerWidth);
    if (!isPortNow) {
      S.portraitDismissed = false;
      if (deck.classList.contains('open')) deck.classList.remove('open');
      if (backBtn) backBtn.style.display = 'none';
      return;
    }
    if (!S.portraitDeck || isMusicianOnlyProfile() || !window.guiReady) {
      if (deck.classList.contains('open')) deck.classList.remove('open');
      if (backBtn) backBtn.style.display = 'none';
      return;
    }
    if (S.portraitDismissed) {
      if (deck.classList.contains('open')) deck.classList.remove('open');
      if (backBtn) {
        backBtn.style.display = 'inline-flex';
        backBtn.onclick = () => {
          S.portraitDismissed = false;
          syncPortraitDeck(true);
        };
      }
      return;
    }
    if (backBtn) backBtn.style.display = 'none';
    if (window.E_MODE && window.mode === window.E_MODE.MOREME && typeof window.setMode === 'function') {
      window.setMode(window.E_MODE.MIX);
    }

    if (!deck.classList.contains('open')) deck.classList.add('open');

    const mgMask = window.getValue ? Number(window.getValue('mgmask') || 0) : 0;
    const customMgSig = (S.nativeMutes || []).map((g) => (g && g.active ? '1' : '0')).join('');
    const mgNamesSig = [0, 1, 2, 3, 4, 5].map((i) => (window.getValue && window.getValue(`mg.${i}.name`)) || '').join(',');
    const dimPa = window.getValue ? Number(window.getValue('m.dim') || 0) : 0;
    const isRec = window.getValue ? Number(window.getValue('var.isRecording') || 0) : 0;
    const recPresent = window.getValue ? Number(window.getValue('var.present') || 0) : 0;
    const recBusy = window.getValue ? Number(window.getValue('var.recBusy') || 0) : 0;
    const vipPaM = S.actions.isVipPaMuted ? S.actions.isVipPaMuted() : false;
    const vipLiveM = S.actions.isVipLiveMuted ? S.actions.isVipLiveMuted() : false;
    const vipNm = S.actions.getVipChannelName ? S.actions.getVipChannelName() : 'PASTOR';
    const vipStep = Number((S.vipMic && S.vipMic.stepDb) || 2);
    const duckEn = Boolean(S.ducking && S.ducking.config && S.ducking.config.enabled);
    const sig = `${mgMask}|${customMgSig}|${mgNamesSig}|${dimPa}|${isRec}|${recPresent}|${recBusy}|${vipPaM}|${vipLiveM}|${vipNm}|${vipStep}|${S.ambientRuntime.mode}|${duckEn}|${S.status.mode}|${S.status.connected}`;

    if (forceRender || S.portraitSig !== sig) {
      S.portraitSig = sig;
      renderPortraitDeck(deck);
    }
  }

  function renderPortraitDeck(deck) {
    const dotCls = !S.status.connected ? 'err' : S.status.mode === 'live' ? 'live' : 'sim';
    const modeLbl = S.status.mode === 'live' ? (S.status.connected ? 'LIVE' : 'OFF') : 'SIM';
    const vipNm = S.actions.getVipChannelName ? S.actions.getVipChannelName() : 'PASTOR';
    const vipStep = Number((S.vipMic && S.vipMic.stepDb) || 2);
    const vipPaM = S.actions.isVipPaMuted ? S.actions.isVipPaMuted() : false;
    const vipLiveM = S.actions.isVipLiveMuted ? S.actions.isVipLiveMuted() : false;
    const mgMask = window.getValue ? Number(window.getValue('mgmask') || 0) : 0;
    const fxMuted = typeof window.checkBit === 'function' && typeof window.MUTEFX_BIT_IDX === 'number'
      ? window.checkBit(mgMask, window.MUTEFX_BIT_IDX) : false;
    const dimPa = window.getValue ? Boolean(Number(window.getValue('m.dim') || 0)) : false;
    const isRec = window.getValue ? Boolean(Number(window.getValue('var.isRecording') || 0)) : false;
    const recDis = window.getValue ? (Number(window.getValue('var.present') || 0) === 0 || Number(window.getValue('var.recBusy') || 0) > 0.5) : true;
    const duckEn = Boolean(S.ducking && S.ducking.config && S.ducking.config.enabled);

    const mgList = [];
    for (let i = 0; i < 6; i++) {
      const nm = (window.getValue && window.getValue(`mg.${i}.name`)) || `MUTE ${i + 1}`;
      const on = typeof window.getMGroupState === 'function' ? Boolean(window.getMGroupState(i)) : false;
      mgList.push({ i, nm, on });
    }

    deck.innerHTML = `
      <div class="st-pt-top">
        <canvas id="st-pt-clock" width="208" height="68"></canvas>
        <span class="st-nav-pill" style="height:34px;font-size:12px">
          <span class="st-dot ${dotCls}"></span>
          ${modeLbl} <span id="st-pt-ping" class="${S.pingMs == null ? '' : S.pingMs < 80 ? 'st-ping-ok' : S.pingMs < 220 ? 'st-ping-warn' : 'st-ping-bad'}">${S.pingMs != null ? `· ${S.pingMs}ms` : ''}</span>
        </span>
        <div class="st-pt-top-right">
          <button type="button" class="st-pt-btn sm" id="st-pt-fs" title="Tela Cheia">⛶</button>
          <button type="button" class="st-pt-btn sm on-blue" id="st-pt-mix">MIX</button>
        </div>
      </div>

      <div class="st-pt-card">
        <div class="st-pt-title"><span>MIC VIP · ${escapeHtml(vipNm)}</span><span style="color:#ffd54f">±${vipStep} dB</span></div>
        <div class="st-pt-vip-row">
          <button type="button" class="st-pt-btn" id="st-pt-pamin">−${vipStep} dB</button>
          <button type="button" class="st-pt-btn ${vipPaM ? 'on-red' : 'on-green'}" id="st-pt-pamute">${vipPaM ? 'PA MUTADO' : 'PA ABERTO'}</button>
          <button type="button" class="st-pt-btn" id="st-pt-paplus">+${vipStep} dB</button>
        </div>
        <div class="st-pt-vip-row">
          <button type="button" class="st-pt-btn" id="st-pt-lvmin">−${vipStep} dB</button>
          <button type="button" class="st-pt-btn ${vipLiveM ? 'on-red' : 'on-gold'}" id="st-pt-lvmute">${vipLiveM ? 'LIVE MUTADO' : 'LIVE ABERTO'}</button>
          <button type="button" class="st-pt-btn" id="st-pt-lvplus">+${vipStep} dB</button>
        </div>
      </div>

      <div class="st-pt-card">
        <div class="st-pt-title"><span>MUTE GROUPS</span></div>
        <div class="st-pt-grid-3">
          ${mgList.map((m) => `
            <button type="button" class="st-pt-btn ${m.on ? 'on-red' : ''}" data-pt-mg="${m.i}">${escapeHtml(m.nm)}</button>
          `).join('')}
        </div>
      </div>

      <div class="st-pt-card">
        <div class="st-pt-title"><span>EFEITOS & CONTROLES</span></div>
        <div class="st-pt-grid-2">
          <button type="button" class="st-pt-btn ${fxMuted ? 'on-blue' : ''}" id="st-pt-mfx">MUTAR FX</button>
          <button type="button" class="st-pt-btn" id="st-pt-tap">TAP TEMPO</button>
          <button type="button" class="st-pt-btn ${dimPa ? 'on-blue' : ''}" id="st-pt-dim">DIM PA</button>
          <button type="button" class="st-pt-btn ${isRec ? 'on-red' : ''}" id="st-pt-rec" ${recDis ? 'disabled' : ''}>${isRec ? '■ PARAR REC' : '● REC'}</button>
          <button type="button" class="st-pt-btn ${S.ambientRuntime.mode === 'dim' ? 'on-tur' : ''}" id="st-pt-adim">BAIXAR SOM</button>
          <button type="button" class="st-pt-btn ${S.ambientRuntime.mode === 'muted' ? 'on-red' : ''}" id="st-pt-amute">MUTE SUAVE</button>
          <button type="button" class="st-pt-btn ${duckEn ? 'on-gold' : ''}" id="st-pt-duck">DUCK: ${duckEn ? 'LIG' : 'DESL'}</button>
          <button type="button" class="st-pt-btn" id="st-pt-bkp">BACKUP</button>
        </div>
      </div>

      <div class="st-pt-grid-2" style="margin-top:auto">
        <button type="button" class="st-pt-btn on-blue" id="st-pt-presets-pa">PRESETS (PA)</button>
        <button type="button" class="st-pt-btn on-gold" id="st-pt-presets-live">PRESETS (LIVE)</button>
      </div>
    `;

    document.getElementById('st-pt-fs').onclick = toggleFullscreen;
    const dismissToMix = () => {
      S.portraitDismissed = true;
      deck.classList.remove('open');
      if (window.E_MODE && window.mode === window.E_MODE.MOREME && typeof window.setMode === 'function') {
        window.setMode(window.E_MODE.MIX);
      }
      syncPortraitDeck(false);
    };
    document.getElementById('st-pt-mix').onclick = dismissToMix;

    document.getElementById('st-pt-pamin').onclick = () => { if (S.actions.stepVipPa) S.actions.stepVipPa(-1); syncPortraitDeck(true); };
    document.getElementById('st-pt-pamute').onclick = () => { if (S.actions.toggleVipPaMute) S.actions.toggleVipPaMute(); syncPortraitDeck(true); };
    document.getElementById('st-pt-paplus').onclick = () => { if (S.actions.stepVipPa) S.actions.stepVipPa(1); syncPortraitDeck(true); };
    document.getElementById('st-pt-lvmin').onclick = () => { if (S.actions.stepVipLive) S.actions.stepVipLive(-1); syncPortraitDeck(true); };
    document.getElementById('st-pt-lvmute').onclick = () => { if (S.actions.toggleVipLiveMute) S.actions.toggleVipLiveMute(); syncPortraitDeck(true); };
    document.getElementById('st-pt-lvplus').onclick = () => { if (S.actions.stepVipLive) S.actions.stepVipLive(1); syncPortraitDeck(true); };

    deck.querySelectorAll('[data-pt-mg]').forEach((b) => {
      b.onclick = () => {
        const idx = Number(b.getAttribute('data-pt-mg'));
        if (typeof window.muteGroupToggle === 'function') window.muteGroupToggle(idx);
        setTimeout(() => syncPortraitDeck(true), 60);
      };
    });

    document.getElementById('st-pt-mfx').onclick = () => {
      if (typeof window.toggleMuteFX === 'function') window.toggleMuteFX();
      setTimeout(() => syncPortraitDeck(true), 60);
    };
    document.getElementById('st-pt-tap').onclick = () => openTapTempoModal();
    document.getElementById('st-pt-dim').onclick = () => {
      const cur = window.getValue && Number(window.getValue('m.dim') || 0);
      const next = cur ? 0 : 1;
      if (typeof window.setValue === 'function') window.setValue('m.dim', next);
      if (window.masterWidget && typeof window.regUpdate === 'function') window.regUpdate(window.masterWidget);
      redrawSidebarsGlobal();
      showToast(next ? 'DIM PA ATIVADO (volume reduzido sem mexer no fader)' : 'DIM PA DESATIVADO (volume normal)', next ? 'info' : 'success', 1500);
      syncPortraitDeck(true);
    };
    document.getElementById('st-pt-rec').onclick = () => {
      if (typeof window.toggleRec === 'function') window.toggleRec();
      setTimeout(() => syncPortraitDeck(true), 120);
    };
    document.getElementById('st-pt-adim').onclick = () => {
      if (S.actions.runAmbientFade) S.actions.runAmbientFade(S.ambientRuntime.mode === 'dim' ? 'normal' : 'dim');
      syncPortraitDeck(true);
    };
    document.getElementById('st-pt-amute').onclick = () => {
      if (S.actions.runAmbientFade) S.actions.runAmbientFade(S.ambientRuntime.mode === 'muted' ? 'normal' : 'muted');
      syncPortraitDeck(true);
    };
    document.getElementById('st-pt-duck').onclick = () => {
      const cur = Boolean(S.ducking && S.ducking.config && S.ducking.config.enabled);
      apiFetch('/api/ducking', { method: 'POST', body: JSON.stringify({ enabled: !cur }) })
        .then((r) => {
          if (r && r.config) S.ducking = { config: r.config, telemetry: r.telemetry || (S.ducking && S.ducking.telemetry) };
          showToast(!cur ? 'Auto-Ducking LIGADO' : 'Auto-Ducking DESLIGADO', !cur ? 'success' : 'info', 1400);
          if (window.slideOutWidget && typeof window.regUpdate === 'function') window.regUpdate(window.slideOutWidget);
          if (window.bmSlideOut && typeof window.regUpdate === 'function') window.regUpdate(window.bmSlideOut);
          syncPortraitDeck(true);
        })
        .catch(() => {});
    };
    document.getElementById('st-pt-bkp').onclick = () => {
      apiFetch('/api/backups', { method: 'POST', body: JSON.stringify({ label: 'rapido' }) })
        .then((r) => { S.backups = r.backups; showToast(`Backup salvo: ${r.backup.filename}`, 'success', 2200); })
        .catch(() => {});
    };
    document.getElementById('st-pt-presets-pa').onclick = () => openPortraitPresetsModal('pa');
    document.getElementById('st-pt-presets-live').onclick = () => openPortraitPresetsModal('live');

    drawMirrorClockTo(document.getElementById('st-pt-clock'), 104, 34);
  }

  function positionTopNavSlot() {
    const slot = document.getElementById('st-topnav-slot');
    if (!slot) return;
    const deckOpen = document.getElementById('st-portrait-deck')?.classList.contains('open');
    if (deckOpen || isMusicianOnlyProfile() || !window.topWidget || !window.topWidget.bSet) {
      if (slot.style.display !== 'none') slot.style.display = 'none';
      return;
    }

    const scale = getCurrentScale();
    const topH = (window.measures && window.measures.topWidgetHeight) || 64;
    let leftAnchor = window.topWidget.bSet.x + window.topWidget.bSet.w;
    if (window.topWidget.bToggle && !window.topWidget.bToggle.disabled && window.topWidget.bToggle.visible) {
      leftAnchor = Math.max(leftAnchor, window.topWidget.bToggle.x + window.topWidget.bToggle.w);
    }
    const leftEdgeLogical = leftAnchor + 12;
    const rightEdgeLogical = (window.screenWidth || window.innerWidth) - 348;
    const availLogical = rightEdgeLogical - leftEdgeLogical;

    if (availLogical < 120) {
      if (slot.style.display !== 'none') slot.style.display = 'none';
      return;
    }

    // Se o conteúdo for mais largo que o vão livre (ex: telas 1150–1550px), reduz suavemente a escala do slot para nunca invadir os botões da direita!
    const contentW = Math.max(slot.scrollWidth || 0, 1);
    const fitRatio = contentW > availLogical ? Math.max(0.62, availLogical / contentW) : 1;
    const effScale = scale * fitRatio;
    const effWidth = Math.round(availLogical / fitRatio);

    const sig = `${Math.round(leftEdgeLogical * scale)}|${effWidth}|${Math.round(effScale * 1000)}|${topH}`;
    if (slot.__stPosSig === sig && slot.style.display === 'flex') return;
    slot.__stPosSig = sig;

    const slotH = 38;
    slot.style.display = 'flex';
    slot.style.left = Math.round(leftEdgeLogical * scale) + 'px';
    slot.style.top = Math.round(((topH - slotH * fitRatio) / 2) * scale) + 'px';
    slot.style.width = effWidth + 'px';
    slot.style.height = slotH + 'px';
    slot.style.transformOrigin = 'top left';
    slot.style.transform = `scale(${effScale})`;
  }

  function renderTopNavSlot() {
    const slot = document.getElementById('st-topnav-slot');
    if (!slot) return;

    const prof = S.profile || { name: 'Admin', color: '#29b6f6', permissions: { all: true } };
    const dotCls = !S.status.connected ? 'err' : S.status.mode === 'live' ? 'live' : 'sim';
    const modeLbl = S.status.mode === 'live' ? (S.status.connected ? 'LIVE' : 'OFF') : 'SIM';
    const customLabel = (S.liveHudCfg.buttonName && S.liveHudCfg.buttonName.trim()) || 'MIX LIVE';
    const scalePct = Math.round(getCurrentScale() * 100);

    slot.innerHTML = `
      <button type="button" class="st-nav-btn live-mix-btn" id="st-nav-livemix" title="Ir direto para a Mix da Live (ou voltar ao PA)">${escapeHtml(customLabel)}</button>

      ${S.liveHudCfg.enabled ? `
        <div class="st-nav-led" id="st-nav-hud" title="Monitor de saída da Live (clique para configurar)">
          <div class="st-nav-meters">
            <div class="st-nav-track"><div class="st-nav-fill" id="st-nav-l"></div></div>
            <div class="st-nav-track"><div class="st-nav-fill" id="st-nav-r"></div></div>
          </div>
          <span class="st-nav-db" id="st-nav-db">OK</span>
        </div>
      ` : ''}

      <div class="st-nav-scale-box" title="Zoom da Interface (clique no % para AUTO)">
        <button type="button" id="st-nav-sc-minus">−</button>
        <span id="st-nav-sc-val">${scalePct}%</span>
        <button type="button" id="st-nav-sc-plus">+</button>
      </div>

      <button type="button" class="st-nav-btn" id="st-nav-fs" title="Tela Cheia">⛶</button>

      <span class="st-nav-pill" id="st-nav-prof" title="Abrir CONFIG. → PERFIS">
        <span class="st-dot" style="background:${safeColor(prof.color, '#29b6f6')}"></span>
        ${escapeHtml(prof.name)}
      </span>

      ${S.remoteClients && S.remoteClients.count > 0 ? `
        <span class="st-nav-remote" id="st-nav-remcli" title="${escapeHtml('Conectado remotamente: ' + S.remoteClients.clients.map((c) => c.profileName).join(', '))}">
          <span class="st-rdot"></span>
          🌐 ${S.remoteClients.count}
        </span>
      ` : ''}

      <span class="st-nav-pill" id="st-nav-mode" title="Abrir CONFIG. → REDE (status e latência)">
        <span class="st-dot ${dotCls}"></span>
        ${modeLbl} <span id="st-nav-ping" class="${S.pingMs == null ? '' : S.pingMs < 80 ? 'st-ping-ok' : S.pingMs < 220 ? 'st-ping-warn' : 'st-ping-bad'}">${S.pingMs != null ? `· ${S.pingMs}ms` : ''}</span>
      </span>

      <div class="st-nav-clock-wrap" title="Horário Atual">
        <canvas id="st-nav-clock" width="224" height="72"></canvas>
      </div>
    `;

    const jumpSettingsSub = (subIdx) => {
      if (!window.settingsWidget || typeof window.setMode !== 'function') return;
      window.setMode(window.E_MODE.SETTINGS);
      window.settingsWidget.setMode(3);
      if (subIdx >= 0 && window.settingsWidget.pages[3]) window.settingsWidget.pages[3].setMode(subIdx);
    };

    document.getElementById('st-nav-livemix').onclick = toggleLiveMixView;
    const hudEl = document.getElementById('st-nav-hud');
    if (hudEl) hudEl.onclick = () => { S.studioSubTab = 'live'; jumpSettingsSub(S.studioPageIdx); };
    document.getElementById('st-nav-sc-minus').onclick = () => stepZoomChannels(1);
    document.getElementById('st-nav-sc-plus').onclick = () => stepZoomChannels(-1);
    document.getElementById('st-nav-sc-val').onclick = () => applyScale(0);
    document.getElementById('st-nav-fs').onclick = toggleFullscreen;
    document.getElementById('st-nav-prof').onclick = () => jumpSettingsSub(S.profilesPageIdx);
    document.getElementById('st-nav-mode').onclick = () => jumpSettingsSub(S.networkPageIdx);
    const remCliEl = document.getElementById('st-nav-remcli');
    if (remCliEl) {
      remCliEl.onclick = async () => {
        const who = (S.remoteClients.clients || []).map((c) => c.profileName).join(', ');
        const isAdm = !S.profile || S.profile.isAdmin || S.profile.permissions.all;
        if (!isAdm) { showToast(`Acesso remoto ativo: ${who}`, 'info', 2800); return; }
        const ok = await openModal({
          title: `ACESSO REMOTO ATIVO (${S.remoteClients.count})`,
          text: `Conectado(s) pela internet agora: ${who}. Deseja desconectar todas as sessões remotas?`,
          confirmLabel: 'Desconectar Todos',
          danger: true
        });
        if (ok) apiFetch('/api/remote/revoke', { method: 'POST', body: '{}' }).then(() => showToast('Sessões remotas encerradas!', 'warn')).catch(() => {});
      };
    }

    positionTopNavSlot();
    drawTopNavMirrorClock();
    if (!window.__STUDIO_CLOCK_TIMER__) {
      window.__STUDIO_CLOCK_TIMER__ = setInterval(drawTopNavMirrorClock, 1000);
    }
    updateLiveMixButtonState();
    updateLiveHudVisuals();
  }

  function updateLiveHudVisuals() {
    const hud = document.getElementById('st-nav-hud');
    if (!hud) return;
    const d = S.liveHudData;
    const l = document.getElementById('st-nav-l');
    const r = document.getElementById('st-nav-r');
    const db = document.getElementById('st-nav-db');
    if (l) l.style.width = `${Math.min(100, Math.round(d.left * 100))}%`;
    if (r) r.style.width = `${Math.min(100, Math.round(d.right * 100))}%`;
    hud.classList.toggle('alert-clip', !!d.clip);
    hud.classList.toggle('alert-silent', !d.clip && !!d.silent);
    if (db) {
      if (d.clip) db.textContent = 'CLIP!';
      else if (d.silent) db.textContent = `MUDO ${d.silenceSecs}s`;
      else {
        const pk = Math.max(d.leftDb, d.rightDb);
        db.textContent = pk <= -75 ? '-∞' : `${Math.round(pk)}dB`;
      }
    }
  }

  function updateDuckingVisuals() {
    const tel = S.ducking.telemetry;
    if (!tel) return;
    const dbEl = document.getElementById('st-dk-db');
    const fillEl = document.getElementById('st-dk-fill');
    if (dbEl) dbEl.textContent = `${tel.triggerDb} dB`;
    if (fillEl) fillEl.style.width = `${Math.max(0, Math.min(100, ((tel.triggerDb + 70) / 70) * 100))}%`;
    const auxSt = document.getElementById('st-dk-aux-st');
    if (auxSt && tel.auxStatus && tel.auxStatus[String(S.selectedDuckAux)]) {
      const st = tel.auxStatus[String(S.selectedDuckAux)];
      auxSt.textContent = st.active ? `REDUZINDO ${st.currentReductionDb} dB` : st.enabled ? 'ARMADO' : 'DESATIVADO';
      auxSt.style.color = st.active ? '#ff7043' : st.enabled ? '#66bb6a' : '#8a92a0';
    }
  }

  // ==================== 6. LOOP PRINCIPAL, TRAVAS E SESSÃO ====================
  function hookCoreLoop() {
    if (window.settings && window.settings.customStripWidthEnabled) {
      window.settings.customStripWidthEnabled = false;
      window.settings.customStripWidth = 112;
      if (typeof window.setStripWidth === 'function') window.setStripWidth(112, false);
    }

    if (typeof window.sendMessage === 'function' && !window.__STUDIO_HOOKED_SEND__) {
      const origSend = window.sendMessage;
      window.__STUDIO_HOOKED_SEND__ = true;
      window.sendMessage = function (msg, forceNoSlave) {
        if (typeof msg === 'string' && !S.safetyBypassOnce) {
          if (S.safety.confirmPhantom && /^SETD\^(?:i|hw)\.\d+\.phantom\^1(?:\.0*)?$/.test(msg)) {
            const key = msg.split('^')[1];
            const chId = key.replace('.phantom', '');
            if (typeof window.putValue === 'function') window.putValue(key, 0);
            clearPhantomBlockVisual(key);
            forceFullMixerRedraw();
            openModal({
              title: 'CONFIRMAR +48V PHANTOM',
              text: `Deseja ativar +48V Phantom Power em ${chId.toUpperCase()}?`,
              confirmLabel: 'Ativar +48V',
              danger: true
            }).then((ok) => {
              if (ok) {
                if (typeof window.putValue === 'function') window.putValue(key, 1);
                S.safetyBypassOnce = true;
                try { origSend(msg, forceNoSlave); } finally { S.safetyBypassOnce = false; }
                forceFullMixerRedraw();
              } else {
                if (typeof window.putValue === 'function') window.putValue(key, 0);
                clearPhantomBlockVisual(key);
                forceFullMixerRedraw();
              }
            });
            return false;
          }
          if (S.safety.confirmMuteAll && msg.startsWith('SETD^mgmask^')) {
            const nextMask = parseInt(msg.split('^')[2], 10) || 0;
            const curMask = typeof window.getValue === 'function' ? (parseInt(window.getValue('mgmask'), 10) || 0) : 0;
            const bit = 1 << 23;
            if ((nextMask & bit) && !(curMask & bit)) {
              openModal({
                title: 'CONFIRMAR MUTAR TUDO',
                text: 'Isso vai mutar TODOS OS CANAIS da mesa imediatamente. Continuar?',
                confirmLabel: 'Mutar Tudo',
                danger: true
              }).then((ok) => {
                if (ok) { S.safetyBypassOnce = true; try { origSend(msg, forceNoSlave); } finally { S.safetyBypassOnce = false; } }
                else { if (typeof window.putValue === 'function') window.putValue('mgmask', curMask); forceFullMixerRedraw(); }
              });
              return false;
            }
          }
          if (
            S.safety.confirmLoadSnapshot &&
            (msg.startsWith('LOADSNAPSHOT^') || msg.startsWith('LOADSHOW^') || msg.startsWith('LOADCUE^'))
          ) {
            const label = msg.split('^').slice(1).join(' / ');
            openModal({
              title: 'CONFIRMAR CARREGAMENTO',
              text: `Carregar "${label}"? Os ajustes atuais serão substituídos.`,
              confirmLabel: 'Carregar',
              danger: true
            }).then((ok) => {
              if (ok) { S.safetyBypassOnce = true; try { origSend(msg, forceNoSlave); } finally { S.safetyBypassOnce = false; } }
            });
            return false;
          }
        }
        return origSend(msg, forceNoSlave);
      };
    }

    patchDisableMixerKeyboard();
    patchFxSendsViewGroups();
    patchMasterDoubleClick();
    patchAuxMasterLock();
    patchVisualStripLongPress();
    patchPhantomConfirmation();
    patchVividChannelColors();
    patchBigPanSlider();
    patchBigChannelMenu();
    patchTapTempoButtons();
    patchSlideoutUtilityButtons();
    patchNativeMuteGroups();
    patchNativeChannelPresets();
    patchNativeSettings();
    syncMasterLockSetting();
    enforceMusicianMode();
    positionTopNavSlot();
    updateLiveMixButtonState();
    syncEmbeddedView(false);
    syncViewsOrderPanel(false);
    syncPortraitDeck(false);

    if (typeof window.isSocketConnected === 'function' && window.isSocketConnected()) {
      if (!window.__STUDIO_SYNCED_SESSION__) {
        window.__STUDIO_SYNCED_SESSION__ = true;
        sendSessionControl();
      }
      updateRtaAutoFilter();
    } else {
      window.__STUDIO_SYNCED_SESSION__ = false;
    }
  }

  function syncMasterLockSetting() {
    if (!window.settings) return;
    const want = !!S.safety.protectMasterFader;
    if (window.settings.masterLock !== want) {
      window.settings.masterLock = want;
      if (window.masterWidget && window.masterWidget.sl) window.masterWidget.sl.locked = want;
    }
    syncAuxMasterLock();
  }

  function sendSessionControl() {
    if (typeof window.sendMessage !== 'function' || !window.isSocketConnected || !window.isSocketConnected()) return;
    S.safetyBypassOnce = true;
    try {
      window.sendMessage(`STUDIO_PROFILE^${activeProfileId}^${activeProfilePin}`, true);
      window.sendMessage(`STUDIO_VU_MS^${S.vuThrottleMs}`, true);
      if (!S.rtaAuto) window.sendMessage('STUDIO_RTA^1', true);
    } finally {
      S.safetyBypassOnce = false;
    }
  }

  function updateRtaAutoFilter() {
    if (!S.rtaAuto || typeof window.mode === 'undefined' || !window.E_MODE) return;
    const m = window.mode;
    const E = window.E_MODE;
    const bigNeedsRta = m === E.BIG && typeof window.bmMode === 'number' && window.bmMode === 1;
    const em = window.editWidget && window.editWidget.E_MODE;
    const editNeedsRta = m === E.EDIT && window.editWidget && em && (
      window.editWidget.mode === em.eqch ||
      window.editWidget.mode === em.eqaux ||
      window.editWidget.mode === em.eqm
    );
    const needRta = m === E.FULL_PEQ || m === E.FULL_GEQ || bigNeedsRta || editNeedsRta;
    if (S.lastRtaSent !== needRta) {
      S.lastRtaSent = needRta;
      S.safetyBypassOnce = true;
      try { window.sendMessage(needRta ? 'STUDIO_RTA^1' : 'STUDIO_RTA^0', true); } finally { S.safetyBypassOnce = false; }
    }
  }

  function doUndo() {
    apiFetch('/api/undo', { method: 'POST' }).then((r) => {
      if (r.ok) showToast(`Desfeito: ${r.undone}`, 'info', 1600);
      else showToast('Nada para desfazer', 'warn', 1200);
    }).catch(() => {});
  }

  function doRedo() {
    apiFetch('/api/redo', { method: 'POST' }).then((r) => {
      if (r.ok) showToast(`Refeito: ${r.redone}`, 'info', 1600);
      else showToast('Nada para refazer', 'warn', 1200);
    }).catch(() => {});
  }

  async function switchProfile(profileId) {
    const target = S.profiles.find((p) => p.id === profileId);
    if (!target) return;
    let pin = '';
    if (target.hasPin) {
      const entered = await openModal({ title: `PERFIL: ${target.name}`, text: 'Digite o PIN deste perfil:', confirmLabel: 'Entrar', askPin: true });
      if (entered === null) return;
      pin = entered;
    }
    try {
      const res = await apiFetch('/api/profiles/auth', { method: 'POST', body: JSON.stringify({ profileId, pin }) });
      if (res.ok) {
        activeProfileId = profileId;
        activeProfilePin = pin;
        S.musicianBarSignature = '';
        S.musicianViewSignature = '';
        setLs(LS.profileId, profileId);
        setLs(LS.profilePin, pin);
        sendSessionControl();
        if (S.studioWs && S.studioWs.readyState === 1) S.studioWs.send(JSON.stringify({ type: 'setProfile', profileId, pin }));
        await loadBootstrap();
        enforceMusicianMode();
        showToast(`Perfil ativo: ${target.name}`, 'success');
      }
    } catch {}
  }

  // ==================== WEBSOCKET & SINCRONIZAÇÃO EM TEMPO REAL ====================
  let wsConnectCount = 0;
  function connectStudioWs() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/studio-ws?profile=${encodeURIComponent(activeProfileId)}`);
    S.studioWs = ws;
    ws.onopen = () => {
      wsConnectCount++;
      if (activeProfilePin && ws.readyState === 1) {
        try { ws.send(JSON.stringify({ type: 'setProfile', profileId: activeProfileId, pin: activeProfilePin })); } catch {}
      }
      if (wsConnectCount > 1) loadBootstrap();
      if (S.pingTimer) clearInterval(S.pingTimer);
      const sendPing = () => {
        if (ws.readyState === 1) {
          try { ws.send(JSON.stringify({ type: 'ping', t: Date.now() })); } catch {}
        }
      };
      sendPing();
      S.pingTimer = setInterval(sendPing, 4000);
    };
    ws.onmessage = (evt) => {
      try { handleStudioEvent(JSON.parse(evt.data)); } catch {}
    };
    ws.onclose = () => {
      if (S.pingTimer) { clearInterval(S.pingTimer); S.pingTimer = null; }
      S.pingMs = null;
      const pEl = document.getElementById('st-nav-ping');
      if (pEl) { pEl.textContent = '· OFF'; pEl.className = 'st-ping-bad'; }
      const ptEl = document.getElementById('st-pt-ping');
      if (ptEl) { ptEl.textContent = '· OFF'; ptEl.className = 'st-ping-bad'; }
      setTimeout(connectStudioWs, 2000);
    };
    ws.onerror = () => { try { ws.close(); } catch {} };
  }

  function handleStudioEvent(msg) {
    switch (msg.type) {
      case 'pong': {
        const rtt = Math.max(1, Date.now() - Number(msg.t || Date.now()));
        S.pingMs = rtt;
        const cls = rtt < 80 ? 'st-ping-ok' : rtt < 220 ? 'st-ping-warn' : 'st-ping-bad';
        const pEl = document.getElementById('st-nav-ping');
        if (pEl) { pEl.textContent = `· ${rtt}ms`; pEl.className = cls; }
        const ptEl = document.getElementById('st-pt-ping');
        if (ptEl) { ptEl.textContent = `· ${rtt}ms`; ptEl.className = cls; }
        break;
      }
      case 'hello':
        S.status = msg.status || S.status;
        if (msg.nativeMutes) S.nativeMutes = msg.nativeMutes;
        S.ducking = msg.ducking || S.ducking;
        if (msg.ambientState) {
          S.ambientRuntime.mode = msg.ambientState.mode || 'normal';
          S.ambientRuntime.busy = Boolean(msg.ambientState.busy);
        }
        S.undo = msg.undo || S.undo;
        if (msg.remote) S.remote = msg.remote;
        if (msg.remoteClients) S.remoteClients = msg.remoteClients;
        redrawSidebarsGlobal();
        renderTopNavSlot();
        syncPortraitDeck(false);
        break;
      case 'ambientState':
        if (msg.data) {
          S.ambientRuntime.mode = msg.data.mode || 'normal';
          S.ambientRuntime.busy = Boolean(msg.data.busy);
          redrawSidebarsGlobal();
          syncPortraitDeck(true);
        }
        break;
      case 'remoteClients':
        S.remoteClients = msg.data || { count: 0, clients: [] };
        renderTopNavSlot();
        break;
      case 'remote':
        S.remote = msg.data || S.remote;
        if ((S.embeddedKey === 'network' || S.embeddedKey === 'profiles') && !['INPUT', 'SELECT'].includes(document.activeElement?.tagName)) {
          syncEmbeddedView(true);
        }
        break;
      case 'status':
        S.status = msg.data;
        renderTopNavSlot();
        if ((S.embeddedKey === 'studio' || S.embeddedKey === 'network') && !['INPUT', 'SELECT'].includes(document.activeElement?.tagName)) syncEmbeddedView(true);
        if (S.embeddedKey === 'ducking') syncDuckingDomInPlace();
        break;
      case 'nativeMutes':
        S.nativeMutes = msg.data;
        redrawSidebarsGlobal();
        syncPortraitDeck(true);
        if (window.modalsWidget && window.E_MODAL_MODE && typeof window.regUpdate === 'function') {
          const mp = window.modalsWidget.pages[window.E_MODAL_MODE.MUTES];
          if (mp) {
            if (mp.studioTargetBtns) mp.studioTargetBtns.forEach((b) => b.getState());
            window.regUpdate(mp);
          }
        }
        break;
      case 'ducking':
        S.ducking = msg.data;
        redrawSidebarsGlobal();
        syncPortraitDeck(true);
        syncDuckingDomInPlace();
        break;
      case 'duckingTelemetry':
        S.ducking.telemetry = msg.data;
        updateDuckingVisuals();
        break;
      case 'liveHud':
        S.liveHudData = msg.data;
        updateLiveHudVisuals();
        break;
      case 'undo':
        S.undo = msg.data;
        break;
      case 'profiles':
        S.profiles = msg.data;
        if (S.profile) {
          const updatedSelf = S.profiles.find((p) => p.id === S.profile.id);
          if (updatedSelf) {
            S.profile = updatedSelf;
            S.musicianViewSignature = '';
            enforceMusicianMode();
          }
        }
        if (S.embeddedKey === 'profiles' && !['INPUT', 'SELECT'].includes(document.activeElement?.tagName)) syncEmbeddedView(true);
        break;
      case 'settings':
        if (msg.data.liveHud) S.liveHudCfg = msg.data.liveHud;
        if (msg.data.safety) { S.safety = msg.data.safety; syncMasterLockSetting(); }
        if (msg.data.ambientFade) S.ambientFade = msg.data.ambientFade;
        if (msg.data.vipMic) {
          S.vipMic = msg.data.vipMic;
          syncVipSidebarKeys(window.slideOutWidget);
        }
        if (msg.data.talkbackPtt) S.talkbackPtt = msg.data.talkbackPtt;
        redrawSidebarsGlobal();
        renderTopNavSlot();
        syncPortraitDeck(true);
        if ((S.embeddedKey === 'studio' || S.embeddedKey === 'network') && !['INPUT', 'SELECT'].includes(document.activeElement?.tagName)) syncEmbeddedView(true);
        break;
      case 'backups':
        if (Array.isArray(msg.data)) S.backups = msg.data;
        if (S.embeddedKey === 'network' && !['INPUT', 'SELECT'].includes(document.activeElement?.tagName)) syncEmbeddedView(true);
        break;
      case 'backupCreated':
        showToast(`Backup salvo: ${msg.data.filename}`, 'success');
        loadBootstrap();
        break;
      case 'blocked':
        showToast(msg.reason || 'Ação bloqueada pelo seu perfil', 'warn', 2200);
        break;
    }
  }

  let bootPinPrompted = false;
  function loadBootstrap() {
    return apiFetch(`/api/bootstrap?profile=${encodeURIComponent(activeProfileId)}`).then((data) => {
      S.status = data.status;
      S.network = data.network;
      S.catalog = data.catalog;
      S.profile = data.profile;
      S.profiles = data.profiles;
      if (data.nativeMutes) S.nativeMutes = data.nativeMutes;
      S.ducking = data.ducking;
      S.undo = data.undo;
      S.backups = data.backups;
      S.liveHudCfg = data.liveHud;
      S.safety = data.safety;
      if (data.ambientFade) S.ambientFade = data.ambientFade;
      if (data.ambientState) {
        S.ambientRuntime.mode = data.ambientState.mode || 'normal';
        S.ambientRuntime.busy = Boolean(data.ambientState.busy);
      }
      if (data.vipMic) {
        S.vipMic = data.vipMic;
        syncVipSidebarKeys(window.slideOutWidget);
      }
      if (data.talkbackPtt) S.talkbackPtt = data.talkbackPtt;
      S.connection = data.connection;
      if (data.remote) S.remote = data.remote;
      if (data.remoteClients) S.remoteClients = data.remoteClients;
      S.musicianViewSignature = '';
      syncMasterLockSetting();
      enforceMusicianMode();
      renderTopNavSlot();
      syncPortraitDeck(false);
      if (S.embeddedKey) syncEmbeddedView(true);

      // Se o perfil atual exige PIN e ainda não foi autenticado nesta sessão, solicita o PIN!
      if (!bootPinPrompted && data.profile && data.profile.hasPin && data.profile.authenticated === false) {
        bootPinPrompted = true;
        setTimeout(() => switchProfile(data.profile.id), 150);
      }
    }).catch(() => {});
  }

  let studioResizeTimer = null;
  window.addEventListener('resize', () => {
    if (studioResizeTimer) clearTimeout(studioResizeTimer);
    studioResizeTimer = setTimeout(() => {
      studioResizeTimer = null;
      positionTopNavSlot();
      updateMusicianScaleLabel();
      syncEmbeddedView(false);
      syncViewsOrderPanel(false);
      syncPortraitDeck(false);
    }, 80);
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const sm = document.getElementById('studio-modal-backdrop');
      if (sm && sm.classList.contains('open')) {
        cancelActiveModal();
        return;
      }
      const tb = document.getElementById('st-tap-backdrop');
      if (tb && tb.classList.contains('open')) {
        tb.classList.remove('open');
        if (S.tapBeatTimer) { clearInterval(S.tapBeatTimer); S.tapBeatTimer = null; }
        releaseCanvasPointer();
      }
      const cm = document.getElementById('st-chmenu-backdrop');
      if (cm && cm.classList.contains('open')) {
        cm.classList.remove('open');
        if (typeof window.clearModals === 'function') window.clearModals();
        releaseCanvasPointer();
      }
      const pm = document.getElementById('st-pan-backdrop');
      if (pm && pm.classList.contains('open')) { pm.classList.remove('open'); releaseCanvasPointer(); }
      const mpr = document.getElementById('st-mixpr-backdrop');
      if (mpr && mpr.classList.contains('open')) { mpr.classList.remove('open'); releaseCanvasPointer(); }
      const qrm = document.getElementById('st-qr-backdrop');
      if (qrm && qrm.classList.contains('open')) { qrm.classList.remove('open'); releaseCanvasPointer(); }
      const cpm = document.getElementById('st-copy-backdrop');
      if (cpm && cpm.classList.contains('open')) { cpm.classList.remove('open'); releaseCanvasPointer(); }
      return;
    }
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) doRedo(); else doUndo();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      doRedo();
    }
  });

  function mountDom() {
    const root = document.createElement('div');
    root.id = 'studio-root';
    root.innerHTML = `
      <div id="st-topnav-slot"></div>
      <div id="st-musician-bar"></div>
      <div id="st-portrait-deck"></div>
      <button type="button" id="st-portrait-reopen" style="display:none">☰ ATALHOS</button>
      <div id="st-embedded-page"></div>
      <div id="st-views-order-panel"></div>
      <div id="st-tap-backdrop"><div id="st-tap-modal"></div></div>
      <div id="st-chmenu-backdrop"><div id="st-chmenu-modal"></div></div>
      <div id="st-pan-backdrop"><div id="st-pan-modal"></div></div>
      <div id="st-mixpr-backdrop"><div id="st-mixpr-modal"></div></div>
      <div id="st-qr-backdrop"><div id="st-qr-modal"></div></div>
      <div id="st-copy-backdrop"><div id="st-copy-modal"></div></div>
      <div id="studio-modal-backdrop"><div id="studio-modal"></div></div>
      <div id="studio-toasts"></div>
    `;
    document.body.appendChild(root);

    ['mousedown', 'mouseup', 'mousemove', 'touchend', 'touchcancel', 'pointerdown', 'pointermove', 'pointerup'].forEach((ev) => {
      root.addEventListener(ev, (e) => e.stopPropagation());
    });
    ['touchstart', 'touchmove', 'wheel'].forEach((ev) => {
      root.addEventListener(ev, (e) => e.stopPropagation(), { passive: true });
    });
  }

  function boot() {
    mountDom();
    renderTopNavSlot();
    window.__STUDIO_ON_GUI_READY__ = function () {
      try {
        hookCoreLoop();
        if (window.__STUDIO_SCALE__ && typeof window.resize === 'function') window.resize();
        positionTopNavSlot();
        drawTopNavMirrorClock();
      } catch {}
    };
    loadBootstrap();
    connectStudioWs();
    if (window.guiReady) window.__STUDIO_ON_GUI_READY__();
    setInterval(hookCoreLoop, 600);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
