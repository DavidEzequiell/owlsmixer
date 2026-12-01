import { store, clamp } from "../store.js";

export const GIBSON_BANDS = [
  { key: "sub",        label: "Sub",           shortLabel: "SUB", minHz: 20,   maxHz: 60,    color: "#ef4444" },
  { key: "bass",       label: "Graves",        shortLabel: "BAS", minHz: 60,   maxHz: 250,   color: "#f97316" },
  { key: "lowMid",     label: "Medios-Graves", shortLabel: "LMD", minHz: 250,  maxHz: 500,   color: "#f59e0b" },
  { key: "mid",        label: "Medios",        shortLabel: "MID", minHz: 500,  maxHz: 2000,  color: "#22c55e" },
  { key: "presence",   label: "Presencia",     shortLabel: "PRS", minHz: 2000, maxHz: 4000,  color: "#06b6d4" },
  { key: "brilliance", label: "Brillo",        shortLabel: "BRI", minHz: 4000, maxHz: 8000,  color: "#3b82f6" },
  { key: "air",        label: "Aire",          shortLabel: "AIR", minHz: 8000, maxHz: 20000, color: "#a855f7" },
];

const FFT_SIZE_MAIN = 8192;
const FFT_SIZE_MS = 4096;
const FFT_SIZE_K = 2048;
const SPECTRUM_POINTS = 48;
const SILENCE_PEAK_DB = -62;
const SILENCE_HOLD_MS = 850;
const TICK_INTERVAL_MS = 50; // ~20 fps (suave para RTA/vúmetros, ~40% menos carga CPU)

function linToDb(v) {
  if (!Number.isFinite(v) || v <= 1e-7) return -Infinity;
  return 20 * Math.log10(v);
}

function powerToDb(p) {
  if (!Number.isFinite(p) || p <= 1e-12) return -Infinity;
  return 10 * Math.log10(p);
}

function dbToPower(db) {
  if (!Number.isFinite(db) || db <= -100) return 0;
  return Math.pow(10, db / 10);
}

function buildEmptyBands() {
  return GIBSON_BANDS.map((b) => ({
    key: b.key,
    label: b.label,
    shortLabel: b.shortLabel,
    minHz: b.minHz,
    maxHz: b.maxHz,
    color: b.color,
    db: -100,
    norm: 0,
    width: 0,
  }));
}

function buildLogFrequencies(count = SPECTRUM_POINTS, minHz = 20, maxHz = 20000) {
  const freqs = [];
  const logMin = Math.log10(minHz);
  const logMax = Math.log10(maxHz);
  for (let i = 0; i < count; i++) {
    const t = count > 1 ? i / (count - 1) : 0;
    freqs.push(Math.pow(10, logMin + t * (logMax - logMin)));
  }
  return freqs;
}

const LOG_SPECTRUM_FREQS = buildLogFrequencies(SPECTRUM_POINTS, 20, 20000);

function buildEmptySpectrum() {
  return LOG_SPECTRUM_FREQS.map((freqHz) => ({
    freqHz,
    db: -100,
    norm: 0,
    width: 0,
  }));
}

function createEmptyMetrics() {
  return {
    momentaryLufs: -Infinity,
    shortTermLufs: -Infinity,
    peakDb: -Infinity,
    peakLDb: -Infinity,
    peakRDb: -Infinity,
    truePeakDb: -Infinity,
    rmsDb: -Infinity,
    crestDb: 0,
    correlation: 1,
    stereoWidth: 0,
    lrBalance: 0,
    centroidHz: 0,
    spreadOctaves: 0,
    bands: buildEmptyBands(),
    spectrumLog: buildEmptySpectrum(),
  };
}

class AudioAnalyzerService {
  constructor() {
    this.ctx = null;
    this.stream = null;
    this.sourceNode = null;
    this.inputGain = null;
    this.splitter = null;
    this.silentSink = null;

    this.analyserL = null;
    this.analyserR = null;
    this.analyserM = null;
    this.analyserS = null;
    this.kAnalyserL = null;
    this.kAnalyserR = null;

    this.audioEl = null;
    this.fileObjectUrl = null;
    this.fileMonitorGain = null;

    this._rafId = null;
    this._lastTickAt = 0;
    this._lufsRing = [];
    this._smoothCrest = 0;
    this._smoothCorr = 1;
    this._smoothWidth = 0;
    this._peakHoldL = -Infinity;
    this._peakHoldR = -Infinity;

    // Buffers reutilizables
    this._bufTimeL = null;
    this._bufTimeR = null;
    this._bufTimeKL = null;
    this._bufTimeKR = null;
    this._bufFreqL = null;
    this._bufFreqR = null;
    this._bufFreqM = null;
    this._bufFreqS = null;

    this._bandSpecs = [];
    this._logSpecs = [];
    this._devices = [];
    this._activeCaptures = 0;

    if (typeof navigator !== "undefined" && navigator.mediaDevices?.addEventListener) {
      navigator.mediaDevices.addEventListener("devicechange", () => {
        this.listInputDevices().catch(() => {});
      });
    }
  }

