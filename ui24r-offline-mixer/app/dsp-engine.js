/**
 * Ui24R Offline Mixer — Motor DSP Web Audio + Player Multitrack (100% Zero-Servidor)
 * Curvas exatas extraídas do firmware da Soundcraft Ui24R:
 *  - Fader VtoLIN, Pan, Mute / Mute Groups (MUTEFX=22, MUTEALL=23) / VCA / Force Unmute / Solo
 *  - Preamp Gain Trim relativo, Polaridade, Delay, HPF/LPF, 4-band PEQ + EasyEQ + De-esser
 *  - Noise Gate real (envelope follower + indicador GATEind no VU2)
 *  - Compressor dbx-style + Makeup Gain + barra laranja GR no VU2
 *  - 6 Subgroups, 4 FX (Reverb, BPM Delay, Chorus, Room), 10 Auxes (GEQ + Comp), Master (GEQ 31 bandas + Comp + DIM)
 *  - Roteador de Fone (PA MAIN, LIVE AUX 9+10 estéreo, AUX 1..10, SOLO) + Teste de Som + Diagnóstico
 *  - Multi-patch real (1 fonte de áudio -> 1 ou vários canais) + suporte a restauração via IndexedDB
 */
(function (root) {
  'use strict';

  var ZERO_DB_POS = 0.7647058823529421;
  var VU_SCALE = 0.004167508166392142;
  var MUTEFX_BIT_IDX = 22;
  var MUTEALL_BIT_IDX = 23;

  var UI24_PGAINS = [
    -5, -5, -3, -3, -1, -1, 1, 1, 3, 3, 5, 5, 7, 7, 9, 9,
    11, 11, 13, 13, 15, 15, 17, 17, 19, 19, 21, 21, 23, 23, 25, 25,
    27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42,
    43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58
  ];

  var GEQ_FREQS = [
    20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160,
    200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600,
    2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000
  ];

  // 10 bandas de oitava para Auxes (agrupa 3 bandas de 1/3 de oitava cada — poupa 210 biquads!)
  var AUX_OCTAVE_GROUPS = [
    { freq: 31.5, indices: [0, 1, 2, 3] },
    { freq: 63, indices: [4, 5, 6] },
    { freq: 125, indices: [7, 8, 9] },
    { freq: 250, indices: [10, 11, 12] },
    { freq: 500, indices: [13, 14, 15] },
    { freq: 1000, indices: [16, 17, 18] },
    { freq: 2000, indices: [19, 20, 21] },
    { freq: 4000, indices: [22, 23, 24] },
    { freq: 8000, indices: [25, 26, 27] },
    { freq: 16000, indices: [28, 29, 30] }
  ];

  function clamp(v, lo, hi) {
    var n = Number(v);
    if (!Number.isFinite(n)) return lo;
    return n < lo ? lo : n > hi ? hi : n;
  }

  function dbToLin(db) {
    if (!Number.isFinite(db) || db <= -120) return 0;
    return Math.pow(10, db / 20);
  }

  function linToDb(lin) {
    if (!Number.isFinite(lin) || lin <= 1e-6) return -120;
    return 20 * Math.log10(lin);
  }

  // ---- Curvas exatas Soundcraft Ui24R ----
  function VtoLIN(a) {
    a = clamp(a, 0, 1);
    if (a < 0.001) return 0;
    return (
      2.676529517952372e-4 *
      Math.exp(
        a * (23.90844819639692 + a * (-26.23877598214595 + (12.195249692570245 - 0.4878099877028098 * a) * a))
      ) *
      (a < 0.055 ? Math.sin(28.559933214452666 * a) : 1)
    );
  }

  function VtoGAIN24(a) {
    var idx = clamp(Math.floor(clamp(a, 0, 1) * 64), 0, 63);
    return UI24_PGAINS[idx] - 1;
  }

  function VtoFREQ(a) {
    return clamp(20 * Math.pow(1102.5, clamp(a, 0, 1)), 20, 20500);
  }

  function VtoQ(a) {
    return clamp(0.05 * Math.pow(300, clamp(a, 0, 1)), 0.05, 15);
  }

  function VtoEQGAIN20(a) {
    return 40 * clamp(a, 0, 1) - 20;
  }

  function VtoEQGAIN15(a) {
    return 30 * clamp(a, 0, 1) - 15;
  }

  function desqr(a) {
    a = clamp(a, 0, 1);
    return 1 - (1 - a) * (1 - a);
  }

  function VtoTHRESH(a) {
    return clamp(-90 + 96 * clamp(a, 0, 1), -100, 0);
  }

  function VtoDYNGATE(a) {
    return clamp(-90 + 96 * clamp(a, 0, 1), -90, 6);
  }

  function VtoRATIO(a) {
    a = clamp(a, 0, 1);
    if (a <= 0.001) return 20;
    return clamp(1 / a, 1, 20);
  }

  function VtoATTACK(a) {
    return Math.max(1, Math.floor(Math.pow(400, desqr(a))));
  }

  function VtoREL(a) {
    return Math.max(10, Math.floor(10 * Math.pow(200, desqr(a))));
  }

  function VtoDYNOUTGAIN(a) {
    return clamp(72 * clamp(a, 0, 1) - 24, -24, 48);
  }

  function dbToVuByte(db) {
    if (!Number.isFinite(db) || db <= -80) return 0;
    var norm = (db + 80) / 80;
    return clamp(Math.round(norm / VU_SCALE), 0, 255);
  }

  function compReductionToByte(reductionDb, gateClosed) {
    // Na Ui24R (GATEind): bit 0x80 = 1 significa GATE ABERTO; bit 0x80 = 0 mostra o X vermelho (gate fechado).
    var red = Math.max(0, -(Number(reductionDb) || 0));
    var grNorm = clamp(red / 20, 0, 1);
    var targetA = (1 - grNorm * 0.5) / VU_SCALE;
    var comp7 = clamp(Math.round(targetA / 2), 0, 120);
    return comp7 | (gateClosed ? 0 : 0x80);
  }

  function bytesToBase64(uint8) {
    if (typeof Buffer !== 'undefined' && typeof btoa === 'undefined') {
      return Buffer.from(uint8).toString('base64');
    }
    var bin = '';
    for (var i = 0; i < uint8.length; i++) {
      bin += String.fromCharCode(uint8[i]);
    }
    return btoa(bin);
  }

  function autoMapFilenames(fileNames, channelNamesMap, stateMap, alreadyUsed) {
    var result = [];
    var usedChannels = Object.assign({}, alreadyUsed || {});

    function normalizeStr(s) {
      return String(s || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
    }

    function expandSharedHardwarePatch(primaryChId) {
      var list = [primaryChId];
      if (!stateMap || !primaryChId || !primaryChId.startsWith('i.')) return list;
      var hwSrc = stateMap[primaryChId + '.src'] || ('hw.' + primaryChId.slice(2));
      if (!hwSrc || !hwSrc.startsWith('hw.')) return list;
      for (var c = 0; c < 24; c++) {
        var otherId = 'i.' + c;
        if (otherId === primaryChId) continue;
        var otherSrc = stateMap[otherId + '.src'] || ('hw.' + c);
        if (otherSrc === hwSrc && list.indexOf(otherId) === -1) {
          list.push(otherId);
        }
      }
      return list;
    }

    var chList = [];
    for (var c = 0; c < 24; c++) {
      chList.push({
        id: 'i.' + c,
        num: c + 1,
        normName: normalizeStr((channelNamesMap && channelNamesMap['i.' + c]) || '')
      });
    }

    for (var idx = 0; idx < fileNames.length; idx++) {
      var raw = String(fileNames[idx] || '');
      var base = raw.replace(/\.[^.]+$/, '');
      var normBase = normalizeStr(base);
      var assigned = null;

      var mNum = base.match(/^(?:ch|in|track|trk|canal|mic)?[\s._-]*0*(\d{1,2})(?:\b|[^0-9])/i);
      if (mNum) {
        var n = parseInt(mNum[1], 10);
        if (n >= 1 && n <= 24 && !usedChannels['i.' + (n - 1)]) {
          assigned = 'i.' + (n - 1);
        }
      }

      if (!assigned && normBase.length >= 2) {
        for (var j = 0; j < chList.length; j++) {
          var cn = chList[j].normName;
          if (!cn || cn.length < 2 || usedChannels[chList[j].id]) continue;
          if (normBase === cn || normBase.indexOf(cn) !== -1 || cn.indexOf(normBase) !== -1) {
            assigned = chList[j].id;
            break;
          }
        }
      }

      if (!assigned) {
        for (var k = 0; k < 24; k++) {
          if (!usedChannels['i.' + k]) {
            assigned = 'i.' + k;
            break;
          }
        }
      }

      var targets = [];
      if (assigned) {
        targets = expandSharedHardwarePatch(assigned);
        for (var t = 0; t < targets.length; t++) usedChannels[targets[t]] = true;
      }
      result.push({
        fileIndex: idx,
        fileName: raw,
        channelId: assigned || 'none',
        targets: targets
      });
    }
    return result;
  }

  function encodeVU2Frame(metrics) {
    var totalLen = 8 + 24 * 6 + 2 * 6 + 6 * 7 + 4 * 7 + 10 * 5 + 2 * 5 + 2 * 6; // 306
    var buf = new Uint8Array(totalLen);
    buf[0] = 24; buf[1] = 2; buf[2] = 6; buf[3] = 4; buf[4] = 10; buf[5] = 2; buf[6] = 2; buf[7] = 0;

    var off = 8;
    var i, m;
    for (i = 0; i < 24; i++) {
      m = (metrics.inputs && metrics.inputs[i]) || null;
      if (m) {
        buf[off] = dbToVuByte(m.preDb);
        buf[off + 1] = dbToVuByte(m.postEqDb);
        buf[off + 2] = dbToVuByte(m.postFaderDb);
        buf[off + 3] = dbToVuByte(m.dynInDb);
        buf[off + 4] = dbToVuByte(m.dynOutDb);
        buf[off + 5] = compReductionToByte(m.compGrDb, m.gateClosed);
      } else {
        buf[off + 5] = 248;
      }
      off += 6;
    }

    for (i = 0; i < 2; i++) {
      m = (metrics.media && metrics.media[i]) || null;
      if (m) {
        buf[off] = dbToVuByte(m.preDb);
        buf[off + 1] = dbToVuByte(m.postEqDb);
        buf[off + 2] = dbToVuByte(m.postFaderDb);
        buf[off + 3] = dbToVuByte(m.dynInDb);
        buf[off + 4] = dbToVuByte(m.dynOutDb);
        buf[off + 5] = compReductionToByte(m.compGrDb, m.gateClosed);
      } else {
        buf[off + 5] = 248;
      }
      off += 6;
    }

    for (i = 0; i < 6; i++) {
      m = (metrics.subs && metrics.subs[i]) || null;
      if (m) {
        buf[off] = dbToVuByte(m.preLDb);
        buf[off + 1] = dbToVuByte(m.preRDb);
        buf[off + 2] = dbToVuByte(m.postLDb);
        buf[off + 3] = dbToVuByte(m.postRDb);
        buf[off + 4] = dbToVuByte(m.dynInDb);
        buf[off + 5] = dbToVuByte(m.dynOutDb);
        buf[off + 6] = compReductionToByte(m.compGrDb, false);
      } else {
        buf[off + 6] = 248;
      }
      off += 7;
    }

    for (i = 0; i < 4; i++) {
      m = (metrics.fxs && metrics.fxs[i]) || null;
      if (m) {
        buf[off] = dbToVuByte(m.preLDb);
        buf[off + 1] = dbToVuByte(m.preRDb);
        buf[off + 2] = dbToVuByte(m.postLDb);
        buf[off + 3] = dbToVuByte(m.postRDb);
        buf[off + 4] = dbToVuByte(m.dynInDb);
        buf[off + 5] = dbToVuByte(m.dynOutDb);
        buf[off + 6] = compReductionToByte(m.compGrDb, false);
      } else {
        buf[off + 6] = 248;
      }
      off += 7;
    }

    for (i = 0; i < 10; i++) {
      m = (metrics.auxes && metrics.auxes[i]) || null;
      if (m) {
        buf[off] = dbToVuByte(m.preDb);
        buf[off + 1] = dbToVuByte(m.outDb);
        buf[off + 2] = dbToVuByte(m.dynInDb);
        buf[off + 3] = dbToVuByte(m.dynOutDb);
        buf[off + 4] = compReductionToByte(m.compGrDb, false);
      } else {
        buf[off + 4] = 248;
      }
      off += 5;
    }

    var ml = (metrics.master && metrics.master.L) || null;
    var mr = (metrics.master && metrics.master.R) || null;
    if (ml) {
      buf[off] = dbToVuByte(ml.preDb);
      buf[off + 1] = dbToVuByte(ml.outDb);
      buf[off + 2] = dbToVuByte(ml.dynInDb);
      buf[off + 3] = dbToVuByte(ml.dynOutDb);
      buf[off + 4] = compReductionToByte(ml.compGrDb, false);
    } else {
      buf[off + 4] = 248;
    }
    off += 5;
    if (mr) {
      buf[off] = dbToVuByte(mr.preDb);
      buf[off + 1] = dbToVuByte(mr.outDb);
      buf[off + 2] = dbToVuByte(mr.dynInDb);
      buf[off + 3] = dbToVuByte(mr.dynOutDb);
      buf[off + 4] = compReductionToByte(mr.compGrDb, false);
    } else {
      buf[off + 4] = 248;
    }
    off += 5;

    for (i = 0; i < 2; i++) {
      m = (metrics.lines && metrics.lines[i]) || null;
      if (m) {
        buf[off] = dbToVuByte(m.preDb);
        buf[off + 1] = dbToVuByte(m.postEqDb);
        buf[off + 2] = dbToVuByte(m.postFaderDb);
        buf[off + 3] = dbToVuByte(m.dynInDb);
        buf[off + 4] = dbToVuByte(m.dynOutDb);
        buf[off + 5] = compReductionToByte(m.compGrDb, m.gateClosed);
      } else {
        buf[off + 5] = 248;
      }
      off += 6;
    }

    return 'VU2^' + bytesToBase64(buf);
  }

  function encodeRTAFrame(freqDbArray, sampleRate) {
    var out = new Uint8Array(120);
    if (!freqDbArray || !freqDbArray.length || !sampleRate) {
      return 'RTA^' + bytesToBase64(out);
    }
    var nBins = freqDbArray.length;
    var nyquist = sampleRate / 2;
    for (var i = 0; i < 120; i++) {
      var fLo = 20 * Math.pow(1000, i / 120);
      var fHi = 20 * Math.pow(1000, (i + 1) / 120);
      var bLo = clamp(Math.floor((fLo / nyquist) * nBins), 0, nBins - 1);
      var bHi = clamp(Math.ceil((fHi / nyquist) * nBins), bLo, nBins - 1);
      var maxDb = -100;
      for (var b = bLo; b <= bHi; b++) {
        var v = freqDbArray[b];
        if (v > maxDb) maxDb = v;
      }
      out[i] = dbToVuByte(maxDb + 8);
    }
    return 'RTA^' + bytesToBase64(out);
  }

  function createReverbIR(ctx, decaySec, preDelaySec, dampNorm, isRoom) {
    var sr = ctx.sampleRate;
    var dur = clamp(decaySec || (isRoom ? 0.7 : 1.6), 0.1, 2.2);
    var preSamples = Math.floor(clamp(preDelaySec || 0.015, 0, 0.2) * sr);
    var len = Math.max(256, Math.floor(dur * sr) + preSamples);
    var buf = ctx.createBuffer(2, len, sr);
    var damp = clamp(dampNorm != null ? dampNorm : 0.45, 0.05, 0.95);
    var alpha = 0.15 + (1 - damp) * 0.75;

    for (var ch = 0; ch < 2; ch++) {
      var data = buf.getChannelData(ch);
      var lp = 0;
      var seed = ch === 0 ? 1234567 : 89101113;
      for (var i = preSamples; i < len; i++) {
        seed = (seed * 16807) % 2147483647;
        var white = (seed / 1073741823.5) - 1.0;
        var t = (i - preSamples) / (len - preSamples);
        var env = Math.pow(1 - t, isRoom ? 3.2 : 2.4) * Math.exp(-3.4 * t);
        if (i - preSamples < sr * 0.04 && (i % (ch === 0 ? 317 : 353)) < 3) {
          env *= 1.5;
        }
        lp = lp + alpha * (white - lp);
        data[i] = lp * env * (isRoom ? 0.45 : 0.4);
      }
    }
    return buf;
  }

  // =========================================================================
  // CLASSE PRINCIPAL DO MOTOR DSP OFFLINE (OTIMIZADO E ESTÁVEL)
  // =========================================================================
  function Ui24ROfflineDSP() {
    this.ctx = null;
    this.initialized = false;

    this.state = {};
    this.baselineGain = {};
    this.channels = {};
    this.subs = [];
    this.fxs = [];
    this.auxes = [];
    this.master = null;
    this.monitor = null;

    // Player Multitrack (1 fonte -> N canais)
    this.sources = [];
    this._nextSourceId = 1;
    this._activeTargetSet = {};
    this.activeSources = [];
    this.isPlaying = false;
    this.playStartCtxTime = 0;
    this.playStartWallTime = 0;
    this.playOffsetSec = 0;
    this.durationSec = 0;
    this.loopEnabled = false;
    this.loopA = 0;
    this.loopB = 0;

    // Escuta & Bypass Global A/B
    this.monitorBus = 'master';
    this.monitorVolume = 0.9;
    this.lastOutputDb = -100;
    this.globalBypass = false;

    // Telemetria
    this._vuCallback = null;
    this._telemetryTimer = null;
    this._timeBuf = new Float32Array(512);
    this._fftBuf = new Float32Array(512);
    this._rtaTick = 0;
    this._onTransportChange = null;
    this._testToneOscillator = null;
    this._testToneGain = null;
  }

  Ui24ROfflineDSP.prototype.setCallbacks = function (opts) {
    if (opts && typeof opts.onTelemetry === 'function') this._vuCallback = opts.onTelemetry;
    if (opts && typeof opts.onTransportChange === 'function') this._onTransportChange = opts.onTransportChange;
  };

  Ui24ROfflineDSP.prototype._emitTransport = function () {
    if (this._onTransportChange) {
      try {
        this._onTransportChange(this.getTransportState());
      } catch (e) {}
    }
  };

  Ui24ROfflineDSP.prototype.ensureAudioContext = function () {
    if (!this.ctx) {
      var AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC({ latencyHint: 'interactive', sampleRate: 48000 });
      this._buildGraph();
      this.syncAllParams(this.state);
      this._startTelemetryLoop();
    }
    if (this.ctx.state === 'suspended') {
      try { this.ctx.resume(); } catch (e) {}
    }
    this._startMonitorOutput();
    return this.ctx;
  };

  Ui24ROfflineDSP.prototype._startMonitorOutput = function () {
    var mon = this.monitor;
    if (!mon || mon.outputMode !== 'media-element' || !mon.audioEl || !mon.audioEl.paused || mon.outputStarting) return;
    mon.outputStarting = true;
    try {
      var playResult = mon.audioEl.play();
      if (playResult && typeof playResult.then === 'function') {
        playResult.then(function () {
          mon.outputStarting = false;
          mon.outputError = '';
        }).catch(function (err) {
          mon.outputStarting = false;
          mon.outputError = err && err.message ? err.message : String(err);
        });
      } else {
        mon.outputStarting = false;
      }
    } catch (err) {
      mon.outputStarting = false;
      mon.outputError = err && err.message ? err.message : String(err);
    }
  };

  Ui24ROfflineDSP.prototype._setParamSmooth = function (audioParam, value, tc) {
    if (!this.ctx || !audioParam) return;
    var val = Number.isFinite(value) ? value : 0;
    if (audioParam._lastTarget !== undefined && Math.abs(audioParam._lastTarget - val) < 1e-6) {
      return;
    }
    audioParam._lastTarget = val;
    var now = this.ctx.currentTime;
    try {
      if (this.ctx.state !== 'running' || !this.isPlaying) {
        if (typeof audioParam.cancelScheduledValues === 'function') {
          audioParam.cancelScheduledValues(now);
        }
        audioParam.value = val;
      } else {
        if (typeof audioParam.cancelScheduledValues === 'function') {
          audioParam.cancelScheduledValues(now);
        }
        audioParam.setTargetAtTime(val, now, tc || 0.012);
      }
    } catch (e) {
      try { audioParam.value = val; } catch (e2) {}
    }
  };

  Ui24ROfflineDSP.prototype._createAnalyser = function (fftSize) {
    var an = this.ctx.createAnalyser();
    an.fftSize = fftSize || 512;
    an.smoothingTimeConstant = 0.65;
    return an;
  };

  Ui24ROfflineDSP.prototype._buildGraph = function () {
    var ctx = this.ctx;

    // 1. Headphone Monitor + Safety Limiter + Output Analyser
    var monGain = ctx.createGain();
    monGain.channelCount = 2;
    monGain.gain.value = this.monitorVolume;

    var safetyLim = ctx.createDynamicsCompressor();
    safetyLim.threshold.value = -1.0;
    safetyLim.knee.value = 2.0;
    safetyLim.ratio.value = 16;
    safetyLim.attack.value = 0.003;
    safetyLim.release.value = 0.1;

    var monOutAn = this._createAnalyser(512);
    monGain.connect(safetyLim);
    safetyLim.connect(monOutAn);

    var mediaDest = null;
    var audioEl = null;
    var outputMode = 'direct';
    var outputError = '';
    if (typeof document !== 'undefined' && typeof ctx.createMediaStreamDestination === 'function') {
      try {
        mediaDest = ctx.createMediaStreamDestination();
        safetyLim.connect(mediaDest);
        audioEl = document.createElement('audio');
        audioEl.autoplay = true;
        audioEl.playsInline = true;
        audioEl.volume = 1;
        audioEl.defaultPlaybackRate = 1;
        audioEl.playbackRate = 1;
        audioEl.srcObject = mediaDest.stream;
        audioEl.style.display = 'none';
        if (document.body) document.body.appendChild(audioEl);
        outputMode = 'media-element';
      } catch (err) {
        mediaDest = null;
        audioEl = null;
        outputError = err && err.message ? err.message : String(err);
        safetyLim.connect(ctx.destination);
      }
    } else {
      safetyLim.connect(ctx.destination);
    }

    // SOLO Bus
    var soloBus = ctx.createGain();
    soloBus.gain.value = 1;
    var soloMonGain = ctx.createGain();
    soloMonGain.gain.value = 0;
    soloBus.connect(soloMonGain);
    soloMonGain.connect(monGain);

    this.monitor = {
      monGain: monGain,
      safetyLim: safetyLim,
      monOutAn: monOutAn,
      mediaDest: mediaDest,
      audioEl: audioEl,
      outputMode: outputMode,
      outputError: outputError,
      outputStarting: false,
      soloBus: soloBus,
      soloMonGain: soloMonGain,
      masterTapGain: ctx.createGain(),
      auxTapGains: [],
      auxTapPanners: []
    };
    this.monitor.masterTapGain.gain.value = 1;
    this.monitor.masterTapGain.connect(monGain);

    // 2. Master Bus (Stereo L/R com GEQ 31 bandas real)
    var masterIn = ctx.createGain();
    masterIn.channelCount = 2;
    var mGeqNodes = [];
    var prevM = masterIn;
    for (var g = 0; g < GEQ_FREQS.length; g++) {
      var gf = ctx.createBiquadFilter();
      gf.type = 'peaking';
      gf.frequency.value = GEQ_FREQS[g];
      gf.Q.value = 4.3;
      gf.gain.value = 0;
      prevM.connect(gf);
      prevM = gf;
      mGeqNodes.push(gf);
    }

    var mComp = ctx.createDynamicsCompressor();
    var mCompMakeup = ctx.createGain();
    var mCompWet = ctx.createGain();
    var mCompDry = ctx.createGain();
    var mCompSum = ctx.createGain();
    mCompWet.gain.value = 0;
    mCompDry.gain.value = 1;
    prevM.connect(mComp);
    mComp.connect(mCompMakeup);
    mCompMakeup.connect(mCompWet);
    mCompWet._sumNode = mCompSum;
    mCompWet._isConnected = false;
    prevM.connect(mCompDry);
    mCompDry.connect(mCompSum);

    var mFader = ctx.createGain();
    var mDim = ctx.createGain();
    mCompSum.connect(mFader);
    mFader.connect(mDim);

    var mOutSplitter = ctx.createChannelSplitter(2);
    mDim.connect(mOutSplitter);
    var mOutAnL = this._createAnalyser(1024);
    var mOutAnR = this._createAnalyser(1024);
    mOutSplitter.connect(mOutAnL, 0);
    mOutSplitter.connect(mOutAnR, 1);
    mDim.connect(this.monitor.masterTapGain);

    this.master = {
      input: masterIn,
      geq: mGeqNodes,
      preAnL: mOutAnL,
      preAnR: mOutAnR,
      comp: mComp,
      compMakeup: mCompMakeup,
      compWet: mCompWet,
      compDry: mCompDry,
      fader: mFader,
      dim: mDim,
      outAnL: mOutAnL,
      outAnR: mOutAnR
    };

    // 3. 10 Aux Buses (otimizado: HPF + LPF + 10 bandas de oitava + Comp)
    this.auxes = [];
    for (var a = 0; a < 10; a++) {
      var aIn = ctx.createGain();
      var aPreAn = this._createAnalyser(512);
      aIn.connect(aPreAn);

      var aHpf = ctx.createBiquadFilter();
      aHpf.type = 'highpass';
      aHpf.frequency.value = 20;
      aHpf.Q.value = 0.707;
      var aLpf = ctx.createBiquadFilter();
      aLpf.type = 'lowpass';
      aLpf.frequency.value = 20500;
      aLpf.Q.value = 0.707;
      aIn.connect(aHpf);
      aHpf.connect(aLpf);

      var aGeq = [];
      var prevA = aLpf;
      for (var ag = 0; ag < AUX_OCTAVE_GROUPS.length; ag++) {
        var af = ctx.createBiquadFilter();
        af.type = 'peaking';
        af.frequency.value = AUX_OCTAVE_GROUPS[ag].freq;
        af.Q.value = 1.4;
        af.gain.value = 0;
        prevA.connect(af);
        prevA = af;
        aGeq.push(af);
      }

      var aComp = ctx.createDynamicsCompressor();
      var aCompMakeup = ctx.createGain();
      var aCompWet = ctx.createGain();
      var aCompDry = ctx.createGain();
      var aCompSum = ctx.createGain();
      aCompWet.gain.value = 0;
      aCompDry.gain.value = 1;
      prevA.connect(aComp);
      aComp.connect(aCompMakeup);
      aCompMakeup.connect(aCompWet);
      aCompWet._sumNode = aCompSum;
      aCompWet._isConnected = false;
      prevA.connect(aCompDry);
      aCompDry.connect(aCompSum);

      var aFader = ctx.createGain();
      aCompSum.connect(aFader);

      var aMonPan = ctx.createStereoPanner ? ctx.createStereoPanner() : ctx.createGain();
      var aMonGain = ctx.createGain();
      aMonGain.gain.value = 0;
      aFader.connect(aMonPan);
      aMonPan.connect(aMonGain);
      aMonGain.connect(monGain);
      this.monitor.auxTapPanners.push(aMonPan);
      this.monitor.auxTapGains.push(aMonGain);

      var aSoloGain = ctx.createGain();
      aSoloGain.gain.value = 0;
      aFader.connect(aSoloGain);
      aSoloGain.connect(soloBus);

      this.auxes.push({
        index: a,
        id: 'a.' + a,
        input: aIn,
        preAn: aPreAn,
        hpf: aHpf,
        lpf: aLpf,
        geq: aGeq,
        comp: aComp,
        compMakeup: aCompMakeup,
        compWet: aCompWet,
        compDry: aCompDry,
        fader: aFader,
        outAn: aPreAn,
        soloGain: aSoloGain
      });
    }

    // 4. 6 Subgroups (s.0..s.5) -> Master Bus
    this.subs = [];
    for (var s = 0; s < 6; s++) {
      var sIn = ctx.createGain();
      var sEq = this._createChannelEQ(sIn);
      var sComp = ctx.createDynamicsCompressor();
      var sCompMakeup = ctx.createGain();
      var sCompWet = ctx.createGain();
      var sCompDry = ctx.createGain();
      var sCompSum = ctx.createGain();
      sCompWet.gain.value = 0;
      sCompDry.gain.value = 1;
      sEq.out.connect(sComp);
      sComp.connect(sCompMakeup);
      sCompMakeup.connect(sCompWet);
      sCompWet._sumNode = sCompSum;
      sCompWet._isConnected = false;
      sEq.out.connect(sCompDry);
      sCompDry.connect(sCompSum);

      var sPreAn = this._createAnalyser(512);
      sCompSum.connect(sPreAn);

      var sFader = ctx.createGain();
      var sPan = ctx.createStereoPanner ? ctx.createStereoPanner() : ctx.createGain();
      sCompSum.connect(sFader);
      sFader.connect(sPan);
      sPan.connect(masterIn);

      var sSoloGain = ctx.createGain();
      sSoloGain.gain.value = 0;
      sCompSum.connect(sSoloGain);
      sSoloGain.connect(soloBus);

      this.subs.push({
        index: s,
        id: 's.' + s,
        input: sIn,
        eq: sEq,
        comp: sComp,
        compMakeup: sCompMakeup,
        compWet: sCompWet,
        compDry: sCompDry,
        preAn: sPreAn,
        fader: sFader,
        pan: sPan,
        outAn: sPreAn,
        soloGain: sSoloGain
      });
    }

    // 5. 4 FX Engines (f.0..f.3)
    this.fxs = [];
    for (var f = 0; f < 4; f++) {
      this.fxs.push(this._createFXEngine(f, masterIn, soloBus));
    }

    // 6. Canais de Entrada (24 In + 2 Line + 2 Media)
    this.channels = {};
    var chIds = [];
    for (var i = 0; i < 24; i++) chIds.push('i.' + i);
    for (var l = 0; l < 2; l++) chIds.push('l.' + l);
    for (var p = 0; p < 2; p++) chIds.push('p.' + p);
    for (var c = 0; c < chIds.length; c++) {
      this.channels[chIds[c]] = this._createInputChannel(chIds[c], masterIn, soloBus);
    }

    this.initialized = true;
    this._updateMonitorRouting();
  };

  Ui24ROfflineDSP.prototype._createChannelEQ = function (inputNode) {
    var ctx = this.ctx;
    var hpf1 = ctx.createBiquadFilter();
    hpf1.type = 'highpass';
    hpf1.frequency.value = 20;
    hpf1.Q.value = 0.707;
    var hpf2 = ctx.createBiquadFilter();
    hpf2.type = 'highpass';
    hpf2.frequency.value = 20;
    hpf2.Q.value = 0.707;

    var lpf1 = ctx.createBiquadFilter();
    lpf1.type = 'lowpass';
    lpf1.frequency.value = 20500;
    lpf1.Q.value = 0.707;

    var bands = [];
    var defaults = [200, 1000, 4000, 10000];
    var prev = lpf1;
    for (var b = 0; b < 4; b++) {
      var bf = ctx.createBiquadFilter();
      bf.type = 'peaking';
      bf.frequency.value = defaults[b];
      bf.Q.value = 1.0;
      bf.gain.value = 0;
      prev.connect(bf);
      prev = bf;
      bands.push(bf);
    }

    var deess = ctx.createBiquadFilter();
    deess.type = 'peaking';
    deess.frequency.value = 6500;
    deess.Q.value = 3.0;
    deess.gain.value = 0;
    prev.connect(deess);

    var wet = ctx.createGain();
    var dry = ctx.createGain();
    var out = ctx.createGain();
    wet.gain.value = 1;
    dry.gain.value = 0;

    inputNode.connect(hpf1);
    hpf1.connect(hpf2);
    hpf2.connect(lpf1);
    deess.connect(wet);
    wet.connect(out);
    inputNode.connect(dry);
    dry.connect(out);

    return {
      hpf1: hpf1,
      hpf2: hpf2,
      lpf1: lpf1,
      bands: bands,
      deess: deess,
      wet: wet,
      dry: dry,
      out: out
    };
  };

  Ui24ROfflineDSP.prototype._resolveFxType = function (idx) {
    var raw = this.state['f.' + idx + '.fxtype'];
    if (raw != null && raw !== '') {
      var n = parseInt(raw, 10);
      if (n === -1) return -1;
      if (n >= 0 && n <= 3) return n;
    }
    return idx >= 0 && idx <= 3 ? idx : 0;
  };

  Ui24ROfflineDSP.prototype._teardownFXProcessor = function (fx) {
    if (!fx) return;
    try { fx.input.disconnect(); } catch (e) {}
    if (fx.extra && fx.extra.lfo) {
      try { fx.extra.lfo.stop(); } catch (e) {}
    }
    if (Array.isArray(fx._procNodes)) {
      for (var i = 0; i < fx._procNodes.length; i++) {
        try { fx._procNodes[i].disconnect(); } catch (e) {}
      }
    }
    fx._procNodes = [];
    fx.extra = {};
    fx.activeType = -1;
  };

  Ui24ROfflineDSP.prototype._mountFXProcessor = function (fx, fxType) {
    if (!this.ctx || !fx || fxType < 0 || fxType > 3) return;
    if (fx.activeType === fxType) return;

    this._teardownFXProcessor(fx);
    var ctx = this.ctx;
    var fxIn = fx.input;
    var fxOut = fx.fxOut;
    var extra = {};
    var nodes = [];

    if (fxType === 0 || fxType === 3) {
      // 0 = REVERB, 3 = ROOM
      var isRoom = fxType === 3;
      var conv = ctx.createConvolver();
      conv.buffer = createReverbIR(ctx, isRoom ? 0.6 : 1.6, 0.015, 0.45, isRoom);
      var hpf = ctx.createBiquadFilter();
      hpf.type = 'highpass';
      hpf.frequency.value = 20;
      hpf.Q.value = 0.707;
      var lpf = ctx.createBiquadFilter();
      lpf.type = 'lowpass';
      lpf.frequency.value = isRoom ? 9500 : 12000;
      lpf.Q.value = 0.707;
      var bass = ctx.createBiquadFilter();
      bass.type = 'lowshelf';
      bass.frequency.value = 180;
      bass.gain.value = 0;

      fxIn.connect(conv);
      conv.connect(hpf);
      hpf.connect(lpf);
      lpf.connect(bass);
      bass.connect(fxOut);

      extra.convolver = conv;
      extra.hpf = hpf;
      extra.lpf = lpf;
      extra.bass = bass;
      extra._lastIrKey = '';
      nodes = [conv, hpf, lpf, bass];
    } else if (fxType === 1) {
      // 1 = DELAY (estéreo ping-pong sincronizado por BPM/DIV ou ms)
      var dL = ctx.createDelay(2.5);
      var dR = ctx.createDelay(2.5);
      dL.delayTime.value = 0.375;
      dR.delayTime.value = 0.38;
      var fbL = ctx.createGain();
      var fbR = ctx.createGain();
      fbL.gain.value = 0.3;
      fbR.gain.value = 0.3;
      var lpL = ctx.createBiquadFilter();
      var lpR = ctx.createBiquadFilter();
      lpL.type = 'lowpass';
      lpR.type = 'lowpass';
      lpL.frequency.value = 6000;
      lpR.frequency.value = 6000;
      var merger = ctx.createChannelMerger(2);

      fxIn.connect(dL);
      fxIn.connect(dR);
      dL.connect(lpL);
      dR.connect(lpR);
      lpL.connect(fbL);
      fbL.connect(dR);
      lpR.connect(fbR);
      fbR.connect(dL);
      lpL.connect(merger, 0, 0);
      lpR.connect(merger, 0, 1);
      merger.connect(fxOut);

      extra.delayL = dL; extra.delayR = dR;
      extra.fbL = fbL; extra.fbR = fbR;
      extra.lpL = lpL; extra.lpR = lpR;
      extra.merger = merger;
      nodes = [dL, dR, fbL, fbR, lpL, lpR, merger];
    } else if (fxType === 2) {
      // 2 = CHORUS (modulação estéreo musical + LPF)
      var cDL = ctx.createDelay(0.1);
      var cDR = ctx.createDelay(0.1);
      cDL.delayTime.value = 0.015;
      cDR.delayTime.value = 0.021;
      var lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = 0.6;
      var depthL = ctx.createGain();
      var depthR = ctx.createGain();
      depthL.gain.value = 0.0008;
      depthR.gain.value = -0.0008;
      lfo.connect(depthL);
      lfo.connect(depthR);
      depthL.connect(cDL.delayTime);
      depthR.connect(cDR.delayTime);
      lfo.start();
      var cLpf = ctx.createBiquadFilter();
      cLpf.type = 'lowpass';
      cLpf.frequency.value = 8000;
      cLpf.Q.value = 0.707;
      var cMerger = ctx.createChannelMerger(2);
      fxIn.connect(cDL);
      fxIn.connect(cDR);
      cDL.connect(cMerger, 0, 0);
      cDR.connect(cMerger, 0, 1);
      cMerger.connect(cLpf);
      cLpf.connect(fxOut);

      extra.cDL = cDL; extra.cDR = cDR;
      extra.lfo = lfo; extra.depthL = depthL; extra.depthR = depthR;
      extra.lpf = cLpf; extra.merger = cMerger;
      nodes = [cDL, cDR, lfo, depthL, depthR, cLpf, cMerger];
    }

    fx.extra = extra;
    fx._procNodes = nodes;
    fx.activeType = fxType;
  };

  Ui24ROfflineDSP.prototype._createFXEngine = function (idx, masterIn, soloBus) {
    var ctx = this.ctx;
    var fxIn = ctx.createGain();
    var fxOut = ctx.createGain();

    var fxEq = this._createChannelEQ(fxOut);
    var preAn = this._createAnalyser(512);
    fxEq.out.connect(preAn);

    var fader = ctx.createGain();
    var pan = ctx.createStereoPanner ? ctx.createStereoPanner() : ctx.createGain();
    fxEq.out.connect(fader);
    fader.connect(pan);
    pan.connect(masterIn);

    var soloGain = ctx.createGain();
    soloGain.gain.value = 0;
    fxEq.out.connect(soloGain);
    soloGain.connect(soloBus);

    var auxSends = [];
    for (var a = 0; a < 10; a++) {
      var sg = ctx.createGain();
      sg.gain.value = 0;
      fxEq.out.connect(sg);
      sg.connect(this.auxes[a].input);
      auxSends.push(sg);
    }

    var fxObj = {
      index: idx, id: 'f.' + idx, input: fxIn, fxOut: fxOut,
      extra: {}, _procNodes: [], activeType: -1,
      eq: fxEq, preAn: preAn, fader: fader, pan: pan, outAn: preAn,
      soloGain: soloGain, auxSends: auxSends
    };

    var initType = this._resolveFxType(idx);
    if (initType < 0) initType = idx >= 0 && idx <= 3 ? idx : 0;
    this._mountFXProcessor(fxObj, initType);
    return fxObj;
  };

  Ui24ROfflineDSP.prototype._createInputChannel = function (chId, masterIn, soloBus) {
    var ctx = this.ctx;
    var input = ctx.createGain();
    var trim = ctx.createGain();
    var delay = ctx.createDelay(0.5);
    delay.delayTime.value = 0;

    input.connect(trim);
    trim.connect(delay);



    var eq = this._createChannelEQ(delay);

    var gateNode = ctx.createGain();
    gateNode.gain.value = 1;
    eq.out.connect(gateNode);

    var dynInAn = this._createAnalyser(512);
    eq.out.connect(dynInAn);

    var comp = ctx.createDynamicsCompressor();
    var compMakeup = ctx.createGain();
    var compWet = ctx.createGain();
    var compDry = ctx.createGain();
    var postProc = ctx.createGain();
    compWet.gain.value = 0;
    compDry.gain.value = 1;
    gateNode.connect(comp);
    comp.connect(compMakeup);
    compMakeup.connect(compWet);
    compWet._sumNode = postProc;
    compWet._isConnected = false;
    gateNode.connect(compDry);
    compDry.connect(postProc);

    var postProcAn = this._createAnalyser(1024);
    postProc.connect(postProcAn);

    var fader = ctx.createGain();
    var pan = ctx.createStereoPanner ? ctx.createStereoPanner() : ctx.createGain();
    postProc.connect(fader);
    fader.connect(pan);

    var toMaster = ctx.createGain();
    toMaster.gain.value = 1;
    pan.connect(toMaster);
    toMaster.connect(masterIn);

    // 1 único nó de roteamento para subgrupo (reconectado dinamicamente — poupa 140 nós!)
    var toSub = ctx.createGain();
    toSub.gain.value = 0;
    pan.connect(toSub);



    var soloGain = ctx.createGain();
    soloGain.gain.value = 0;
    postProc.connect(soloGain);
    soloGain.connect(soloBus);

    // 10 Aux Sends com 1 único GainNode cada (reconecta tap só quando pre/post muda — poupa 560 nós!)
    var auxSends = [];
    for (var a = 0; a < 10; a++) {
      var ag = ctx.createGain();
      ag.gain.value = 0;
      postProc.connect(ag);
      ag.connect(this.auxes[a].input);
      auxSends.push({ gainNode: ag, tapMode: 'postProc' });
    }

    // 4 FX Sends com 1 único GainNode cada (poupa 112 nós!)
    var fxSends = [];
    for (var f = 0; f < 4; f++) {
      var fg = ctx.createGain();
      fg.gain.value = 0;
      fader.connect(fg);
      fg.connect(this.fxs[f].input);
      fxSends.push({ gainNode: fg, tapMode: 'post' });
    }

    return {
      id: chId,
      input: input,
      trim: trim,
      delay: delay,
      preAn: dynInAn,
      eq: eq,
      gateNode: gateNode,
      gateState: { closed: false, envGain: 1, holdUntil: 0 },
      dynInAn: dynInAn,
      comp: comp,
      compMakeup: compMakeup,
      compWet: compWet,
      compDry: compDry,
      postProc: postProc,
      postProcAn: postProcAn,
      fader: fader,
      pan: pan,
      toMaster: toMaster,
      toSub: toSub,
      connectedSubIdx: -1,
      postFaderAn: postProcAn,
      soloGain: soloGain,
      auxSends: auxSends,
      fxSends: fxSends
    };
  };

  Ui24ROfflineDSP.prototype._isChannelMuted = function (chId) {
    var st = this.state;
    var mgGlobal = Number(st.mgmask) || 0;
    var chMask = Number(st[chId + '.mgmask']) || 0;
    var muted = Number(st[chId + '.mute']) === 1;
    if ((mgGlobal & chMask) !== 0) muted = true;
    if ((mgGlobal & (1 << MUTEALL_BIT_IDX)) !== 0) muted = true;
    if (chId.charAt(0) === 'f' && (mgGlobal & (1 << MUTEFX_BIT_IDX)) !== 0) muted = true;

    var vcaIdx = st[chId + '.vca'];
    if (vcaIdx != null && Number(vcaIdx) >= 0 && Number(vcaIdx) <= 5) {
      var vId = 'v.' + Number(vcaIdx);
      var vMuted = Number(st[vId + '.mute']) === 1 || ((mgGlobal & (Number(st[vId + '.mgmask']) || 0)) !== 0);
      if (Number(st[vId + '.forceunmute']) === 1) vMuted = false;
      if (vMuted) muted = true;
    }

    if (Number(st[chId + '.forceunmute']) === 1) muted = false;
    return muted;
  };

  Ui24ROfflineDSP.prototype._getVcaLinear = function (chId) {
    var vcaIdx = this.state[chId + '.vca'];
    if (vcaIdx == null || Number(vcaIdx) < 0 || Number(vcaIdx) > 5) return 1;
    var vMix = this.state['v.' + Number(vcaIdx) + '.mix'];
    if (vMix == null) return 1;
    return VtoLIN(Number(vMix));
  };

  Ui24ROfflineDSP.prototype._applyEQParams = function (chId, eqObj) {
    var st = this.state;
    var bypass = this.globalBypass || Number(st[chId + '.eq.bypass']) === 1;
    this._setParamSmooth(eqObj.wet.gain, bypass ? 0 : 1, 0.01);
    this._setParamSmooth(eqObj.dry.gain, bypass ? 1 : 0, 0.01);
    if (bypass) return;

    var hpfV = Number(st[chId + '.eq.hpf.freq']) || 0;
    var hpfSlope = Number(st[chId + '.eq.hpf.slope']) || 0;
    if (hpfV <= 0.002) {
      this._setParamSmooth(eqObj.hpf1.frequency, 15, 0.015);
      this._setParamSmooth(eqObj.hpf2.frequency, 15, 0.015);
    } else {
      var hf = VtoFREQ(hpfV);
      this._setParamSmooth(eqObj.hpf1.frequency, hf, 0.015);
      this._setParamSmooth(eqObj.hpf2.frequency, hpfSlope >= 1 ? hf : 15, 0.015);
    }

    var lpfV = st[chId + '.eq.lpf.freq'];
    if (lpfV == null || Number(lpfV) >= 0.995) {
      this._setParamSmooth(eqObj.lpf1.frequency, 20500, 0.015);
    } else {
      this._setParamSmooth(eqObj.lpf1.frequency, VtoFREQ(Number(lpfV)), 0.015);
    }

    var isEasy = Number(st[chId + '.eq.easy']) === 1;
    if (isEasy) {
      var easyDefs = [
        { type: 'lowshelf', freq: 100, q: 0.7, gain: VtoEQGAIN15(st[chId + '.eq.bass'] != null ? st[chId + '.eq.bass'] : 0.5) },
        { type: 'peaking', freq: 1000, q: 1.0, gain: VtoEQGAIN15(st[chId + '.eq.mid'] != null ? st[chId + '.eq.mid'] : 0.5) },
        { type: 'highshelf', freq: 8000, q: 0.7, gain: VtoEQGAIN15(st[chId + '.eq.high'] != null ? st[chId + '.eq.high'] : 0.5) },
        { type: 'peaking', freq: 10000, q: 1.0, gain: 0 }
      ];
      for (var e = 0; e < 4; e++) {
        eqObj.bands[e].type = easyDefs[e].type;
        this._setParamSmooth(eqObj.bands[e].frequency, easyDefs[e].freq, 0.015);
        this._setParamSmooth(eqObj.bands[e].Q, easyDefs[e].q, 0.015);
        this._setParamSmooth(eqObj.bands[e].gain, easyDefs[e].gain, 0.015);
      }
    } else {
      for (var b = 0; b < 4; b++) {
        var bn = b + 1;
        var fKey = chId + '.eq.b' + bn + '.freq';
        var qKey = chId + '.eq.b' + bn + '.q';
        var gKey = chId + '.eq.b' + bn + '.gain';
        eqObj.bands[b].type = 'peaking';
        var freq = st[fKey] != null ? VtoFREQ(st[fKey]) : [200, 1000, 4000, 10000][b];
        var qVal = st[qKey] != null ? VtoQ(st[qKey]) : 1.0;
        var gDb = st[gKey] != null ? VtoEQGAIN20(st[gKey]) : 0;
        this._setParamSmooth(eqObj.bands[b].frequency, freq, 0.015);
        this._setParamSmooth(eqObj.bands[b].Q, qVal, 0.015);
        this._setParamSmooth(eqObj.bands[b].gain, gDb, 0.015);
      }
    }

    if (eqObj.deess) {
      var dOn = Number(st[chId + '.deesser.enabled']) === 1;
      if (dOn) {
        var df = st[chId + '.deesser.freq'] != null ? VtoFREQ(st[chId + '.deesser.freq']) : 6500;
        var dRatio = clamp(Number(st[chId + '.deesser.ratio']) || 0.4, 0, 1);
        this._setParamSmooth(eqObj.deess.frequency, clamp(df, 2000, 14000), 0.02);
        this._setParamSmooth(eqObj.deess.gain, -10 * dRatio, 0.02);
      } else {
        this._setParamSmooth(eqObj.deess.gain, 0, 0.02);
      }
    }
  };

  Ui24ROfflineDSP.prototype._applyCompParams = function (prefix, comp, compMakeup, compWet, compDry, isMaster) {
    var st = this.state;
    var bypassKey = isMaster ? 'm.dyn.bypass' : prefix + '.dyn.bypass';
    var dynRoot = isMaster ? 'm.dyn.l.' : prefix + '.dyn.';
    var bypass = this.globalBypass || Number(st[bypassKey]) === 1;

    var ratioV = st[dynRoot + 'ratio'] != null ? Number(st[dynRoot + 'ratio']) : 1;
    var ratio = VtoRATIO(ratioV);
    var threshV = st[dynRoot + 'threshold'] != null ? Number(st[dynRoot + 'threshold']) : 0.875;
    var threshDb = VtoTHRESH(threshV);
    var atkV = st[dynRoot + 'attack'] != null ? Number(st[dynRoot + 'attack']) : 0.34375;
    var relV = st[dynRoot + 'release'] != null ? Number(st[dynRoot + 'release']) : 0.45;
    var outV = st[dynRoot + 'outgain'] != null ? Number(st[dynRoot + 'outgain']) : 0.3333333333;
    var soft = Number(st[dynRoot + 'softknee']) === 1;

    var effectiveBypass = bypass || (ratio <= 1.02 && Math.abs(VtoDYNOUTGAIN(outV)) < 0.2);

    if (compWet._sumNode) {
      if (effectiveBypass && compWet._isConnected) {
        try { compWet.disconnect(compWet._sumNode); } catch (e) {}
        compWet._isConnected = false;
      } else if (!effectiveBypass && !compWet._isConnected) {
        try { compWet.connect(compWet._sumNode); } catch (e) {}
        compWet._isConnected = true;
      }
    }

    this._setParamSmooth(compWet.gain, effectiveBypass ? 0 : 1, 0.01);
    this._setParamSmooth(compDry.gain, effectiveBypass ? 1 : 0, 0.01);
    if (effectiveBypass) return;

    this._setParamSmooth(comp.threshold, clamp(threshDb, -100, 0), 0.015);
    this._setParamSmooth(comp.ratio, clamp(ratio, 1, 20), 0.015);
    this._setParamSmooth(comp.attack, clamp(VtoATTACK(atkV) / 1000, 0.001, 1.0), 0.015);
    this._setParamSmooth(comp.release, clamp(VtoREL(relV) / 1000, 0.01, 1.0), 0.015);
    this._setParamSmooth(comp.knee, soft ? 20 : 2, 0.015);
    this._setParamSmooth(compMakeup.gain, dbToLin(VtoDYNOUTGAIN(outV)), 0.015);
  };

  Ui24ROfflineDSP.prototype._applyChannelAudio = function (chId) {
    var ch = this.channels[chId];
    if (!ch) return;
    var st = this.state;

    // 1. Preamp Trim relativo + Polaridade
    var srcKey = st[chId + '.src'] || (chId.startsWith('i.') ? 'hw.' + chId.slice(2) : '');
    var deltaDb = 0;
    if (srcKey && srcKey.startsWith('hw.') && st[srcKey + '.gain'] != null) {
      var baseV = this.baselineGain[srcKey] != null ? this.baselineGain[srcKey] : st[srcKey + '.gain'];
      deltaDb = clamp(VtoGAIN24(st[srcKey + '.gain']) - VtoGAIN24(baseV), -24, 24);
    }
    var inv = Number(st[chId + '.invert']) === 1 ? -1 : 1;
    this._setParamSmooth(ch.trim.gain, dbToLin(deltaDb) * inv, 0.015);

    // 2. Delay
    var dSec = this.globalBypass ? 0 : clamp(Number(st[chId + '.delay']) || 0, 0, 0.45);
    this._setParamSmooth(ch.delay.delayTime, dSec, 0.02);

    // 3. EQ & Comp
    this._applyEQParams(chId, ch.eq);
    this._applyCompParams(chId, ch.comp, ch.compMakeup, ch.compWet, ch.compDry, false);

    // 4. Fader + Mute + VCA + Pan
    var muted = this._isChannelMuted(chId);
    var mixV = st[chId + '.mix'] != null ? Number(st[chId + '.mix']) : 0;
    var linFader = muted ? 0 : VtoLIN(mixV) * this._getVcaLinear(chId);
    this._setParamSmooth(ch.fader.gain, linFader, 0.01);

    if (ch.pan && ch.pan.pan) {
      var panV = st[chId + '.pan'] != null ? Number(st[chId + '.pan']) : 0.5;
      this._setParamSmooth(ch.pan.pan, clamp(panV * 2 - 1, -1, 1), 0.012);
    }

    // 5. Subgroup Routing (reconexão limpa em 1 único nó)
    var subIdx = st[chId + '.subgroup'] != null ? Number(st[chId + '.subgroup']) : -1;
    if (subIdx < 0 || subIdx >= 6) subIdx = -1;
    var excludeMaster = Number(st[chId + '.exclude']) === 1;
    this._setParamSmooth(ch.toMaster.gain, excludeMaster ? 0 : 1, 0.015);

    if (ch.connectedSubIdx !== subIdx) {
      try { ch.toSub.disconnect(); } catch (e) {}
      if (subIdx >= 0 && this.subs[subIdx]) {
        ch.toSub.connect(this.subs[subIdx].input);
      }
      ch.connectedSubIdx = subIdx;
    }
    this._setParamSmooth(ch.toSub.gain, subIdx >= 0 ? 1 : 0, 0.015);

    // 6. Aux Sends (1 GainNode por Aux, reconecta origem só se pre/post mudou)
    var auxMuteLink = Number(st['settings.auxmutelink']) === 1;
    for (var a = 0; a < 10; a++) {
      var aPre = chId + '.aux.' + a + '.';
      var aVal = Number(st[aPre + 'value']) || 0;
      var aMute = Number(st[aPre + 'mute']) === 1;
      var aPost = Number(st[aPre + 'post']) === 1;
      var aPostProc = st[aPre + 'postproc'] != null ? Number(st[aPre + 'postproc']) === 1 : true;
      var sendLin = (aMute || ((auxMuteLink || aPost) && muted)) ? 0 : VtoLIN(aVal);
      var desiredMode = aPost ? 'postFader' : (aPostProc ? 'postProc' : 'pre');
      var sendObj = ch.auxSends[a];

      if (sendObj.tapMode !== desiredMode) {
        try {
          if (sendObj.tapMode === 'pre') ch.delay.disconnect(sendObj.gainNode);
          else if (sendObj.tapMode === 'postProc') ch.postProc.disconnect(sendObj.gainNode);
          else ch.fader.disconnect(sendObj.gainNode);
        } catch (e) {}
        if (desiredMode === 'pre') ch.delay.connect(sendObj.gainNode);
        else if (desiredMode === 'postProc') ch.postProc.connect(sendObj.gainNode);
        else ch.fader.connect(sendObj.gainNode);
        sendObj.tapMode = desiredMode;
      }
      this._setParamSmooth(sendObj.gainNode.gain, sendLin, 0.01);
    }

    // 7. FX Sends
    for (var f = 0; f < 4; f++) {
      var fPre = chId + '.fx.' + f + '.';
      var fVal = Number(st[fPre + 'value']) || 0;
      var fMute = Number(st[fPre + 'mute']) === 1;
      var fPost = st[fPre + 'post'] != null ? Number(st[fPre + 'post']) === 1 : true;
      var fxLin = (fMute || (fPost && muted)) ? 0 : VtoLIN(fVal);
      var fxMode = fPost ? 'post' : 'pre';
      var fxObj = ch.fxSends[f];
      if (fxObj.tapMode !== fxMode) {
        try {
          if (fxObj.tapMode === 'pre') ch.postProc.disconnect(fxObj.gainNode);
          else ch.fader.disconnect(fxObj.gainNode);
        } catch (e) {}
        if (fxMode === 'pre') ch.postProc.connect(fxObj.gainNode);
        else ch.fader.connect(fxObj.gainNode);
        fxObj.tapMode = fxMode;
      }
      this._setParamSmooth(fxObj.gainNode.gain, fxLin, 0.01);
    }
  };

  Ui24ROfflineDSP.prototype._applySubAudio = function (idx) {
    var sub = this.subs[idx];
    if (!sub) return;
    var id = sub.id;
    this._applyEQParams(id, sub.eq);
    this._applyCompParams(id, sub.comp, sub.compMakeup, sub.compWet, sub.compDry, false);
    var muted = this._isChannelMuted(id) || Number(this.state[id + '.exclude']) === 1;
    var mixV = this.state[id + '.mix'] != null ? Number(this.state[id + '.mix']) : ZERO_DB_POS;
    this._setParamSmooth(sub.fader.gain, muted ? 0 : VtoLIN(mixV), 0.01);
    if (sub.pan && sub.pan.pan) {
      var pv = this.state[id + '.pan'] != null ? Number(this.state[id + '.pan']) : 0.5;
      this._setParamSmooth(sub.pan.pan, clamp(pv * 2 - 1, -1, 1), 0.012);
    }
  };

  Ui24ROfflineDSP.prototype._applyFXAudio = function (idx) {
    var fx = this.fxs[idx];
    if (!fx) return;
    var id = fx.id;
    var st = this.state;

    // Troca dinamicamente o motor DSP se f.X.fxtype mudar (0=Reverb, 1=Delay, 2=Chorus, 3=Room)
    var fxType = this._resolveFxType(idx);
    if (fxType >= 0 && fxType <= 3 && fx.activeType !== fxType) {
      this._mountFXProcessor(fx, fxType);
    }

    this._applyEQParams(id, fx.eq);
    var muted = this.globalBypass || this._isChannelMuted(id) || Number(st[id + '.bypass']) === 1 || fxType < 0;
    var mixV = st[id + '.mix'] != null ? Number(st[id + '.mix']) : ZERO_DB_POS;
    this._setParamSmooth(fx.fader.gain, muted ? 0 : VtoLIN(mixV) * this._getVcaLinear(id), 0.01);
    if (fx.pan && fx.pan.pan) {
      var pv = st[id + '.pan'] != null ? Number(st[id + '.pan']) : 0.5;
      this._setParamSmooth(fx.pan.pan, clamp(pv * 2 - 1, -1, 1), 0.012);
    }

    for (var a = 0; a < 10; a++) {
      var aVal = Number(st[id + '.aux.' + a + '.value']) || 0;
      var aMute = Number(st[id + '.aux.' + a + '.mute']) === 1;
      var sendLin = (aMute || muted) ? 0 : VtoLIN(aVal);
      this._setParamSmooth(fx.auxSends[a].gain, sendLin, 0.01);
    }

    var activeType = fx.activeType;
    if (activeType === 0 || activeType === 3) {
      // 0 = REVERB, 3 = ROOM (Ui24R: par1=TIME, par2=HF DAMP, par3=BASS, par4=LPF, par5=HPF, par6=PRE-DLY)
      var isRoom = activeType === 3;
      var p1 = st[id + '.par1'] != null ? clamp(Number(st[id + '.par1']), 0, 1) : 0.5;
      var p2 = st[id + '.par2'] != null ? clamp(Number(st[id + '.par2']), 0, 1) : 0.4;
      var p3 = st[id + '.par3'] != null ? clamp(Number(st[id + '.par3']), 0, 1) : 0.5;
      var p4 = st[id + '.par4'] != null ? clamp(Number(st[id + '.par4']), 0, 1) : 1.0;
      var p5 = st[id + '.par5'] != null ? clamp(Number(st[id + '.par5']), 0, 1) : 0.0;
      var p6 = st[id + '.par6'] != null ? clamp(Number(st[id + '.par6']), 0, 1) : 0.0;

      // Curvas oficiais Ui24R: Reverb 300ms..8000ms (limitado a 2.2s p/ CPU), Room 100ms..1000ms
      var rawDecaySec = isRoom
        ? (0.1 * Math.pow(10, p1))
        : (0.3 * Math.pow(8 / 0.3, p1));
      var decaySec = clamp(rawDecaySec, 0.1, isRoom ? 1.0 : 2.2);
      var preSec = clamp((p6 * p6 * 50) / 1000, 0, 0.05);
      var irKey = (isRoom ? 'R' : 'V') + '|' + decaySec.toFixed(2) + '|' + preSec.toFixed(3) + '|' + p2.toFixed(1);
      if (fx.extra.convolver && fx.extra._lastIrKey !== irKey && this.ctx) {
        fx.extra._lastIrKey = irKey;
        try {
          fx.extra.convolver.buffer = createReverbIR(this.ctx, decaySec, preSec, p2, isRoom);
        } catch (e) {}
      }
      if (fx.extra.lpf) {
        var lpfHz = clamp(400 * Math.pow(55.125, p4), 400, 20500);
        this._setParamSmooth(fx.extra.lpf.frequency, lpfHz, 0.03);
      }
      if (fx.extra.hpf) {
        var hpfHz = clamp(20 * Math.pow(250, p5), 20, 5000);
        this._setParamSmooth(fx.extra.hpf.frequency, hpfHz, 0.03);
      }
      if (fx.extra.bass) {
        var bassDb = clamp((p3 - 0.5) * 12, -6, 6);
        this._setParamSmooth(fx.extra.bass.gain, bassDb, 0.03);
      }
    } else if (activeType === 1) {
      // 1 = DELAY (Ui24R: par1=TIME (0=*DIV*), par2=DIV (ratio=2*par2), par3=FBACK, par4=LPF, bpm=BPM)
      var bpm = clamp(Number(st[id + '.bpm']) || 120, 30, 300);
      var dPar1 = st[id + '.par1'] != null ? clamp(Number(st[id + '.par1']), 0, 1) : 0;
      var dPar2 = st[id + '.par2'] != null ? clamp(Number(st[id + '.par2']), 0, 1) : 0.5;
      var dPar3 = st[id + '.par3'] != null ? clamp(Number(st[id + '.par3']), 0, 1) : 0.3;
      var dPar4 = st[id + '.par4'] != null ? clamp(Number(st[id + '.par4']), 0, 1) : 1.0;

      var dTime;
      if (dPar1 <= 0.001) {
        var beatSec = 60 / bpm;
        var ratio = Math.max(0.03125, 2 * dPar2);
        dTime = beatSec * ratio;
      } else {
        dTime = (100 * Math.pow(10, desqr(dPar1))) / 1000;
      }
      dTime = clamp(dTime, 0.02, 2.3);
      var fbGain = clamp(dPar3 * 0.85, 0, 0.85);
      var dLpfHz = VtoFREQ(dPar4);

      if (fx.extra.delayL) this._setParamSmooth(fx.extra.delayL.delayTime, dTime, 0.03);
      if (fx.extra.delayR) this._setParamSmooth(fx.extra.delayR.delayTime, clamp(dTime * 1.015, 0.02, 2.35), 0.03);
      if (fx.extra.fbL) this._setParamSmooth(fx.extra.fbL.gain, fbGain, 0.02);
      if (fx.extra.fbR) this._setParamSmooth(fx.extra.fbR.gain, fbGain, 0.02);
      if (fx.extra.lpL) this._setParamSmooth(fx.extra.lpL.frequency, dLpfHz, 0.03);
      if (fx.extra.lpR) this._setParamSmooth(fx.extra.lpR.frequency, dLpfHz, 0.03);
    } else if (activeType === 2) {
      // 2 = CHORUS (Ui24R: par1=DETUNE, par2=DENSITY, par3=LPF)
      var cPar1 = st[id + '.par1'] != null ? clamp(Number(st[id + '.par1']), 0, 1) : 0.4;
      var cPar2 = st[id + '.par2'] != null ? clamp(Number(st[id + '.par2']), 0, 1) : 0.5;
      var cPar3 = st[id + '.par3'] != null ? clamp(Number(st[id + '.par3']), 0, 1) : 1.0;

      var rate = 0.25 + cPar1 * 1.15;
      var depth = 0.0003 + cPar2 * 0.0014;
      var cLpfHz = clamp(400 * Math.pow(55.125, cPar3), 400, 20500);

      if (fx.extra.lfo) this._setParamSmooth(fx.extra.lfo.frequency, rate, 0.03);
      if (fx.extra.depthL) this._setParamSmooth(fx.extra.depthL.gain, depth, 0.03);
      if (fx.extra.depthR) this._setParamSmooth(fx.extra.depthR.gain, -depth, 0.03);
      if (fx.extra.lpf) this._setParamSmooth(fx.extra.lpf.frequency, cLpfHz, 0.03);
    }
  };

  Ui24ROfflineDSP.prototype._applyAuxAudio = function (idx) {
    var aux = this.auxes[idx];
    if (!aux) return;
    var id = aux.id;
    var st = this.state;

    var eqBypass = this.globalBypass || Number(st[id + '.eq.bypass']) === 1;
    var hpfV = Number(st[id + '.eq.hpf']) || 0;
    var lpfV = st[id + '.eq.lpf'] != null ? Number(st[id + '.eq.lpf']) : 1;
    this._setParamSmooth(aux.hpf.frequency, (eqBypass || hpfV <= 0.002) ? 15 : VtoFREQ(hpfV), 0.015);
    this._setParamSmooth(aux.lpf.frequency, (eqBypass || lpfV >= 0.995) ? 20500 : VtoFREQ(lpfV), 0.015);

    for (var g = 0; g < AUX_OCTAVE_GROUPS.length; g++) {
      var db = 0;
      if (!eqBypass) {
        var idxs = AUX_OCTAVE_GROUPS[g].indices;
        var sum = 0;
        for (var j = 0; j < idxs.length; j++) {
          var gv = st[id + '.eq.peak.' + idxs[j]];
          sum += gv == null ? 0 : VtoEQGAIN15(gv);
        }
        db = sum / idxs.length;
      }
      this._setParamSmooth(aux.geq[g].gain, db, 0.015);
    }

    this._applyCompParams(id, aux.comp, aux.compMakeup, aux.compWet, aux.compDry, false);

    var muted = this._isChannelMuted(id);
    var mixV = st[id + '.mix'] != null ? Number(st[id + '.mix']) : ZERO_DB_POS;
    this._setParamSmooth(aux.fader.gain, muted ? 0 : VtoLIN(mixV) * this._getVcaLinear(id), 0.01);
  };

  Ui24ROfflineDSP.prototype._applyMasterAudio = function () {
    if (!this.master) return;
    var st = this.state;
    var eqBypass = this.globalBypass || Number(st['m.eq.bypass']) === 1;
    for (var b = 0; b < 31; b++) {
      var gv = st['m.eq.peak.l.' + b];
      var db = (eqBypass || gv == null) ? 0 : VtoEQGAIN15(gv);
      this._setParamSmooth(this.master.geq[b].gain, db, 0.015);
    }
    this._applyCompParams('m', this.master.comp, this.master.compMakeup, this.master.compWet, this.master.compDry, true);
    var mMix = st['m.mix'] != null ? Number(st['m.mix']) : ZERO_DB_POS;
    var mMute = Number(st['m.mute']) === 1;
    var mDim = Number(st['m.dim']) === 1;
    this._setParamSmooth(this.master.fader.gain, mMute ? 0 : VtoLIN(mMix), 0.01);
    this._setParamSmooth(this.master.dim.gain, mDim ? 0.1 : 1.0, 0.015);
  };

  Ui24ROfflineDSP.prototype._updateMonitorRouting = function () {
    if (!this.initialized || !this.monitor) return;
    var st = this.state;

    var anySolo = false;
    var key;
    for (key in this.channels) {
      if (this.channels.hasOwnProperty(key)) {
        var sOn = Number(st[key + '.solo']) === 1;
        if (!sOn) {
          var vIdx = st[key + '.vca'];
          if (vIdx != null && Number(vIdx) >= 0 && Number(st['v.' + Number(vIdx) + '.solo']) === 1) sOn = true;
        }
        this._setParamSmooth(this.channels[key].soloGain.gain, sOn ? 1 : 0, 0.01);
        if (sOn) anySolo = true;
      }
    }
    for (var s = 0; s < this.subs.length; s++) {
      var ss = Number(st['s.' + s + '.solo']) === 1;
      this._setParamSmooth(this.subs[s].soloGain.gain, ss ? 1 : 0, 0.01);
      if (ss) anySolo = true;
    }
    for (var f = 0; f < this.fxs.length; f++) {
      var fs = Number(st['f.' + f + '.solo']) === 1;
      this._setParamSmooth(this.fxs[f].soloGain.gain, fs ? 1 : 0, 0.01);
      if (fs) anySolo = true;
    }
    for (var a = 0; a < this.auxes.length; a++) {
      var as = Number(st['a.' + a + '.solo']) === 1;
      this._setParamSmooth(this.auxes[a].soloGain.gain, as ? 1 : 0, 0.01);
      if (as) anySolo = true;
    }

    this._setParamSmooth(this.monitor.soloMonGain.gain, anySolo ? 1 : 0, 0.012);
    this._setParamSmooth(this.monitor.masterTapGain.gain, (!anySolo && this.monitorBus === 'master') ? 1 : 0, 0.012);

    for (var i = 0; i < 10; i++) {
      var tapGain = 0;
      var tapPan = 0;
      if (!anySolo) {
        if (this.monitorBus === 'live') {
          if (i === 8) { tapGain = 1; tapPan = -1; }
          else if (i === 9) { tapGain = 1; tapPan = 1; }
        } else if (this.monitorBus === 'aux:' + i) {
          tapGain = 1;
          tapPan = 0;
        }
      }
      this._setParamSmooth(this.monitor.auxTapGains[i].gain, tapGain, 0.012);
      if (this.monitor.auxTapPanners[i] && this.monitor.auxTapPanners[i].pan) {
        this._setParamSmooth(this.monitor.auxTapPanners[i].pan, tapPan, 0.012);
      }
    }

    this._setParamSmooth(this.monitor.monGain.gain, clamp(this.monitorVolume, 0, 1.5), 0.012);
  };

  Ui24ROfflineDSP.prototype.setMonitorBus = function (bus) {
    this.monitorBus = bus || 'master';
    this._updateMonitorRouting();
  };

  Ui24ROfflineDSP.prototype.setMonitorVolume = function (vol) {
    this.monitorVolume = clamp(vol, 0, 1.5);
    if (this.monitor) {
      this._setParamSmooth(this.monitor.monGain.gain, this.monitorVolume, 0.012);
    }
  };

  Ui24ROfflineDSP.prototype.setGlobalBypass = function (enabled) {
    this.globalBypass = !!enabled;
    if (this.initialized) {
      if (this.globalBypass) {
        for (var chId in this.channels) {
          if (this.channels.hasOwnProperty(chId)) {
            var ch = this.channels[chId];
            if (ch && ch.gateState && (ch.gateState.closed || ch.gateState.envGain < 0.999)) {
              ch.gateState.closed = false;
              ch.gateState.envGain = 1;
              this._setParamSmooth(ch.gateNode.gain, 1, 0.01);
            }
          }
        }
      }
      this.syncAllParams(this.state);
    }
    this._emitTransport();
    return this.globalBypass;
  };

  Ui24ROfflineDSP.prototype.setOutputDevice = async function (sinkId) {
    var ctx = this.ensureAudioContext();
    var target = this.monitor &&
      this.monitor.audioEl && typeof this.monitor.audioEl.setSinkId === 'function'
      ? this.monitor.audioEl
      : (typeof ctx.setSinkId === 'function' ? ctx : null);
    if (!target) {
      return { ok: false, reason: 'Navegador não suporta troca de saída pelo app (use o mixer de som do Windows).' };
    }
    try {
      await target.setSinkId(sinkId || '');
      this._startMonitorOutput();
      return { ok: true, sinkId: sinkId || '' };
    } catch (err) {
      return { ok: false, reason: err && err.message ? err.message : String(err) };
    }
  };

  Ui24ROfflineDSP.prototype.getAudioDiagnostics = function () {
    var targets = Object.keys(this._activeTargetSet);
    var openCount = 0;
    var mutedCount = 0;
    for (var i = 0; i < targets.length; i++) {
      if (this._isChannelMuted(targets[i])) mutedCount++;
      else openCount++;
    }
    var contextClockDriftMs = null;
    if (this.isPlaying && this.ctx) {
      var nowMs = typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();
      var contextElapsed = this.ctx.currentTime - this.playStartCtxTime;
      var wallElapsed = (nowMs - this.playStartWallTime) / 1000;
      contextClockDriftMs = Math.round((contextElapsed - wallElapsed) * 1000);
    }
    return {
      ctxState: this.ctx ? this.ctx.state : 'idle',
      sampleRate: this.ctx ? this.ctx.sampleRate : 0,
      baseLatencyMs: this.ctx && Number.isFinite(this.ctx.baseLatency)
        ? Math.round(this.ctx.baseLatency * 1000)
        : null,
      outputLatencyMs: this.ctx && Number.isFinite(this.ctx.outputLatency)
        ? Math.round(this.ctx.outputLatency * 1000)
        : null,
      outputMode: this.monitor ? this.monitor.outputMode : 'none',
      outputError: this.monitor ? this.monitor.outputError : '',
      sinkId: (this.monitor && this.monitor.audioEl && typeof this.monitor.audioEl.sinkId === 'string')
        ? this.monitor.audioEl.sinkId
        : (this.ctx && typeof this.ctx.sinkId === 'string' ? this.ctx.sinkId : ''),
      supportsSinkId: !!((this.monitor && this.monitor.audioEl && typeof this.monitor.audioEl.setSinkId === 'function') ||
        (this.ctx && typeof this.ctx.setSinkId === 'function')),
      isPlaying: this.isPlaying,
      monitorBus: this.monitorBus,
      monitorVolume: this.monitorVolume,
      outputDb: Math.round(this.lastOutputDb || -100),
      masterDb: this.master ? Math.round(this._measurePeakDb(this.master.outAnL)) : -100,
      sourcePlaybackRate: this.activeSources.length && this.activeSources[0].playbackRate
        ? this.activeSources[0].playbackRate.value
        : 1,
      mediaPlaybackRate: this.monitor && this.monitor.audioEl
        ? this.monitor.audioEl.playbackRate
        : null,
      contextClockDriftMs: contextClockDriftMs,
      mgmask: Number(this.state.mgmask) || 0,
      patchedChannels: targets.length,
      openChannels: openCount,
      mutedChannels: mutedCount,
      silenceReason: this.diagnoseSilence()
    };
  };

  // ---- Teste de Som direto na saída do fone + Diagnóstico de silêncio ----
  Ui24ROfflineDSP.prototype._stopTestTone = function () {
    var osc = this._testToneOscillator;
    var gain = this._testToneGain;
    this._testToneOscillator = null;
    this._testToneGain = null;
    if (osc) {
      try { osc.stop(); } catch (e) {}
      try { osc.disconnect(); } catch (e) {}
    }
    if (gain) {
      try { gain.disconnect(); } catch (e) {}
    }
  };

  Ui24ROfflineDSP.prototype.playTestTone = async function () {
    this._stopTestTone();
    var ctx = this.ensureAudioContext();
    if (ctx.state === 'suspended') {
      try { await ctx.resume(); } catch (e) {}
    }
    this._stopTestTone();
    var now = ctx.currentTime + 0.01;
    var self = this;
    var osc = ctx.createOscillator();
    var env = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 440;
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.1, now + 0.01);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.36);
    osc.connect(env);
    env.connect(this.monitor.monGain);
    this._testToneOscillator = osc;
    this._testToneGain = env;
    osc.onended = function () {
      if (self._testToneOscillator !== osc) return;
      self._testToneOscillator = null;
      self._testToneGain = null;
      try { osc.disconnect(); } catch (e) {}
      try { env.disconnect(); } catch (e) {}
    };
    osc.start(now);
    osc.stop(now + 0.37);
    return { ctxState: ctx.state, sampleRate: ctx.sampleRate };
  };

  Ui24ROfflineDSP.prototype.diagnoseSilence = function () {
    var st = this.state;
    if (this.ctx && this.ctx.state !== 'running') {
      return 'O áudio do navegador está suspenso (' + this.ctx.state + '). Clique em ▶ PLAY novamente ou no botão 🔊.';
    }
    if (this.monitorVolume <= 0.01) {
      return 'O volume do fone (ESCUTA) na barra inferior está zerado.';
    }
    var mg = Number(st.mgmask) || 0;
    if ((mg & (1 << MUTEALL_BIT_IDX)) !== 0) {
      return 'MUTAR TUDO (MUTE ALL) está ativado na mesa!';
    }
    if (this.monitorBus === 'master') {
      if (Number(st['m.mute']) === 1) return 'O Master PA está mutado.';
      if (VtoLIN(st['m.mix'] != null ? st['m.mix'] : ZERO_DB_POS) < 0.001) return 'O fader MASTER PA está abaixado (-∞).';
    } else if (this.monitorBus === 'live') {
      var m8 = this._isChannelMuted('a.8');
      var m9 = this._isChannelMuted('a.9');
      if (m8 && m9) return 'Os dois canais da LIVE (AUX 9 e AUX 10) estão mutados!';
      if (m8) return 'Atenção: AUX 9 (LIVE L) está mutado na mesa.';
      if (m9) return 'Atenção: AUX 10 (LIVE R) está mutado na mesa.';
    } else if (this.monitorBus.startsWith('aux:')) {
      var aId = 'a.' + this.monitorBus.slice(4);
      if (this._isChannelMuted(aId)) return 'O ' + aId.toUpperCase() + ' selecionado em ESCUTA está mutado!';
    }

    // Verifica se TODOS os canais com áudio carregado estão mutados ou com fader em -inf
    var targets = Object.keys(this._activeTargetSet);
    if (targets.length > 0 && this.monitorBus === 'master') {
      var openCount = 0;
      for (var i = 0; i < targets.length; i++) {
        var cid = targets[i];
        if (!this._isChannelMuted(cid) && VtoLIN(st[cid + '.mix'] || 0) > 0.001) {
          openCount++;
        }
      }
      if (openCount === 0) {
        return 'Todos os canais com áudio carregado estão mutados (ou com fader em -∞ / Mute Group ativo).';
      }
    }
    return null;
  };

  // ---- Sincronização de Estado ----
  Ui24ROfflineDSP.prototype.loadState = function (stateMap, captureBaseline) {
    this.state = Object.assign({}, stateMap || {});
    if (captureBaseline !== false) {
      this.baselineGain = {};
      for (var i = 0; i < 24; i++) {
        var gk = 'hw.' + i + '.gain';
        if (this.state[gk] != null) this.baselineGain[gk] = Number(this.state[gk]);
      }
    }
    if (this.initialized) {
      this.syncAllParams(this.state);
    }
  };

  Ui24ROfflineDSP.prototype.syncAllParams = function (stateMap) {
    if (stateMap) this.state = stateMap;
    if (!this.initialized) return;
    for (var chId in this.channels) {
      if (this.channels.hasOwnProperty(chId)) this._applyChannelAudio(chId);
    }
    for (var s = 0; s < this.subs.length; s++) this._applySubAudio(s);
    for (var f = 0; f < this.fxs.length; f++) this._applyFXAudio(f);
    for (var a = 0; a < this.auxes.length; a++) this._applyAuxAudio(a);
    this._applyMasterAudio();
    this._updateMonitorRouting();
  };

  Ui24ROfflineDSP.prototype.applyParam = function (key, val) {
    this.state[key] = val;
    if (!this.initialized) return;

    if (key === 'mgmask' || key === 'settings.auxmutelink' || key.startsWith('v.')) {
      this.syncAllParams();
      return;
    }
    if (key.endsWith('.solo')) {
      this._updateMonitorRouting();
      return;
    }
    if (key.startsWith('hw.') && key.endsWith('.gain')) {
      var hwName = key.slice(0, -5);
      for (var cid in this.channels) {
        if (this.channels.hasOwnProperty(cid)) {
          var src = this.state[cid + '.src'] || (cid.startsWith('i.') ? 'hw.' + cid.slice(2) : '');
          if (src === hwName) this._applyChannelAudio(cid);
        }
      }
      return;
    }

    var parts = key.split('.');
    var prefix = parts[0];
    var idx = parseInt(parts[1], 10);

    if (prefix === 'm') {
      this._applyMasterAudio();
    } else if ((prefix === 'i' || prefix === 'l' || prefix === 'p') && !isNaN(idx)) {
      this._applyChannelAudio(prefix + '.' + idx);
    } else if (prefix === 's' && !isNaN(idx)) {
      this._applySubAudio(idx);
    } else if (prefix === 'f' && !isNaN(idx)) {
      this._applyFXAudio(idx);
    } else if (prefix === 'a' && !isNaN(idx)) {
      this._applyAuxAudio(idx);
    }
  };

  // =========================================================================
  // MULTITRACK PLAYER (MULTI-LOAD + MULTI-PATCH + PERSISTÊNCIA INDEXEDDB)
  // =========================================================================
  Ui24ROfflineDSP.prototype._rebuildTargetSet = function () {
    var set = {};
    for (var i = 0; i < this.sources.length; i++) {
      var tgts = this.sources[i].targets || [];
      for (var j = 0; j < tgts.length; j++) {
        if (tgts[j] && tgts[j] !== 'none') set[tgts[j]] = true;
      }
    }
    this._activeTargetSet = set;
  };

  Ui24ROfflineDSP.prototype.decodeAndLoadFiles = async function (fileList, channelNamesMap, onProgress, onSourceDecoded) {
    var ctx = this.ensureAudioContext();
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return [];

    files.sort(function (a, b) {
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });

    this._rebuildTargetSet();
    var mapping = autoMapFilenames(
      files.map(function (f) { return f.name; }),
      channelNamesMap,
      this.state,
      this._activeTargetSet
    );

    var wasPlaying = this.isPlaying;
    var resumePos = this.getCurrentTime();
    if (wasPlaying) this.pause();

    var loaded = [];
    for (var i = 0; i < files.length; i++) {
      var file = files[i];
      var targets = (mapping[i].targets && mapping[i].targets.length)
        ? mapping[i].targets.slice()
        : (mapping[i].channelId && mapping[i].channelId !== 'none' ? [mapping[i].channelId] : []);
      if (onProgress) onProgress(i + 1, files.length, file.name);

      try {
        var rawBuf = await file.arrayBuffer();
        // Copia buffer antes de decodeAudioData (que pode desconectar/transferir o ArrayBuffer em alguns navegadores)
        var rawCopyForSave = rawBuf.slice(0);
        var audioBuf = await ctx.decodeAudioData(rawBuf);
        var srcObj = {
          id: 'src_' + Date.now() + '_' + (this._nextSourceId++),
          fileName: file.name,
          buffer: audioBuf,
          duration: audioBuf.duration,
          channels: audioBuf.numberOfChannels,
          sampleRate: audioBuf.sampleRate,
          targets: targets
        };
        this.sources.push(srcObj);
        if (typeof onSourceDecoded === 'function') {
          try { await onSourceDecoded(srcObj, rawCopyForSave); } catch (e) {}
        }
        loaded.push({ id: srcObj.id, targets: targets, fileName: file.name, duration: audioBuf.duration });
      } catch (err) {
        loaded.push({ targets: targets, fileName: file.name, error: err.message || 'Erro ao decodificar' });
      }
    }

    this._rebuildTargetSet();
    this._recalcDuration();
    if (wasPlaying && this.durationSec > 0) this.play(Math.min(resumePos, this.durationSec));
    this._emitTransport();
    return loaded;
  };

  Ui24ROfflineDSP.prototype.restoreSourceFromArrayBuffer = async function (rec) {
    var ctx = this.ensureAudioContext();
    var bufCopy = rec.rawBuffer.slice ? rec.rawBuffer.slice(0) : rec.rawBuffer;
    var audioBuf = await ctx.decodeAudioData(bufCopy);
    var srcObj = {
      id: rec.id || ('src_' + (this._nextSourceId++)),
      fileName: rec.fileName || 'audio.wav',
      buffer: audioBuf,
      duration: audioBuf.duration,
      channels: audioBuf.numberOfChannels,
      sampleRate: audioBuf.sampleRate,
      targets: Array.isArray(rec.targets) ? rec.targets.slice() : []
    };
    this.sources.push(srcObj);
    this._rebuildTargetSet();
    this._recalcDuration();
    this._emitTransport();
    return srcObj;
  };

  Ui24ROfflineDSP.prototype._findSource = function (sourceId) {
    for (var i = 0; i < this.sources.length; i++) {
      if (this.sources[i].id === sourceId) return this.sources[i];
    }
    return null;
  };

  Ui24ROfflineDSP.prototype.addSourceTarget = function (sourceId, chId) {
    var src = this._findSource(sourceId);
    if (!src || !chId || chId === 'none') return null;
    if (src.targets.indexOf(chId) !== -1) return src;
    var wasPlaying = this.isPlaying;
    var pos = this.getCurrentTime();
    if (wasPlaying) this.pause();
    src.targets.push(chId);
    this._rebuildTargetSet();
    if (wasPlaying) this.play(pos);
    this._emitTransport();
    return src;
  };

  Ui24ROfflineDSP.prototype.removeSourceTarget = function (sourceId, chId) {
    var src = this._findSource(sourceId);
    if (!src) return null;
    var idx = src.targets.indexOf(chId);
    if (idx === -1) return src;
    var wasPlaying = this.isPlaying;
    var pos = this.getCurrentTime();
    if (wasPlaying) this.pause();
    src.targets.splice(idx, 1);
    this._rebuildTargetSet();
    if (wasPlaying) this.play(pos);
    this._emitTransport();
    return src;
  };

  Ui24ROfflineDSP.prototype.removeSource = function (sourceId) {
    var idx = -1;
    for (var i = 0; i < this.sources.length; i++) {
      if (this.sources[i].id === sourceId) { idx = i; break; }
    }
    if (idx === -1) return false;
    var wasPlaying = this.isPlaying;
    var pos = this.getCurrentTime();
    if (wasPlaying) this.pause();
    this.sources.splice(idx, 1);
    this._rebuildTargetSet();
    this._recalcDuration();
    if (wasPlaying && this.durationSec > 0) this.play(Math.min(pos, this.durationSec));
    this._emitTransport();
    return true;
  };

  Ui24ROfflineDSP.prototype.clearAllTracks = function () {
    this.stop();
    this.sources = [];
    this._activeTargetSet = {};
    this.durationSec = 0;
    this.loopA = 0;
    this.loopB = 0;
    this.loopEnabled = false;
    this._emitTransport();
  };

  Ui24ROfflineDSP.prototype.loadDemoMultitracks = function (channelNamesMap) {
    var ctx = this.ensureAudioContext();
    this.stop();
    var sr = ctx.sampleRate;
    var dur = 8.0;
    var len = Math.floor(sr * dur);
    var beatSec = 0.5;

    function makeBuf(renderFn) {
      var b = ctx.createBuffer(1, len, sr);
      renderFn(b.getChannelData(0), sr, len, beatSec);
      return b;
    }

    function findChByKeyword(keywords, fallback) {
      if (channelNamesMap) {
        for (var i = 0; i < 24; i++) {
          var id = 'i.' + i;
          var nm = String(channelNamesMap[id] || '').toLowerCase();
          for (var k = 0; k < keywords.length; k++) {
            if (nm.indexOf(keywords[k]) !== -1) return id;
          }
        }
      }
      return fallback;
    }

    var chKick = findChByKeyword(['bumbo', 'kick'], 'i.16');
    var chSnare = findChByKeyword(['caixa', 'snare'], 'i.15');
    var chBass = findChByKeyword(['baixo', 'bass'], 'i.1');
    var chKeys = findChByKeyword(['teclado', 'piano', 'keys', 'pad'], 'i.3');
    var chVox = findChByKeyword(['pastor', 'julio', 'lorena', 'voz', 'vocal'], 'i.8');

    var kickBuf = makeBuf(function (d, sr, len, beat) {
      for (var b = 0; b < 16; b++) {
        if (b % 2 !== 0 && b % 4 !== 3) continue;
        var st = Math.floor(b * beat * sr);
        var hits = Math.floor(0.28 * sr);
        for (var i = 0; i < hits && st + i < len; i++) {
          var t = i / sr;
          d[st + i] += Math.sin(2 * Math.PI * (46 + 110 * Math.exp(-t * 32)) * t) * Math.exp(-t * 14) * 0.75;
        }
      }
    });

    var snareBuf = makeBuf(function (d, sr, len, beat) {
      var seed = 424242;
      for (var b = 1; b < 16; b += 2) {
        var st = Math.floor(b * beat * sr);
        var hits = Math.floor(0.24 * sr);
        for (var i = 0; i < hits && st + i < len; i++) {
          var t = i / sr;
          seed = (seed * 16807) % 2147483647;
          var noise = (seed / 1073741823.5) - 1;
          var body = Math.sin(2 * Math.PI * (195 - 40 * t) * t) * Math.exp(-t * 24);
          var wire = noise * Math.exp(-t * 16);
          d[st + i] += (body * 0.55 + wire * 0.45) * 0.7;
        }
      }
    });

    var bassNotes = [65.41, 65.41, 98.0, 98.0, 110.0, 110.0, 87.31, 87.31];
    var bassBuf = makeBuf(function (d, sr, len) {
      for (var i = 0; i < len; i++) {
        var t = i / sr;
        var f = bassNotes[Math.floor(t) % 8];
        var lt = t - Math.floor(t);
        var env = Math.min(1, lt * 30) * Math.exp(-lt * 1.4);
        d[i] = (Math.sin(2 * Math.PI * f * t) * 0.65 + Math.sin(4 * Math.PI * f * t) * 0.25) * env * 0.5;
      }
    });

    var chords = [
      [261.63, 329.63, 392.0],
      [196.0, 246.94, 392.0],
      [220.0, 261.63, 329.63],
      [174.61, 220.0, 349.23]
    ];
    var keysBuf = makeBuf(function (d, sr, len) {
      for (var i = 0; i < len; i++) {
        var t = i / sr;
        var cIdx = Math.floor(t / 2) % 4;
        var lt = t % 2;
        var env = Math.min(1, lt * 6) * Math.min(1, (2 - lt) * 6);
        var sum = 0;
        for (var n = 0; n < 3; n++) {
          var f = chords[cIdx][n];
          sum += Math.sin(2 * Math.PI * f * t) + 0.25 * Math.sin(4 * Math.PI * f * t);
        }
        d[i] = sum * 0.14 * env;
      }
    });

    var voxBuf = makeBuf(function (d, sr, len) {
      var notes = [523.25, 0, 587.33, 659.25, 0, 493.88, 523.25, 0];
      for (var i = 0; i < len; i++) {
        var t = i / sr;
        var f = notes[Math.floor(t) % 8];
        if (!f) { d[i] = 0; continue; }
        var lt = t - Math.floor(t);
        var env = Math.min(1, lt * 18) * Math.exp(-lt * 2.2);
        var vib = 1 + 0.008 * Math.sin(2 * Math.PI * 5.2 * t);
        d[i] = (Math.sin(2 * Math.PI * f * vib * t) * 0.55 + Math.sin(4 * Math.PI * f * vib * t) * 0.3 + Math.sin(6 * Math.PI * f * vib * t) * 0.15) * env * 0.45;
      }
    });

    this.sources = [
      { id: 'demo_kick', fileName: 'DEMO_Bumbo.wav', buffer: kickBuf, duration: dur, channels: 1, sampleRate: sr, targets: [chKick], isDemo: true },
      { id: 'demo_snare', fileName: 'DEMO_Caixa.wav', buffer: snareBuf, duration: dur, channels: 1, sampleRate: sr, targets: [chSnare], isDemo: true },
      { id: 'demo_bass', fileName: 'DEMO_Baixo.wav', buffer: bassBuf, duration: dur, channels: 1, sampleRate: sr, targets: [chBass], isDemo: true },
      { id: 'demo_keys', fileName: 'DEMO_Teclado.wav', buffer: keysBuf, duration: dur, channels: 1, sampleRate: sr, targets: [chKeys], isDemo: true },
      { id: 'demo_vox', fileName: 'DEMO_Voz.wav', buffer: voxBuf, duration: dur, channels: 1, sampleRate: sr, targets: [chVox], isDemo: true }
    ];

    this._rebuildTargetSet();
    this._recalcDuration();
    this.loopEnabled = true;
    this.loopA = 0;
    this.loopB = dur;
    this._emitTransport();
    return this.sources.map(function (s) { return s.targets[0]; });
  };

  Ui24ROfflineDSP.prototype._recalcDuration = function () {
    var maxD = 0;
    for (var i = 0; i < this.sources.length; i++) {
      if (this.sources[i].duration > maxD) maxD = this.sources[i].duration;
    }
    this.durationSec = maxD;
    if (this.playOffsetSec > maxD) this.playOffsetSec = 0;
    if (this.loopB <= 0 || this.loopB > maxD) this.loopB = maxD;
  };

  Ui24ROfflineDSP.prototype._stopSourcesOnly = function () {
    for (var i = 0; i < this.activeSources.length; i++) {
      try {
        this.activeSources[i].onended = null;
        this.activeSources[i].stop();
        this.activeSources[i].disconnect();
      } catch (e) {}
    }
    this.activeSources = [];
  };

  Ui24ROfflineDSP.prototype._startNodesNow = function (offset) {
    var ctx = this.ctx;
    this._stopSourcesOnly();
    var startAt = ctx.currentTime + 0.03;

    for (var i = 0; i < this.sources.length; i++) {
      var tr = this.sources[i];
      if (!tr || !tr.buffer || !tr.targets || !tr.targets.length) continue;
      if (offset >= tr.duration) continue;

      var src = ctx.createBufferSource();
      src.buffer = tr.buffer;
      src.playbackRate.value = 1;
      var connected = 0;
      for (var t = 0; t < tr.targets.length; t++) {
        var chNode = this.channels[tr.targets[t]];
        if (chNode) {
          src.connect(chNode.input);
          connected++;
        }
      }
      if (connected > 0) {
        try {
          src.start(startAt, offset);
          this.activeSources.push(src);
        } catch (e) {}
      }
    }

    this.playStartCtxTime = startAt;
    this.playStartWallTime = (typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now()) + 30;
    this.playOffsetSec = offset;
    this.isPlaying = true;
    this._emitTransport();
  };

  Ui24ROfflineDSP.prototype.play = function (startSec) {
    var ctx = this.ensureAudioContext();
    if (this.durationSec <= 0) return false;

    var offset = startSec != null ? clamp(startSec, 0, Math.max(0, this.durationSec - 0.01)) : this.playOffsetSec;
    if (offset >= this.durationSec - 0.05) offset = 0;

    var self = this;
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      ctx.resume().then(function () {
        self._startNodesNow(offset);
      }).catch(function () {
        self._startNodesNow(offset);
      });
    } else {
      this._startNodesNow(offset);
    }
    return true;
  };

  Ui24ROfflineDSP.prototype.pause = function () {
    if (!this.isPlaying) return;
    this.playOffsetSec = this.getCurrentTime();
    this._stopSourcesOnly();
    this.isPlaying = false;
    this._emitTransport();
  };

  Ui24ROfflineDSP.prototype.stop = function () {
    this._stopSourcesOnly();
    this.isPlaying = false;
    this.playOffsetSec = 0;
    this._emitTransport();
  };

  Ui24ROfflineDSP.prototype.seek = function (sec) {
    var target = clamp(sec, 0, this.durationSec || 0);
    if (this.isPlaying) {
      this.play(target);
    } else {
      this.playOffsetSec = target;
      this._emitTransport();
    }
  };

  Ui24ROfflineDSP.prototype.getCurrentTime = function () {
    if (!this.isPlaying || !this.ctx) return this.playOffsetSec;
    var elapsed = Math.max(0, this.ctx.currentTime - this.playStartCtxTime);
    return clamp(this.playOffsetSec + elapsed, 0, this.durationSec || 0);
  };

  Ui24ROfflineDSP.prototype.setLoop = function (enabled, aSec, bSec) {
    this.loopEnabled = !!enabled;
    if (aSec != null) this.loopA = clamp(aSec, 0, this.durationSec);
    if (bSec != null) this.loopB = clamp(bSec, 0, this.durationSec);
    if (this.loopB <= this.loopA + 0.1) this.loopB = this.durationSec;
    this._emitTransport();
  };

  Ui24ROfflineDSP.prototype.getTransportState = function () {
    return {
      isPlaying: this.isPlaying,
      currentTime: this.getCurrentTime(),
      duration: this.durationSec,
      trackCount: this.sources.length,
      patchedChannelCount: Object.keys(this._activeTargetSet).length,
      loopEnabled: this.loopEnabled,
      loopA: this.loopA,
      loopB: this.loopB,
      monitorBus: this.monitorBus,
      monitorVolume: this.monitorVolume,
      ctxState: this.ctx ? this.ctx.state : 'idle',
      outputDb: this.lastOutputDb,
      globalBypass: !!this.globalBypass
    };
  };

  // =========================================================================
  // TELEMETRIA EM TEMPO REAL (~25 Hz)
  // =========================================================================
  Ui24ROfflineDSP.prototype._measurePeakDb = function (analyser) {
    if (!analyser) return -100;
    var len = Math.min(analyser.fftSize, this._timeBuf.length);
    var view = len === this._timeBuf.length ? this._timeBuf : this._timeBuf.subarray(0, len);
    analyser.getFloatTimeDomainData(view);
    var peak = 0;
    var sumSq = 0;
    for (var i = 0; i < len; i++) {
      var v = Math.abs(view[i]);
      if (v > peak) peak = v;
      sumSq += v * v;
    }
    var rms = Math.sqrt(sumSq / len);
    var level = peak * 0.65 + rms * 0.55;
    if (level < 1e-5) return -100;
    return linToDb(level);
  };

  Ui24ROfflineDSP.prototype._updateGateEnvelope = function (chId, ch, inputDb, nowSec) {
    var st = this.state;
    var enabled = st[chId + '.gate.enabled'] != null ? Number(st[chId + '.gate.enabled']) === 1 : true;
    var bypass = this.globalBypass || Number(st[chId + '.gate.bypass']) === 1;
    var threshV = Number(st[chId + '.gate.thresh']) || 0;

    if (!enabled || bypass || threshV <= 0.002) {
      if (ch.gateState.closed || ch.gateState.envGain < 0.999) {
        ch.gateState.closed = false;
        ch.gateState.envGain = 1;
        this._setParamSmooth(ch.gateNode.gain, 1, 0.01);
      }
      return false;
    }

    var threshDb = VtoDYNGATE(threshV);
    var holdMs = clamp((Number(st[chId + '.gate.hold']) || 0.2) * 500, 5, 1000);
    var depthV = clamp(Number(st[chId + '.gate.depth']) || 0, 0, 1);
    var floorLin = depthV <= 0.02 ? 0.0001 : dbToLin(-80 * (1 - depthV));
    var atkSec = clamp(VtoATTACK(st[chId + '.gate.attack'] || 0) / 1000, 0.002, 0.25);
    var relSec = clamp(VtoREL(st[chId + '.gate.release'] || 0.3) / 1000, 0.02, 1.5);

    if (inputDb >= threshDb) {
      ch.gateState.holdUntil = nowSec + holdMs / 1000;
      if (ch.gateState.closed || ch.gateState.envGain !== 1.0) {
        ch.gateState.closed = false;
        ch.gateState.envGain = 1.0;
        this._setParamSmooth(ch.gateNode.gain, 1.0, atkSec * 0.5);
      }
    } else if (nowSec > ch.gateState.holdUntil) {
      if (!ch.gateState.closed || Math.abs(ch.gateState.envGain - floorLin) > 0.002) {
        ch.gateState.closed = true;
        ch.gateState.envGain = floorLin;
        this._setParamSmooth(ch.gateNode.gain, floorLin, relSec * 0.4);
      }
    }
    return ch.gateState.closed;
  };

  Ui24ROfflineDSP.prototype._startTelemetryLoop = function () {
    if (this._telemetryTimer) return;
    var self = this;
    var sentZeroAfterStop = false;
    var vuTick = 0;

    var emptyMetrics = {
      inputs: new Array(24),
      media: new Array(2),
      subs: new Array(6),
      fxs: new Array(4),
      auxes: new Array(10),
      lines: new Array(2),
      master: { L: null, R: null }
    };

    this._telemetryTimer = setInterval(function () {
      if (!self.initialized || !self.ctx) return;

      // 1. Controle de Loop / Fim de faixa (sempre ativo a cada 50 ms)
      if (self.isPlaying && self.durationSec > 0) {
        var cur = self.getCurrentTime();
        if (self.loopEnabled && self.loopB > self.loopA + 0.1 && cur >= self.loopB) {
          self.play(self.loopA);
        } else if (!self.loopEnabled && cur >= self.durationSec - 0.04) {
          self.stop();
        }
      }

      var active = self.isPlaying;

      // Se parado, envia apenas 1 frame zerado para baixar os VUs e para de consumir CPU
      if (!active) {
        self.lastOutputDb = self.monitor ? self._measurePeakDb(self.monitor.monOutAn) : -100;
        if (!sentZeroAfterStop && self._vuCallback) {
          sentZeroAfterStop = true;
          self._vuCallback(encodeVU2Frame(emptyMetrics));
        }
        return;
      }
      sentZeroAfterStop = false;

      // 2. Envelope de Noise Gate apenas nos canais com gate realmente ligado (pula se Bypass Global ativo)
      if (!self.globalBypass) {
        var nowSec = self.ctx.currentTime;
        var st = self.state;
        for (var g = 0; g < 24; g++) {
          var gid = 'i.' + g;
          if (!self._activeTargetSet[gid]) continue;
          var gch = self.channels[gid];
          if (!gch) continue;
          var gateThresh = Number(st[gid + '.gate.thresh']) || 0;
          var gateBypass = Number(st[gid + '.gate.bypass']) === 1;
          var gateEnabled = st[gid + '.gate.enabled'] != null ? Number(st[gid + '.gate.enabled']) === 1 : true;
          if (gateEnabled && !gateBypass && gateThresh > 0.002) {
            var gDb = self._measurePeakDb(gch.dynInAn);
            self._updateGateEnvelope(gid, gch, gDb, nowSec);
          } else if (gch.gateState.closed || gch.gateState.envGain < 0.999) {
            self._updateGateEnvelope(gid, gch, -100, nowSec);
          }
        }
      }

      // 3. VU2^ a ~10 Hz (a cada 100 ms) e somente quando a janela estiver visível
      vuTick = (vuTick + 1) % 2;
      if (vuTick !== 0) return;

      self.lastOutputDb = self.monitor ? self._measurePeakDb(self.monitor.monOutAn) : -100;
      if (!self._vuCallback) return;
      if (typeof document !== 'undefined' && document.hidden) return;

      var metrics = {
        inputs: new Array(24),
        media: new Array(2),
        subs: new Array(6),
        fxs: new Array(4),
        auxes: new Array(10),
        lines: new Array(2),
        master: { L: null, R: null }
      };

      var selName = (typeof window !== 'undefined' && window.selectedStrip && window.selectedStrip.name)
        ? window.selectedStrip.name.slice(0, -1)
        : '';

      for (var i = 0; i < 24; i++) {
        var cid = 'i.' + i;
        var ch = self.channels[cid];
        if (self._activeTargetSet[cid] && ch) {
          var postEqDb = self._measurePeakDb(ch.postProcAn);
          var fLin = ch.fader.gain.value;
          var postFaderDb = fLin > 1e-5 ? (postEqDb + linToDb(fLin)) : -100;
          var dynInDb = (cid === selName) ? self._measurePeakDb(ch.dynInAn) : postEqDb;
          var compGrDb = ch.compWet._isConnected ? (ch.comp.reduction || 0) : 0;
          metrics.inputs[i] = {
            preDb: dynInDb, postEqDb: postEqDb, postFaderDb: postFaderDb,
            dynInDb: dynInDb, dynOutDb: postEqDb, compGrDb: compGrDb,
            gateClosed: !!ch.gateState.closed
          };
        }
      }

      for (var p = 0; p < 2; p++) {
        var pid = 'p.' + p;
        var pch = self.channels[pid];
        if (self._activeTargetSet[pid] && pch) {
          var pPost = self._measurePeakDb(pch.postProcAn);
          var pLin = pch.fader.gain.value;
          metrics.media[p] = {
            preDb: pPost, postEqDb: pPost,
            postFaderDb: pLin > 1e-5 ? (pPost + linToDb(pLin)) : -100,
            dynInDb: pPost, dynOutDb: pPost,
            compGrDb: pch.compWet._isConnected ? (pch.comp.reduction || 0) : 0,
            gateClosed: false
          };
        }
      }

      for (var l = 0; l < 2; l++) {
        var lid = 'l.' + l;
        var lch = self.channels[lid];
        if (self._activeTargetSet[lid] && lch) {
          var lPost = self._measurePeakDb(lch.postProcAn);
          var lLin = lch.fader.gain.value;
          metrics.lines[l] = {
            preDb: lPost, postEqDb: lPost,
            postFaderDb: lLin > 1e-5 ? (lPost + linToDb(lLin)) : -100,
            dynInDb: lPost, dynOutDb: lPost,
            compGrDb: lch.compWet._isConnected ? (lch.comp.reduction || 0) : 0,
            gateClosed: false
          };
        }
      }

      for (var s = 0; s < 6; s++) {
        var sb = self.subs[s];
        var sPre = self._measurePeakDb(sb.preAn);
        var sLin = sb.fader.gain.value;
        var sOut = sLin > 1e-5 ? (sPre + linToDb(sLin)) : -100;
        metrics.subs[s] = {
          preLDb: sPre, preRDb: sPre, postLDb: sOut, postRDb: sOut,
          dynInDb: sPre, dynOutDb: sPre,
          compGrDb: sb.compWet._isConnected ? (sb.comp.reduction || 0) : 0
        };
      }

      for (var f = 0; f < 4; f++) {
        var fx = self.fxs[f];
        var fPre = self._measurePeakDb(fx.preAn);
        var fLinFx = fx.fader.gain.value;
        var fOut = fLinFx > 1e-5 ? (fPre + linToDb(fLinFx)) : -100;
        metrics.fxs[f] = {
          preLDb: fPre, preRDb: fPre, postLDb: fOut, postRDb: fOut,
          dynInDb: fPre, dynOutDb: fPre, compGrDb: 0
        };
      }

      for (var a = 0; a < 10; a++) {
        var ax = self.auxes[a];
        var aPre = self._measurePeakDb(ax.preAn);
        var aLin = ax.fader.gain.value;
        var aOut = aLin > 1e-5 ? (aPre + linToDb(aLin)) : -100;
        metrics.auxes[a] = {
          preDb: aPre, outDb: aOut, dynInDb: aPre, dynOutDb: aOut,
          compGrDb: ax.compWet._isConnected ? (ax.comp.reduction || 0) : 0
        };
      }

      var mOutL = self._measurePeakDb(self.master.outAnL);
      var mOutR = self._measurePeakDb(self.master.outAnR);
      var mGr = self.master.compWet._isConnected ? (self.master.comp.reduction || 0) : 0;
      metrics.master.L = { preDb: mOutL, outDb: mOutL, dynInDb: mOutL, dynOutDb: mOutL, compGrDb: mGr };
      metrics.master.R = { preDb: mOutR, outDb: mOutR, dynInDb: mOutR, dynOutDb: mOutR, compGrDb: mGr };

      self._vuCallback(encodeVU2Frame(metrics));

      // 4. RTA a ~5 Hz somente quando var.rta estiver ativo
      self._rtaTick = (self._rtaTick + 1) % 2;
      if (self._rtaTick === 0 && self.state['var.rta']) {
        var rtaTarget = String(self.state['var.rta']);
        var rtaAn = null;
        if (rtaTarget === 'm') rtaAn = self.master.outAnL;
        else if (self.channels[rtaTarget]) rtaAn = self.channels[rtaTarget].postProcAn;
        else if (rtaTarget.startsWith('a.')) {
          var aIdx = parseInt(rtaTarget.slice(2), 10);
          if (self.auxes[aIdx]) rtaAn = self.auxes[aIdx].preAn;
        } else if (rtaTarget.startsWith('s.')) {
          var sIdx = parseInt(rtaTarget.slice(2), 10);
          if (self.subs[sIdx]) rtaAn = self.subs[sIdx].preAn;
        } else if (rtaTarget.startsWith('f.')) {
          var fIdx = parseInt(rtaTarget.slice(2), 10);
          if (self.fxs[fIdx]) rtaAn = self.fxs[fIdx].preAn;
        }
        if (rtaAn) {
          if (self._fftBuf.length !== rtaAn.frequencyBinCount) {
            self._fftBuf = new Float32Array(rtaAn.frequencyBinCount);
          }
          rtaAn.getFloatFrequencyData(self._fftBuf);
          self._vuCallback(encodeRTAFrame(self._fftBuf, self.ctx.sampleRate));
        }
      }
    }, 50);
  };

  var api = {
    Ui24ROfflineDSP: Ui24ROfflineDSP,
    ZERO_DB_POS: ZERO_DB_POS,
    VU_SCALE: VU_SCALE,
    GEQ_FREQS: GEQ_FREQS,
    VtoLIN: VtoLIN,
    VtoGAIN24: VtoGAIN24,
    VtoFREQ: VtoFREQ,
    VtoQ: VtoQ,
    VtoEQGAIN20: VtoEQGAIN20,
    VtoEQGAIN15: VtoEQGAIN15,
    VtoTHRESH: VtoTHRESH,
    VtoDYNGATE: VtoDYNGATE,
    VtoRATIO: VtoRATIO,
    VtoATTACK: VtoATTACK,
    VtoREL: VtoREL,
    VtoDYNOUTGAIN: VtoDYNOUTGAIN,
    dbToVuByte: dbToVuByte,
    compReductionToByte: compReductionToByte,
    encodeVU2Frame: encodeVU2Frame,
    encodeRTAFrame: encodeRTAFrame,
    autoMapFilenames: autoMapFilenames
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.Ui24ROfflineDSP = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