  isSupported() {
    return typeof window !== "undefined" && Boolean(window.AudioContext || window.webkitAudioContext);
  }

  isMediaCaptureSupported() {
    return typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);
  }

  isConnected() {
    return store.isAudioRealConnected();
  }

  async listInputDevices() {
    if (!navigator?.mediaDevices?.enumerateDevices) {
      this._devices = [];
      return [];
    }
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      let idx = 0;
      const inputs = all
        .filter((d) => d.kind === "audioinput")
        .map((d) => {
          idx += 1;
          return {
            deviceId: d.deviceId,
            label: d.label || `Entrada de audio ${idx} (autorizar al conectar)`,
            rawLabel: d.label || "",
          };
        });
      this._devices = inputs;
      store.emit("audio-real-devices", inputs);
      return inputs;
    } catch {
      this._devices = [];
      return [];
    }
  }

  getCachedDevices() {
    return this._devices;
  }

  _buildAnalyzerGraph(ctx, sourceNode, { connectToDestination = false, monitorMuted = false } = {}) {
    // GainNode explícito en estéreo: preserva 2 canales reales y duplica mono limpiamente a L+R
    const inputGain = ctx.createGain();
    inputGain.gain.value = 1.0;
    inputGain.channelCount = 2;
    inputGain.channelCountMode = "explicit";
    inputGain.channelInterpretation = "speakers";

    const splitter = ctx.createChannelSplitter(2);

    const analyserL = ctx.createAnalyser();
    const analyserR = ctx.createAnalyser();
    for (const an of [analyserL, analyserR]) {
      an.fftSize = FFT_SIZE_MAIN;
      an.smoothingTimeConstant = 0.72;
      an.minDecibels = -100;
      an.maxDecibels = 0;
    }

    // Mid = (L + R) * 0.5, Side = (L - R) * 0.5 para ancho estéreo real por banda
    const midGainL = ctx.createGain();
    const midGainR = ctx.createGain();
    midGainL.gain.value = 0.5;
    midGainR.gain.value = 0.5;

    const sideGainL = ctx.createGain();
    const sideGainR = ctx.createGain();
    sideGainL.gain.value = 0.5;
    sideGainR.gain.value = -0.5;

    const analyserM = ctx.createAnalyser();
    const analyserS = ctx.createAnalyser();
    for (const an of [analyserM, analyserS]) {
      an.fftSize = FFT_SIZE_MS;
      an.smoothingTimeConstant = 0.72;
      an.minDecibels = -100;
      an.maxDecibels = 0;
    }

    // Ponderación K aproximada (ITU-R BS.1770-4): high-shelf +4dB @ 1682Hz + high-pass @ 38Hz
    const makeKChain = () => {
      const shelf = ctx.createBiquadFilter();
      shelf.type = "highshelf";
      shelf.frequency.value = 1681.97;
      shelf.gain.value = 4.0;

      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 38.13;
      hp.Q.value = 0.5;

      const kAn = ctx.createAnalyser();
      kAn.fftSize = FFT_SIZE_K;
      kAn.smoothingTimeConstant = 0.0;

      shelf.connect(hp);
      hp.connect(kAn);
      return { input: shelf, analyser: kAn };
    };

    const kL = makeKChain();
    const kR = makeKChain();

    sourceNode.connect(inputGain);
    inputGain.connect(splitter);

    splitter.connect(analyserL, 0);
    splitter.connect(analyserR, 1);

    splitter.connect(midGainL, 0);
    splitter.connect(midGainR, 1);
    midGainL.connect(analyserM);
    midGainR.connect(analyserM);

    splitter.connect(sideGainL, 0);
    splitter.connect(sideGainR, 1);
    sideGainL.connect(analyserS);
    sideGainR.connect(analyserS);

    splitter.connect(kL.input, 0);
    splitter.connect(kR.input, 1);

    // Sumidero silencioso para evitar que el navegador suspenda el reloj del grafo en MediaStream
    const silentSink = ctx.createGain();
    silentSink.gain.value = 0;
    analyserL.connect(silentSink);
    silentSink.connect(ctx.destination);

    let fileMonitorGain = null;
    if (connectToDestination) {
      fileMonitorGain = ctx.createGain();
      fileMonitorGain.gain.value = monitorMuted ? 0 : 1;
      inputGain.connect(fileMonitorGain);
      fileMonitorGain.connect(ctx.destination);
    }

    this.sourceNode = sourceNode;
    this.inputGain = inputGain;
    this.splitter = splitter;
    this.silentSink = silentSink;
    this.fileMonitorGain = fileMonitorGain;
    this.analyserL = analyserL;
    this.analyserR = analyserR;
    this.analyserM = analyserM;
    this.analyserS = analyserS;
    this.kAnalyserL = kL.analyser;
    this.kAnalyserR = kR.analyser;

    this._bufTimeL = new Float32Array(FFT_SIZE_MAIN);
    this._bufTimeR = new Float32Array(FFT_SIZE_MAIN);
    this._bufTimeKL = new Float32Array(FFT_SIZE_K);
    this._bufTimeKR = new Float32Array(FFT_SIZE_K);
    this._bufFreqL = new Float32Array(analyserL.frequencyBinCount);
    this._bufFreqR = new Float32Array(analyserR.frequencyBinCount);
    this._bufFreqM = new Float32Array(analyserM.frequencyBinCount);
    this._bufFreqS = new Float32Array(analyserS.frequencyBinCount);

    this._precomputeBinMaps(ctx.sampleRate);
  }

  _precomputeBinMaps(sampleRate) {
    const mainBinHz = sampleRate / FFT_SIZE_MAIN;
    const msBinHz = sampleRate / FFT_SIZE_MS;
    const mainMaxIdx = FFT_SIZE_MAIN / 2 - 1;
    const msMaxIdx = FFT_SIZE_MS / 2 - 1;

    this._bandSpecs = GIBSON_BANDS.map((b) => {
      const startMain = clamp(Math.floor(b.minHz / mainBinHz), 1, mainMaxIdx);
      const endMain = clamp(Math.ceil(b.maxHz / mainBinHz), startMain, mainMaxIdx);
      const startMs = clamp(Math.floor(b.minHz / msBinHz), 1, msMaxIdx);
      const endMs = clamp(Math.ceil(b.maxHz / msBinHz), startMs, msMaxIdx);
      const octaves = Math.max(0.25, Math.log2(b.maxHz / b.minHz));
      return { ...b, startMain, endMain, startMs, endMs, octaves };
    });

    const stepRatio = Math.pow(20000 / 20, 0.5 / (SPECTRUM_POINTS - 1));
    this._logSpecs = LOG_SPECTRUM_FREQS.map((freqHz) => {
      const fLo = Math.max(20, freqHz / stepRatio);
      const fHi = Math.min(20000, freqHz * stepRatio);
      const exactMain = clamp(freqHz / mainBinHz, 1, mainMaxIdx);
      const startMain = clamp(Math.floor(fLo / mainBinHz), 1, mainMaxIdx);
      const endMain = clamp(Math.ceil(fHi / mainBinHz), startMain, mainMaxIdx);
      const exactMs = clamp(freqHz / msBinHz, 1, msMaxIdx);
      const startMs = clamp(Math.floor(fLo / msBinHz), 1, msMaxIdx);
      const endMs = clamp(Math.ceil(fHi / msBinHz), startMs, msMaxIdx);
      // Compensación +3 dB/oct para lectura tipo mastering RTA (ruido rosa plano)
      const pinkTiltDb = 3.01 * Math.log2(freqHz / 1000);
      return { freqHz, exactMain, startMain, endMain, exactMs, startMs, endMs, pinkTiltDb };
    });
  }

  async connectInputDevice(deviceId = "") {
    if (!this.isSupported()) {
      const msg = "Tu navegador no soporta Web Audio API.";
      store.setAudioRealState({ status: "error", errorMessage: msg });
      throw new Error(msg);
    }
    if (!this.isMediaCaptureSupported()) {
      const msg = "Captura de audio bloqueada por el navegador (usá localhost o HTTPS).";
      store.setAudioRealState({ status: "error", errorMessage: msg });
      throw new Error(msg);
    }

    this.disconnect({ emit: false });
    store.setAudioRealState({
      status: "connecting",
      sourceType: "device",
      deviceId: deviceId || "",
      errorMessage: "",
    });

    const baseAudioConstraints = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 2,
    };

    let stream = null;
    try {
      const audioConstraints = deviceId
        ? { ...baseAudioConstraints, deviceId: { exact: deviceId } }
        : baseAudioConstraints;
      stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints, video: false });
    } catch (err) {
      if (deviceId && (err?.name === "OverconstrainedError" || err?.name === "NotFoundError")) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: baseAudioConstraints, video: false });
        } catch (err2) {
          this._handleConnectError(err2);
          return false;
        }
      } else {
        this._handleConnectError(err);
        return false;
      }
    }

    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioCtx({ latencyHint: "interactive" });
      if (ctx.state === "suspended") await ctx.resume();

      const sourceNode = ctx.createMediaStreamSource(stream);
      this.ctx = ctx;
      this.stream = stream;
      this._buildAnalyzerGraph(ctx, sourceNode, { connectToDestination: false });

      const audioTrack = stream.getAudioTracks()[0];
      const trackSettings = audioTrack?.getSettings?.() || {};
      const resolvedId = trackSettings.deviceId || deviceId || "";
      const resolvedLabel = audioTrack?.label || "Entrada de audio";

      audioTrack?.addEventListener("ended", () => {
        if (this.stream === stream) {
          this.disconnect();
          store.setAudioRealState({
            status: "disconnected",
            errorMessage: "La entrada de audio se desconectó.",
          });
        }
      });

      // Re-enumera ahora que el navegador otorgó permiso para mostrar nombres reales
      await this.listInputDevices();

      if (resolvedId) {
        store.updateSettings({ audioInputDeviceId: resolvedId });
      }

      this._resetRuntimeState();
      store.setAudioRealState({
        status: "silent",
        sourceType: "device",
        deviceId: resolvedId,
        deviceLabel: resolvedLabel,
        fileName: "",
        filePlaying: false,
        sampleRate: ctx.sampleRate,
        errorMessage: "",
        lastSignalAt: 0,
      });

      this._startLoop();
      return true;
    } catch (err) {
      this._handleConnectError(err);
      return false;
    }
  }

  async connectLocalFile(file) {
    if (!file) return false;
    if (!this.isSupported()) {
      const msg = "Tu navegador no soporta Web Audio API.";
      store.setAudioRealState({ status: "error", errorMessage: msg });
      throw new Error(msg);
    }

    this.disconnect({ emit: false });
    store.setAudioRealState({
      status: "connecting",
      sourceType: "file",
      fileName: file.name || "Audio local",
      errorMessage: "",
    });

    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioCtx({ latencyHint: "interactive" });
      if (ctx.state === "suspended") await ctx.resume();

      const url = URL.createObjectURL(file);
      const audioEl = new Audio();
      audioEl.src = url;
      audioEl.loop = true;
      audioEl.crossOrigin = "anonymous";
      audioEl.preload = "auto";

      const sourceNode = ctx.createMediaElementSource(audioEl);
      this.ctx = ctx;
      this.audioEl = audioEl;
      this.fileObjectUrl = url;

      const muted = Boolean(store.settings.audioFileMonitorMute);
      this._buildAnalyzerGraph(ctx, sourceNode, { connectToDestination: true, monitorMuted: muted });

      audioEl.addEventListener("play", () => {
        store.setAudioRealState({ filePlaying: true });
      });
      audioEl.addEventListener("pause", () => {
        store.setAudioRealState({ filePlaying: false });
      });

      await audioEl.play();

      this._resetRuntimeState();
      store.setAudioRealState({
        status: "connected",
        sourceType: "file",
        deviceId: "",
        deviceLabel: `Archivo: ${file.name}`,
        fileName: file.name || "Audio local",
        filePlaying: true,
        sampleRate: ctx.sampleRate,
        errorMessage: "",
        lastSignalAt: performance.now(),
      });

      this._startLoop();
      return true;
    } catch (err) {
      this._handleConnectError(err);
      return false;
    }
  }

  async toggleFilePlayback() {
    if (!this.audioEl || !this.ctx) return false;
    if (this.ctx.state === "suspended") await this.ctx.resume();
    if (this.audioEl.paused) {
      await this.audioEl.play();
      return true;
    }
    this.audioEl.pause();
    return false;
  }

  setFileMonitorMuted(muted) {
    const isMuted = Boolean(muted);
    store.updateSettings({ audioFileMonitorMute: isMuted });
    if (this.fileMonitorGain && this.ctx) {
      this.fileMonitorGain.gain.setTargetAtTime(isMuted ? 0 : 1, this.ctx.currentTime, 0.015);
    }
  }

  _handleConnectError(err) {
    this.disconnect({ emit: false });
    let msg = err?.message || "No se pudo abrir la entrada de audio.";
    if (err?.name === "NotAllowedError" || err?.name === "PermissionDeniedError") {
      msg = "Permiso de entrada de audio denegado por el navegador.";
    } else if (err?.name === "NotFoundError" || err?.name === "DevicesNotFoundError") {
      msg = "No se encontró el dispositivo de audio seleccionado.";
    } else if (err?.name === "NotReadableError") {
      msg = "El dispositivo está ocupado por otra aplicación (modo exclusivo).";
    }
    store.setAudioRealState({
      status: "error",
      sourceType: null,
      filePlaying: false,
      errorMessage: msg,
    });
  }

  _resetRuntimeState() {
    this._lufsRing = [];
    this._smoothCrest = 0;
    this._smoothCorr = 1;
    this._smoothWidth = 0;
    this._peakHoldL = -Infinity;
    this._peakHoldR = -Infinity;
    this._lastTickAt = 0;
  }

  disconnect({ emit = true } = {}) {
    if (this._rafId !== null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }

    if (this.audioEl) {
      try {
        this.audioEl.pause();
        this.audioEl.src = "";
      } catch {}
      this.audioEl = null;
    }

    if (this.fileObjectUrl) {
      try { URL.revokeObjectURL(this.fileObjectUrl); } catch {}
      this.fileObjectUrl = null;
    }

    if (this.stream) {
      try {
        this.stream.getTracks().forEach((t) => t.stop());
      } catch {}
      this.stream = null;
    }

    try { this.sourceNode?.disconnect(); } catch {}
    try { this.inputGain?.disconnect(); } catch {}
    try { this.splitter?.disconnect(); } catch {}
    try { this.silentSink?.disconnect(); } catch {}
    try { this.fileMonitorGain?.disconnect(); } catch {}

    this.sourceNode = null;
    this.inputGain = null;
    this.splitter = null;
    this.silentSink = null;
    this.fileMonitorGain = null;
    this.analyserL = null;
    this.analyserR = null;
    this.analyserM = null;
    this.analyserS = null;
    this.kAnalyserL = null;
    this.kAnalyserR = null;

    if (this.ctx) {
      const closing = this.ctx;
      this.ctx = null;
      closing.close().catch(() => {});
    }

    this._resetRuntimeState();

    if (emit) {
      store.setAudioRealState({
        status: "disconnected",
        sourceType: null,
        deviceLabel: "",
        fileName: "",
        filePlaying: false,
        errorMessage: "",
        lastSignalAt: 0,
      });
      store.setAudioRealMetrics(createEmptyMetrics());
    }
  }

  _startLoop() {
    if (this._rafId !== null) cancelAnimationFrame(this._rafId);
    const step = (now) => {
      if (!this.ctx || !this.analyserL) {
        this._rafId = null;
        return;
      }
      if (now - this._lastTickAt >= TICK_INTERVAL_MS) {
        this._lastTickAt = now;
        this._analyzeFrame(now);
      }
      this._rafId = requestAnimationFrame(step);
    };
    this._rafId = requestAnimationFrame(step);
  }

  _sampleInterpolatedPower(freqDbBuf, exactIdx) {
    const i0 = Math.floor(exactIdx);
    const i1 = Math.min(freqDbBuf.length - 1, i0 + 1);
    const frac = exactIdx - i0;
    const p0 = dbToPower(freqDbBuf[i0]);
    const p1 = dbToPower(freqDbBuf[i1]);
    return p0 + (p1 - p0) * frac;
  }

  _analyzeFrame(now) {
    const anL = this.analyserL;
    const anR = this.analyserR;
    const anM = this.analyserM;
    const anS = this.analyserS;
    if (!anL || !anR || !anM || !anS || !this.kAnalyserL || !this.kAnalyserR) return;

    anL.getFloatTimeDomainData(this._bufTimeL);
    anR.getFloatTimeDomainData(this._bufTimeR);
    this.kAnalyserL.getFloatTimeDomainData(this._bufTimeKL);
    this.kAnalyserR.getFloatTimeDomainData(this._bufTimeKR);

    anL.getFloatFrequencyData(this._bufFreqL);
    anR.getFloatFrequencyData(this._bufFreqR);
    anM.getFloatFrequencyData(this._bufFreqM);
    anS.getFloatFrequencyData(this._bufFreqS);

    // 1. Dominio temporal: últimos 2048 samples (~42ms) para Peak, RMS, Crest, Correlación y Ancho M/S
    const tLen = this._bufTimeL.length;
    const winSize = 2048;
    const startIdx = Math.max(0, tLen - winSize);

    let peakL = 0;
    let peakR = 0;
    let truePeak = 0;
    let sumSqL = 0;
    let sumSqR = 0;
    let sumLR = 0;
    let sumSqM = 0;
    let sumSqS = 0;

    for (let i = startIdx; i < tLen; i++) {
      const l = this._bufTimeL[i];
      const r = this._bufTimeR[i];
      const al = Math.abs(l);
      const ar = Math.abs(r);
      if (al > peakL) peakL = al;
      if (ar > peakR) peakR = ar;
      sumSqL += l * l;
      sumSqR += r * r;
      sumLR += l * r;

      const m = (l + r) * 0.70710678;
      const s = (l - r) * 0.70710678;
      sumSqM += m * m;
      sumSqS += s * s;

      // Aproximación liviana de inter-sample peak (interpolación cúbica solo en crestas altas)
      if (i > startIdx + 1 && i < tLen - 2) {
        if (al > 0.35 && al > truePeak * 0.9) {
          const y0 = this._bufTimeL[i - 1], y1 = l, y2 = this._bufTimeL[i + 1], y3 = this._bufTimeL[i + 2];
          const mid = Math.abs((-y0 + 9 * y1 + 9 * y2 - y3) * 0.0625);
          if (mid > truePeak) truePeak = mid;
        }
        if (ar > 0.35 && ar > truePeak * 0.9) {
          const y0 = this._bufTimeR[i - 1], y1 = r, y2 = this._bufTimeR[i + 1], y3 = this._bufTimeR[i + 2];
          const mid = Math.abs((-y0 + 9 * y1 + 9 * y2 - y3) * 0.0625);
          if (mid > truePeak) truePeak = mid;
        }
      }
    }

    const sampleCount = tLen - startIdx;
    const peakMax = Math.max(peakL, peakR);
    truePeak = Math.max(truePeak, peakMax);

    const peakLDb = linToDb(peakL);
    const peakRDb = linToDb(peakR);
    const peakDb = linToDb(peakMax);
    const truePeakDb = linToDb(truePeak);

    const rmsStereo = Math.sqrt(0.5 * (sumSqL + sumSqR) / sampleCount);
    const rmsDb = linToDb(rmsStereo);

    const rawCrest = Number.isFinite(peakDb) && Number.isFinite(rmsDb)
      ? clamp(peakDb - rmsDb, 0, 30)
      : 0;
    this._smoothCrest = this._smoothCrest * 0.78 + rawCrest * 0.22;

    const denomCorr = Math.sqrt(sumSqL * sumSqR);
    const hasSignal = peakDb > SILENCE_PEAK_DB;
    const rawCorr = hasSignal && denomCorr > 1e-10 ? clamp(sumLR / denomCorr, -1, 1) : 1;
    this._smoothCorr = this._smoothCorr * 0.75 + rawCorr * 0.25;

    const msTotal = sumSqM + sumSqS;
    const rawWidth = hasSignal && msTotal > 1e-10 ? clamp((sumSqS / msTotal) * 2, 0, 1.5) : 0;
    this._smoothWidth = this._smoothWidth * 0.75 + rawWidth * 0.25;

    const lrDenom = sumSqL + sumSqR;
    const lrBalance = hasSignal && lrDenom > 1e-10
      ? clamp((Math.sqrt(sumSqR) - Math.sqrt(sumSqL)) / (Math.sqrt(sumSqR) + Math.sqrt(sumSqL)), -1, 1)
      : 0;

    // 2. LUFS real ponderado K (Momentary 400ms y Short-Term 3000ms)
    let kSqL = 0;
    let kSqR = 0;
    const kLen = this._bufTimeKL.length;
    for (let i = 0; i < kLen; i++) {
      const kl = this._bufTimeKL[i];
      const kr = this._bufTimeKR[i];
      kSqL += kl * kl;
      kSqR += kr * kr;
    }
    const msSumK = (kSqL + kSqR) / kLen;
    this._lufsRing.push({ t: now, msSum: msSumK });
    const cutoffShort = now - 3000;
    while (this._lufsRing.length > 0 && this._lufsRing[0].t < cutoffShort) {
      this._lufsRing.shift();
    }

    let momAcc = 0, momCnt = 0;
    let stAcc = 0, stCnt = 0;
    const cutoffMom = now - 400;
    for (let i = 0; i < this._lufsRing.length; i++) {
      const e = this._lufsRing[i];
      stAcc += e.msSum;
      stCnt += 1;
      if (e.t >= cutoffMom) {
        momAcc += e.msSum;
        momCnt += 1;
      }
    }
    const momMean = momCnt > 0 ? momAcc / momCnt : 0;
    const stMean = stCnt > 0 ? stAcc / stCnt : 0;
    const momentaryLufs = momMean > 1e-12 ? -0.691 + 10 * Math.log10(momMean) : -Infinity;
    const shortTermLufs = stMean > 1e-12 ? -0.691 + 10 * Math.log10(stMean) : -Infinity;

    // 3. Bandas de Gibson (7 franjas + ancho M/S real por banda)
    const bands = new Array(this._bandSpecs.length);
    for (let b = 0; b < this._bandSpecs.length; b++) {
      const sp = this._bandSpecs[b];
      let sumPow = 0;
      for (let i = sp.startMain; i <= sp.endMain; i++) {
        sumPow += 0.5 * (dbToPower(this._bufFreqL[i]) + dbToPower(this._bufFreqR[i]));
      }
      // Calibración por octava para lectura balanceada (ruido rosa parejo entre franjas)
      const bandDb = sumPow > 1e-12 ? clamp(powerToDb(sumPow / sp.octaves) + 6, -100, 0) : -100;
      const norm = clamp((bandDb + 72) / 66, 0, 1);

      let mPow = 0;
      let sPow = 0;
      for (let i = sp.startMs; i <= sp.endMs; i++) {
        mPow += dbToPower(this._bufFreqM[i]);
        sPow += dbToPower(this._bufFreqS[i]);
      }
      const bandWidth = (mPow + sPow) > 1e-11 ? clamp((sPow / (mPow + sPow)) * 2, 0, 1.4) : 0;

      bands[b] = {
        key: sp.key,
        label: sp.label,
        shortLabel: sp.shortLabel,
        minHz: sp.minHz,
        maxHz: sp.maxHz,
        color: sp.color,
        db: bandDb,
        norm,
        width: bandWidth,
      };
    }

    // 4. Espectro logarítmico de 48 puntos (para curva en vivo, REF y EQ Window)
    const spectrumLog = new Array(this._logSpecs.length);
    for (let k = 0; k < this._logSpecs.length; k++) {
      const sp = this._logSpecs[k];
      let avgPow = 0;
      if (sp.endMain <= sp.startMain) {
        avgPow = 0.5 * (
          this._sampleInterpolatedPower(this._bufFreqL, sp.exactMain) +
          this._sampleInterpolatedPower(this._bufFreqR, sp.exactMain)
        );
      } else {
        let sum = 0;
        const cnt = sp.endMain - sp.startMain + 1;
        for (let i = sp.startMain; i <= sp.endMain; i++) {
          sum += 0.5 * (dbToPower(this._bufFreqL[i]) + dbToPower(this._bufFreqR[i]));
        }
        avgPow = sum / cnt;
      }

      const db = avgPow > 1e-12
        ? clamp(powerToDb(avgPow) + sp.pinkTiltDb + 18, -100, 0)
        : -100;
      const norm = clamp((db + 78) / 72, 0, 1);

      let mPow = 0;
      let sPow = 0;
      if (sp.endMs <= sp.startMs) {
        mPow = this._sampleInterpolatedPower(this._bufFreqM, sp.exactMs);
        sPow = this._sampleInterpolatedPower(this._bufFreqS, sp.exactMs);
      } else {
        for (let i = sp.startMs; i <= sp.endMs; i++) {
          mPow += dbToPower(this._bufFreqM[i]);
          sPow += dbToPower(this._bufFreqS[i]);
        }
      }
      const width = (mPow + sPow) > 1e-11 ? clamp((sPow / (mPow + sPow)) * 2, 0, 1.4) : 0;
      spectrumLog[k] = { freqHz: sp.freqHz, db, norm, width };
    }

    // 5. Centroide espectral real (escala logarítmica perceptual) y dispersión en octavas
    let centroidHz = 0;
    let spreadOctaves = 0;
    if (this._activeCaptures > 0 && hasSignal && this.ctx) {
      const binHz = this.ctx.sampleRate / FFT_SIZE_MAIN;
      const minBin = Math.max(1, Math.floor(30 / binHz));
      const maxBin = Math.min(this._bufFreqL.length - 1, Math.ceil(18000 / binHz));
      let wSum = 0;
      let logFreqAcc = 0;
      for (let i = minBin; i <= maxBin; i++) {
        const p = 0.5 * (dbToPower(this._bufFreqL[i]) + dbToPower(this._bufFreqR[i]));
        if (p <= 1e-9) continue;
        const f = i * binHz;
        const lf = Math.log2(f);
        wSum += p;
        logFreqAcc += p * lf;
      }
      if (wSum > 1e-9) {
        const meanLogF = logFreqAcc / wSum;
        centroidHz = clamp(Math.pow(2, meanLogF), 25, 18000);
        let varAcc = 0;
        for (let i = minBin; i <= maxBin; i++) {
          const p = 0.5 * (dbToPower(this._bufFreqL[i]) + dbToPower(this._bufFreqR[i]));
          if (p <= 1e-9) continue;
          const diff = Math.log2(i * binHz) - meanLogF;
          varAcc += p * diff * diff;
        }
        spreadOctaves = clamp(Math.sqrt(varAcc / wSum), 0.15, 4.5);
      }
    }

    // 6. Estado Conectado vs Silencio
    const curState = store.audioReal;
    if (hasSignal) {
      if (curState.status !== "connected") {
        store.setAudioRealState({ status: "connected", lastSignalAt: now });
      } else {
        curState.lastSignalAt = now;
      }
    } else if (
      curState.status === "connected" &&
      now - (curState.lastSignalAt || 0) > SILENCE_HOLD_MS
    ) {
      store.setAudioRealState({ status: "silent" });
    }

    store.setAudioRealMetrics({
      momentaryLufs,
      shortTermLufs,
      peakDb,
      peakLDb,
      peakRDb,
      truePeakDb,
      rmsDb,
      crestDb: hasSignal ? this._smoothCrest : 0,
      correlation: this._smoothCorr,
      stereoWidth: this._smoothWidth,
      lrBalance,
      centroidHz,
      spreadOctaves,
      bands,
      spectrumLog,
    });
  }

  getSnapshotMetrics() {
    const m = store.audioReal.metrics;
    return {
      ...m,
      bands: (m.bands || []).map((b) => ({ ...b })),
      spectrumLog: (m.spectrumLog || []).map((p) => ({ ...p })),
    };
  }

  // Utilidad reutilizable para Captura REF (Tanda 2) y Auto-Scan por pista (Tanda 3)
  async captureAverageProfile({
    durationMs = 2000,
    settleMs = 0,
    silenceThresholdDb = -58,
    onProgress = null,
    signal = null,
  } = {}) {
    if (!this.isConnected()) {
      return { ok: false, silent: true, reason: "Audio Real desconectado" };
    }
    this._activeCaptures += 1;
    try {
      // ... dejá todo el contenido existente de captureAverageProfile acá adentro ...
    

    const waitMs = (ms) =>
      new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(new DOMException("Abortado", "AbortError"));
        const id = setTimeout(() => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        }, ms);
        const onAbort = () => {
          clearTimeout(id);
          reject(new DOMException("Abortado", "AbortError"));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
      });

    if (settleMs > 0) await waitMs(settleMs);

    const bandPowAcc = new Array(GIBSON_BANDS.length).fill(0);
    const bandWidthAcc = new Array(GIBSON_BANDS.length).fill(0);
    const specPowAcc = new Array(SPECTRUM_POINTS).fill(0);
    const specWidthAcc = new Array(SPECTRUM_POINTS).fill(0);

    let lufsPowAcc = 0;
    let rmsPowAcc = 0;
    let peakMaxDb = -Infinity;
    let crestAcc = 0;
    let corrAcc = 0;
    let widthAcc = 0;
    let centroidLogAcc = 0;
    let spreadAcc = 0;
    let centroidWeightSum = 0;

    let activeFrames = 0;
    let totalFrames = 0;
    const t0 = performance.now();
    const stepMs = 40;

    while (performance.now() - t0 < durationMs) {
      if (signal?.aborted) throw new DOMException("Abortado", "AbortError");
      const m = store.audioReal.metrics;
      totalFrames += 1;

      if (Number.isFinite(m.peakDb) && m.peakDb > peakMaxDb) peakMaxDb = m.peakDb;

      if (Number.isFinite(m.peakDb) && m.peakDb >= silenceThresholdDb) {
        activeFrames += 1;
        const w = Math.max(1e-6, dbToPower(Number.isFinite(m.rmsDb) ? m.rmsDb : -60));

        if (Number.isFinite(m.momentaryLufs)) {
          lufsPowAcc += Math.pow(10, (m.momentaryLufs + 0.691) / 10);
        }
        if (Number.isFinite(m.rmsDb)) rmsPowAcc += dbToPower(m.rmsDb);
        crestAcc += m.crestDb || 0;
        corrAcc += Number.isFinite(m.correlation) ? m.correlation : 1;
        widthAcc += m.stereoWidth || 0;

        if (m.centroidHz > 0) {
          centroidLogAcc += Math.log2(m.centroidHz) * w;
          spreadAcc += (m.spreadOctaves || 1) * w;
          centroidWeightSum += w;
        }

        if (Array.isArray(m.bands)) {
          for (let i = 0; i < bandPowAcc.length && i < m.bands.length; i++) {
            bandPowAcc[i] += dbToPower(m.bands[i].db);
            bandWidthAcc[i] += m.bands[i].width || 0;
          }
        }
        if (Array.isArray(m.spectrumLog)) {
          for (let i = 0; i < specPowAcc.length && i < m.spectrumLog.length; i++) {
            specPowAcc[i] += dbToPower(m.spectrumLog[i].db);
            specWidthAcc[i] += m.spectrumLog[i].width || 0;
          }
        }
      }

      if (onProgress) {
        onProgress(clamp((performance.now() - t0) / durationMs, 0, 1));
      }
      await waitMs(stepMs);
      
    }

    if (onProgress) onProgress(1);

    if (activeFrames < 3 || peakMaxDb < silenceThresholdDb) {
      return {
        ok: false,
        silent: true,
        sampleCount: activeFrames,
        totalFrames,
        peakDb: peakMaxDb,
      };
    }

    const avgLufs = lufsPowAcc > 1e-12
      ? -0.691 + 10 * Math.log10(lufsPowAcc / activeFrames)
      : -Infinity;
    const rmsDb = rmsPowAcc > 1e-12 ? powerToDb(rmsPowAcc / activeFrames) : -Infinity;
    const centroidHz = centroidWeightSum > 0
      ? clamp(Math.pow(2, centroidLogAcc / centroidWeightSum), 25, 18000)
      : 1000;
    const spreadOctaves = centroidWeightSum > 0
      ? clamp(spreadAcc / centroidWeightSum, 0.2, 4.2)
      : 1.0;

    const bands = GIBSON_BANDS.map((b, i) => {
      const db = bandPowAcc[i] > 1e-12 ? clamp(powerToDb(bandPowAcc[i] / activeFrames), -100, 0) : -100;
      return {
        key: b.key,
        label: b.label,
        shortLabel: b.shortLabel,
        minHz: b.minHz,
        maxHz: b.maxHz,
        color: b.color,
        db,
        norm: clamp((db + 72) / 66, 0, 1),
        width: bandWidthAcc[i] / activeFrames,
      };
    });

    const spectrumLog = LOG_SPECTRUM_FREQS.map((freqHz, i) => {
      const db = specPowAcc[i] > 1e-12 ? clamp(powerToDb(specPowAcc[i] / activeFrames), -100, 0) : -100;
      return {
        freqHz,
        db,
        norm: clamp((db + 78) / 72, 0, 1),
        width: specWidthAcc[i] / activeFrames,
      };
    });

    return {
      ok: true,
      silent: false,
      capturedAt: Date.now(),
      sampleCount: activeFrames,
      totalFrames,
      avgLufs,
      peakDb: peakMaxDb,
      rmsDb,
      crestDb: crestAcc / activeFrames,
      correlation: clamp(corrAcc / activeFrames, -1, 1),
      stereoWidth: clamp(widthAcc / activeFrames, 0, 1.5),
      centroidHz,
      spreadOctaves,
      bands,
      spectrumLog,
    };
    } finally {
      this._activeCaptures = Math.max(0, this._activeCaptures - 1);
    }
  }

}

export const audioAnalyzerService = new AudioAnalyzerService();