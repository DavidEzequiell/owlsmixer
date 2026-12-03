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
const TICK_INTERVAL_MS = 50; // ~20 fps
const LUFS_RING_CAPACITY = 96; // > 4.5s a 20 fps

// Corrección analítica exacta de ventana Blackman (W3C Web Audio AnalyserNode: a0=0.42, a1=0.5, a2=0.08)
// W2 = 0.42^2 + 0.5^2/2 + 0.08^2/2 = 0.3046 -> espectro unilateral = 2 / W2 = 6.565988 (+8.1730 dB)
const BLACKMAN_W2 = 0.42 * 0.42 + 0.5 * 0.5 * 0.5 + 0.08 * 0.08 * 0.5;
const FFT_ONE_SIDED_POWER_CORR = 2 / BLACKMAN_W2;
const NOMINAL_LOG_STEP_RATIO = Math.pow(20000 / 20, 0.5 / (SPECTRUM_POINTS - 1));
const NOMINAL_LOG_BAND_OCTAVES = Math.log2(NOMINAL_LOG_STEP_RATIO * NOMINAL_LOG_STEP_RATIO);

function linToDb(v) {
  if (!Number.isFinite(v) || v <= 1e-7) return -Infinity;
  return 20 * Math.log10(v);
}

function powerToDb(p) {
  if (!Number.isFinite(p) || p <= 1e-12) return -Infinity;
  return 10 * Math.log10(p);
}

function dbToPower(db) {
  if (!Number.isFinite(db) || db <= -110) return 0;
  return Math.pow(10, db / 10);
}

/**
 * Curva perceptual calibrada en dB para el centroide en Eje Y:
 * - Protege <100 Hz (caída muy suave para que Kick/Bajo/808 sigan abajo)
 * - Pendiente log suave en medios + resonancia de oído humano ISO-226 en 2–5 kHz (~+8.2 dB)
 * - Rolloff suave por encima de 8 kHz
 */
export function computePerceptualWeightDb(freqHz) {
  const f = clamp(freqHz, 20, 20000);
  const octFrom100 = Math.log2(f / 100);
  const tilt = octFrom100 >= 0
    ? Math.min(6.2, octFrom100 * 1.55)
    : Math.max(-2.2, octFrom100 * 0.85);
  const presDist = Math.log2(f / 3200);
  const presenceBump = 2.0 * Math.exp(-0.5 * (presDist / 1.15) * (presDist / 1.15));
  const airRoll = f > 8000 ? -2.8 * Math.log2(f / 8000) : 0;
  return tilt + presenceBump + airRoll;
}

/**
 * Extrae las bandas dominantes reales (hasta 3) priorizando banda principal y picos locales
 * separados (ej. caja con cuerpo en ~200 Hz y brillo en ~4 kHz).
 */
export function extractDominantBands(bands, { maxCount = 3, windowDb = 6.5, minDb = -68 } = {}) {
  if (!Array.isArray(bands) || bands.length === 0) return [];
  let maxDb = -Infinity;
  for (let i = 0; i < bands.length; i++) {
    const db = bands[i]?.db;
    if (Number.isFinite(db) && db > maxDb) maxDb = db;
  }
  if (!Number.isFinite(maxDb) || maxDb < minDb) return [];

  const threshold = Math.max(minDb, maxDb - windowDb);
  const candidates = [];
  for (let i = 0; i < bands.length; i++) {
    const b = bands[i];
    if (!b || !Number.isFinite(b.db) || b.db < threshold) continue;
    const prevDb = i > 0 && Number.isFinite(bands[i - 1].db) ? bands[i - 1].db : -Infinity;
    const nextDb = i < bands.length - 1 && Number.isFinite(bands[i + 1].db) ? bands[i + 1].db : -Infinity;
    const isLocalPeak = b.db >= prevDb - 0.35 && b.db >= nextDb - 0.35;
    candidates.push({
      key: b.key,
      label: b.label,
      shortLabel: b.shortLabel,
      db: Math.round(b.db * 10) / 10,
      peakHz: Math.round(b.peakHz || Math.sqrt(b.minHz * b.maxHz)),
      relDb: Math.round((b.db - maxDb) * 10) / 10,
      isLocalPeak,
    });
  }

  candidates.sort((a, b) => {
    if (a.relDb === 0 && b.relDb !== 0) return -1;
    if (b.relDb === 0 && a.relDb !== 0) return 1;
    if (a.isLocalPeak !== b.isLocalPeak && Math.abs(a.db - b.db) < 3.0) {
      return a.isLocalPeak ? -1 : 1;
    }
    return b.db - a.db;
  });

  return candidates.slice(0, maxCount).map(({ isLocalPeak, ...rest }) => rest);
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
    rmsDb: -100,
    peakHz: Math.round(Math.sqrt(b.minHz * b.maxHz)),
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
    effFreqHz: freqHz,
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
    dominantBands: [],
    spectrumLog: buildEmptySpectrum(),
  };
}

/**
 * Rango fraccional exacto sobre bins FFT:
 * Cada bin i cubre [(i - 0.5) * binHz, (i + 0.5) * binHz].
 * Elimina doble conteo en bordes y distorsión en Sub/Graves.
 */
function buildFractionalBinRange(fLo, fHi, binHz, maxIdx) {
  const nyquistSafe = (maxIdx + 0.5) * binHz;
  const loHz = clamp(fLo, 0.5 * binHz, nyquistSafe - 0.01);
  const hiHz = clamp(fHi, loHz + 0.01, nyquistSafe);

  const start = clamp(Math.floor(loHz / binHz + 0.5), 1, maxIdx);
  const end = clamp(Math.floor(hiHz / binHz + 0.5), start, maxIdx);

  if (start === end) {
    const bLo = Math.max(loHz, (start - 0.5) * binHz);
    const bHi = Math.min(hiHz, (start + 0.5) * binHz);
    return {
      start,
      end,
      startWeight: Math.max(0, (bHi - bLo) / binHz),
      endWeight: 0,
      actualOctaves: Math.max(1e-4, Math.log2(hiHz / loHz)),
    };
  }

  const firstHi = (start + 0.5) * binHz;
  const firstLo = Math.max(loHz, (start - 0.5) * binHz);
  const lastLo = (end - 0.5) * binHz;
  const lastHi = Math.min(hiHz, (end + 0.5) * binHz);

  return {
    start,
    end,
    startWeight: Math.max(0, (firstHi - firstLo) / binHz),
    endWeight: Math.max(0, (lastHi - lastLo) / binHz),
    actualOctaves: Math.max(1e-4, Math.log2(hiHz / loHz)),
  };
}

function integrateFractionalPower(powBuf, range) {
  if (range.start === range.end) {
    return powBuf[range.start] * range.startWeight;
  }
  let sum = powBuf[range.start] * range.startWeight + powBuf[range.end] * range.endWeight;
  for (let i = range.start + 1; i < range.end; i++) {
    sum += powBuf[i];
  }
  return sum;
}

// =========================================================================
// UTILIDADES DSP PURAS PARA AUTO-CALIBRACIÓN INTERNA (SIN DEPENDENCIAS)
// =========================================================================
function radix2FFT(re, im, inverse = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let tmp = re[i]; re[i] = re[j]; re[j] = tmp;
      tmp = im[i]; im[i] = im[j]; im[j] = tmp;
    }
  }
  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (sign * 2 * Math.PI) / len;
    const wLenRe = Math.cos(ang);
    const wLenIm = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextWRe = wRe * wLenRe - wIm * wLenIm;
        wIm = wRe * wLenIm + wIm * wLenRe;
        wRe = nextWRe;
      }
    }
  }
  if (inverse) {
    const invN = 1 / n;
    for (let i = 0; i < n; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

function computeAnalyserBlackmanDb(timeSamples, outFreqDb) {
  const n = timeSamples.length;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const twoPiOverN = (2 * Math.PI) / n;
  for (let i = 0; i < n; i++) {
    const w = 0.42 - 0.5 * Math.cos(twoPiOverN * i) + 0.08 * Math.cos(2 * twoPiOverN * i);
    re[i] = timeSamples[i] * w;
  }
  radix2FFT(re, im, false);
  const bins = n >> 1;
  const invN = 1 / n;
  for (let k = 0; k < bins; k++) {
    const mag = Math.hypot(re[k], im[k]) * invN;
    outFreqDb[k] = mag > 1e-12 ? 20 * Math.log10(mag) : -240;
  }
}

function applyKWeightingBiquads(samples, sampleRate) {
  // Exacto a makeKChain(): High-Shelf +4 dB @ 1681.97 Hz (S=1) + High-Pass @ 38.13 Hz (Q=0.5)
  const makeShelf = () => {
    const A = Math.pow(10, 4.0 / 40);
    const w0 = (2 * Math.PI * 1681.97) / sampleRate;
    const cosW = Math.cos(w0);
    const sinW = Math.sin(w0);
    const alpha = sinW * Math.SQRT1_2;
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
    const a0 = (A + 1) - (A - 1) * cosW + twoSqrtAAlpha;
    return {
      b0: (A * ((A + 1) + (A - 1) * cosW + twoSqrtAAlpha)) / a0,
      b1: (-2 * A * ((A - 1) + (A + 1) * cosW)) / a0,
      b2: (A * ((A + 1) + (A - 1) * cosW - twoSqrtAAlpha)) / a0,
      a1: (2 * ((A - 1) - (A + 1) * cosW)) / a0,
      a2: ((A + 1) - (A - 1) * cosW - twoSqrtAAlpha) / a0,
    };
  };
  const makeHp = () => {
    const w0 = (2 * Math.PI * 38.13) / sampleRate;
    const cosW = Math.cos(w0);
    const sinW = Math.sin(w0);
    const alpha = sinW / (2 * 0.5);
    const a0 = 1 + alpha;
    return {
      b0: ((1 + cosW) * 0.5) / a0,
      b1: (-(1 + cosW)) / a0,
      b2: ((1 + cosW) * 0.5) / a0,
      a1: (-2 * cosW) / a0,
      a2: (1 - alpha) / a0,
    };
  };
  const runBiquad = (input, c) => {
    const out = new Float32Array(input.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < input.length; i++) {
      const x0 = input[i];
      const y0 = c.b0 * x0 + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
      out[i] = y0;
      x2 = x1; x1 = x0;
      y2 = y1; y1 = y0;
    }
    return out;
  };
  return runBiquad(runBiquad(samples, makeShelf()), makeHp());
}

function makeSeededRng(seed = 1337) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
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

    // Ring buffer circular Zero-GC para LUFS Momentary (400ms) y Short-Term (3000ms)
    this._lufsRingT = new Float64Array(LUFS_RING_CAPACITY);
    this._lufsRingVal = new Float64Array(LUFS_RING_CAPACITY);
    this._lufsHead = 0;
    this._lufsCount = 0;

    this._smoothCrest = 0;
    this._smoothCorr = 1;
    this._smoothWidth = 0;
    this._peakHoldL = -Infinity;
    this._peakHoldR = -Infinity;

    // Buffers reutilizables Zero-GC
    this._bufTimeL = new Float32Array(FFT_SIZE_MAIN);
    this._bufTimeR = new Float32Array(FFT_SIZE_MAIN);
    this._bufTimeKL = new Float32Array(FFT_SIZE_K);
    this._bufTimeKR = new Float32Array(FFT_SIZE_K);
    this._bufFreqL = new Float32Array(FFT_SIZE_MAIN >> 1);
    this._bufFreqR = new Float32Array(FFT_SIZE_MAIN >> 1);
    this._bufFreqM = new Float32Array(FFT_SIZE_MS >> 1);
    this._bufFreqS = new Float32Array(FFT_SIZE_MS >> 1);

    // Buffers scratch de potencia lineal (convierte dB->P una sola vez por bin)
    this._bufPowMain = new Float32Array(FFT_SIZE_MAIN >> 1);
    this._bufPowM = new Float32Array(FFT_SIZE_MS >> 1);
    this._bufPowS = new Float32Array(FFT_SIZE_MS >> 1);

    // Scratch para centroide perceptual sobre los 48 puntos constant-Q
    this._scratchSpecPow = new Float64Array(SPECTRUM_POINTS);
    this._scratchSpecDb = new Float64Array(SPECTRUM_POINTS);
    this._scratchSpecEffFreq = new Float64Array(SPECTRUM_POINTS);

    // Pool de salida reutilizable Zero-GC
    this._poolBands = buildEmptyBands();
    this._poolSpectrum = buildEmptySpectrum();
    this._poolMetrics = createEmptyMetrics();
    this._poolMetrics.bands = this._poolBands;
    this._poolMetrics.spectrumLog = this._poolSpectrum;

    this._bandSpecs = [];
    this._logSpecs = [];
    this._mainBinHz = 48000 / FFT_SIZE_MAIN;
    this._precomputeBinMaps(48000);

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

    // Reutiliza los buffers existentes si ya coinciden en tamaño
    if (this._bufFreqL.length !== analyserL.frequencyBinCount) {
      this._bufFreqL = new Float32Array(analyserL.frequencyBinCount);
      this._bufFreqR = new Float32Array(analyserR.frequencyBinCount);
      this._bufPowMain = new Float32Array(analyserL.frequencyBinCount);
    }
    if (this._bufFreqM.length !== analyserM.frequencyBinCount) {
      this._bufFreqM = new Float32Array(analyserM.frequencyBinCount);
      this._bufFreqS = new Float32Array(analyserS.frequencyBinCount);
      this._bufPowM = new Float32Array(analyserM.frequencyBinCount);
      this._bufPowS = new Float32Array(analyserS.frequencyBinCount);
    }

    this._precomputeBinMaps(ctx.sampleRate);
  }

  _buildBinMapsForSampleRate(sampleRate) {
    const mainBinHz = sampleRate / FFT_SIZE_MAIN;
    const msBinHz = sampleRate / FFT_SIZE_MS;
    const mainMaxIdx = (FFT_SIZE_MAIN >> 1) - 1;
    const msMaxIdx = (FFT_SIZE_MS >> 1) - 1;

    const bandSpecs = GIBSON_BANDS.map((b) => {
      const mainRange = buildFractionalBinRange(b.minHz, b.maxHz, mainBinHz, mainMaxIdx);
      const msRange = buildFractionalBinRange(b.minHz, b.maxHz, msBinHz, msMaxIdx);
      const octaves = Math.max(0.25, mainRange.actualOctaves);
      return {
        ...b,
        mainRange,
        msRange,
        octaves,
      };
    });

    const logSpecs = LOG_SPECTRUM_FREQS.map((freqHz) => {
      const fLo = freqHz / NOMINAL_LOG_STEP_RATIO;
      const fHi = freqHz * NOMINAL_LOG_STEP_RATIO;
      const mainRange = buildFractionalBinRange(fLo, fHi, mainBinHz, mainMaxIdx);
      const msRange = buildFractionalBinRange(fLo, fHi, msBinHz, msMaxIdx);
      // Si el borde superior toca Nyquist, compensa el ancho recortado para mantener respuesta plana
      const edgeScale = NOMINAL_LOG_BAND_OCTAVES / Math.max(1e-4, mainRange.actualOctaves);
      const perceptualWeightLin = Math.pow(10, computePerceptualWeightDb(freqHz) / 10);
      return {
        freqHz,
        mainRange,
        msRange,
        edgeScale,
        perceptualWeightLin,
      };
    });

    return { mainBinHz, msBinHz, bandSpecs, logSpecs };
  }

  _precomputeBinMaps(sampleRate) {
    const maps = this._buildBinMapsForSampleRate(sampleRate);
    this._mainBinHz = maps.mainBinHz;
    this._bandSpecs = maps.bandSpecs;
    this._logSpecs = maps.logSpecs;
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
    this._lufsHead = 0;
    this._lufsCount = 0;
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

  /**
   * Núcleo DSP Zero-GC compartido entre tiempo real y auto-calibración sintética.
   * Escribe in-place en `outMetrics` (`outMetrics.bands` y `outMetrics.spectrumLog`).
   */
  _computeSpectrumAndMetrics({
    bufTimeL,
    bufTimeR,
    bufTimeKL,
    bufTimeKR,
    bufFreqL,
    bufFreqR,
    bufFreqM,
    bufFreqS,
    bufPowMain,
    bufPowM,
    bufPowS,
    bandSpecs,
    logSpecs,
    mainBinHz,
    now,
    useSmoothing,
    outMetrics,
  }) {
    // 1. Dominio temporal: últimos 2048 samples (~42ms)
    const tLen = bufTimeL.length;
    const winSize = Math.min(2048, tLen);
    const startIdx = tLen - winSize;

    let peakL = 0;
    let peakR = 0;
    let truePeak = 0;
    let sumSqL = 0;
    let sumSqR = 0;
    let sumLR = 0;
    let sumSqM = 0;
    let sumSqS = 0;

    for (let i = startIdx; i < tLen; i++) {
      const l = bufTimeL[i];
      const r = bufTimeR[i];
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

      if (i > startIdx + 1 && i < tLen - 2) {
        if (al > 0.35 && al > truePeak * 0.9) {
          const y0 = bufTimeL[i - 1], y1 = l, y2 = bufTimeL[i + 1], y3 = bufTimeL[i + 2];
          const mid = Math.abs((-y0 + 9 * y1 + 9 * y2 - y3) * 0.0625);
          if (mid > truePeak) truePeak = mid;
        }
        if (ar > 0.35 && ar > truePeak * 0.9) {
          const y0 = bufTimeR[i - 1], y1 = r, y2 = bufTimeR[i + 1], y3 = bufTimeR[i + 2];
          const mid = Math.abs((-y0 + 9 * y1 + 9 * y2 - y3) * 0.0625);
          if (mid > truePeak) truePeak = mid;
        }
      }
    }

    const peakMax = Math.max(peakL, peakR);
    truePeak = Math.max(truePeak, peakMax);

    const peakLDb = linToDb(peakL);
    const peakRDb = linToDb(peakR);
    const peakDb = linToDb(peakMax);
    const truePeakDb = linToDb(truePeak);

    const rmsStereo = Math.sqrt(0.5 * (sumSqL + sumSqR) / winSize);
    const rmsDb = linToDb(rmsStereo);

    const rawCrest = Number.isFinite(peakDb) && Number.isFinite(rmsDb)
      ? clamp(peakDb - rmsDb, 0, 30)
      : 0;
    const denomCorr = Math.sqrt(sumSqL * sumSqR);
    const hasSignal = peakDb > SILENCE_PEAK_DB;
    const rawCorr = hasSignal && denomCorr > 1e-10 ? clamp(sumLR / denomCorr, -1, 1) : 1;
    const msTotal = sumSqM + sumSqS;
    const rawWidth = hasSignal && msTotal > 1e-10 ? clamp((sumSqS / msTotal) * 2, 0, 1.5) : 0;

    if (useSmoothing) {
      this._smoothCrest = this._smoothCrest * 0.78 + rawCrest * 0.22;
      this._smoothCorr = this._smoothCorr * 0.75 + rawCorr * 0.25;
      this._smoothWidth = this._smoothWidth * 0.75 + rawWidth * 0.25;
    }

    const lrDenom = sumSqL + sumSqR;
    const lrBalance = hasSignal && lrDenom > 1e-10
      ? clamp((Math.sqrt(sumSqR) - Math.sqrt(sumSqL)) / (Math.sqrt(sumSqR) + Math.sqrt(sumSqL)), -1, 1)
      : 0;

    // 2. LUFS ponderado K (ITU-R BS.1770-4) con ring buffer circular Zero-GC
    let kSqL = 0;
    let kSqR = 0;
    const kLen = bufTimeKL.length;
    for (let i = 0; i < kLen; i++) {
      const kl = bufTimeKL[i];
      const kr = bufTimeKR[i];
      kSqL += kl * kl;
      kSqR += kr * kr;
    }
    const msSumK = (kSqL + kSqR) / kLen;

    let momentaryLufs = -Infinity;
    let shortTermLufs = -Infinity;
    if (useSmoothing) {
      this._lufsRingT[this._lufsHead] = now;
      this._lufsRingVal[this._lufsHead] = msSumK;
      this._lufsHead = (this._lufsHead + 1) % LUFS_RING_CAPACITY;
      if (this._lufsCount < LUFS_RING_CAPACITY) this._lufsCount += 1;

      const cutoffShort = now - 3000;
      const cutoffMom = now - 400;
      let momAcc = 0, momCnt = 0;
      let stAcc = 0, stCnt = 0;

      for (let i = 0; i < this._lufsCount; i++) {
        const idx = (this._lufsHead - 1 - i + LUFS_RING_CAPACITY) % LUFS_RING_CAPACITY;
        const ts = this._lufsRingT[idx];
        if (ts < cutoffShort) break;
        const val = this._lufsRingVal[idx];
        stAcc += val;
        stCnt += 1;
        if (ts >= cutoffMom) {
          momAcc += val;
          momCnt += 1;
        }
      }
      const momMean = momCnt > 0 ? momAcc / momCnt : 0;
      const stMean = stCnt > 0 ? stAcc / stCnt : 0;
      momentaryLufs = momMean > 1e-12 ? -0.691 + 10 * Math.log10(momMean) : -Infinity;
      shortTermLufs = stMean > 1e-12 ? -0.691 + 10 * Math.log10(stMean) : -Infinity;
    } else {
      momentaryLufs = msSumK > 1e-12 ? -0.691 + 10 * Math.log10(msSumK) : -Infinity;
      shortTermLufs = momentaryLufs;
    }

    // 3. Conversión única dB -> potencia lineal por bin (Zero-GC, ~60% menos Math.pow)
    const nMain = bufFreqL.length;
    for (let i = 0; i < nMain; i++) {
      bufPowMain[i] = 0.5 * (dbToPower(bufFreqL[i]) + dbToPower(bufFreqR[i]));
    }
    const nMs = bufFreqM.length;
    for (let i = 0; i < nMs; i++) {
      bufPowM[i] = dbToPower(bufFreqM[i]);
      bufPowS[i] = dbToPower(bufFreqS[i]);
    }

    // 4. Bandas de Gibson (7 franjas exactas con integración fraccional + corrección Blackman)
    const outBands = outMetrics.bands;
    for (let b = 0; b < bandSpecs.length; b++) {
      const sp = bandSpecs[b];
      const mr = sp.mainRange;
      const sumPowRaw = integrateFractionalPower(bufPowMain, mr);
      const trueRmsPow = sumPowRaw * FFT_ONE_SIDED_POWER_CORR;
      const rmsBandDb = trueRmsPow > 1e-12 ? clamp(powerToDb(trueRmsPow), -100, 0) : -100;
      // Densidad calibrada por octava (ruido rosa plano en las 7 bandas)
      const bandDb = trueRmsPow > 1e-12
        ? clamp(powerToDb(trueRmsPow / sp.octaves), -100, 0)
        : -100;
      const norm = clamp((bandDb + 72) / 66, 0, 1);

      // Frecuencia pico real dentro de la banda (para dominantBands)
      let peakBin = mr.start;
      let peakBinPow = -1;
      for (let i = mr.start; i <= mr.end; i++) {
        const p = bufPowMain[i];
        if (p > peakBinPow) {
          peakBinPow = p;
          peakBin = i;
        }
      }
      const peakHz = peakBinPow > 1e-12
        ? Math.round(clamp(peakBin * mainBinHz, sp.minHz, sp.maxHz))
        : Math.round(Math.sqrt(sp.minHz * sp.maxHz));

      const mPow = integrateFractionalPower(bufPowM, sp.msRange);
      const sPow = integrateFractionalPower(bufPowS, sp.msRange);
      const bandWidth = (mPow + sPow) > 1e-11 ? clamp((sPow / (mPow + sPow)) * 2, 0, 1.4) : 0;

      const target = outBands[b];
      target.db = bandDb;
      target.rmsDb = rmsBandDb;
      target.peakHz = peakHz;
      target.norm = norm;
      target.width = bandWidth;
    }

    // 5. Espectro logarítmico de 48 puntos (potencia constant-Q exacta: seno = dBFS exacto, rosa = plano)
    const outSpec = outMetrics.spectrumLog;
    const scPow = this._scratchSpecPow;
    const scDb = this._scratchSpecDb;
    const scEffFreq = this._scratchSpecEffFreq;
    let maxSpecDb = -Infinity;

    for (let k = 0; k < logSpecs.length; k++) {
      const sp = logSpecs[k];
      const mr = sp.mainRange;

      let sumPowRaw = 0;
      let sumFreqPow = 0;
      if (mr.start === mr.end) {
        const wp = bufPowMain[mr.start] * mr.startWeight;
        sumPowRaw = wp;
        sumFreqPow = wp * (mr.start * mainBinHz);
      } else {
        const pStart = bufPowMain[mr.start] * mr.startWeight;
        const pEnd = bufPowMain[mr.end] * mr.endWeight;
        sumPowRaw = pStart + pEnd;
        sumFreqPow = pStart * (mr.start * mainBinHz) + pEnd * (mr.end * mainBinHz);
        for (let i = mr.start + 1; i < mr.end; i++) {
          const p = bufPowMain[i];
          sumPowRaw += p;
          sumFreqPow += p * (i * mainBinHz);
        }
      }

      const trueBandPow = sumPowRaw * FFT_ONE_SIDED_POWER_CORR * sp.edgeScale;
      const db = trueBandPow > 1e-12 ? clamp(powerToDb(trueBandPow), -100, 0) : -100;
      const norm = clamp((db + 78) / 72, 0, 1);
      const effFreqHz = sumPowRaw > 1e-12
        ? clamp(sumFreqPow / sumPowRaw, 20, 20000)
        : sp.freqHz;

      scPow[k] = trueBandPow;
      scDb[k] = db;
      scEffFreq[k] = effFreqHz;
      if (db > maxSpecDb) maxSpecDb = db;

      const mPow = integrateFractionalPower(bufPowM, sp.msRange);
      const sPow = integrateFractionalPower(bufPowS, sp.msRange);
      const width = (mPow + sPow) > 1e-11 ? clamp((sPow / (mPow + sPow)) * 2, 0, 1.4) : 0;

      const pt = outSpec[k];
      pt.effFreqHz = effFreqHz;
      pt.db = db;
      pt.norm = norm;
      pt.width = width;
    }

    // 6. Centroide perceptual calibrado (en vivo, Zero-GC, gate relativo de piso) y dispersión en octavas
    let centroidHz = 0;
    let spreadOctaves = 0;
    if (hasSignal && Number.isFinite(maxSpecDb) && maxSpecDb > -85) {
      const floorDb = Math.max(-84, maxSpecDb - 34);
      let wSum = 0;
      let logFreqAcc = 0;

      for (let k = 0; k < logSpecs.length; k++) {
        if (scDb[k] < floorDb) continue;
        const w = scPow[k] * logSpecs[k].perceptualWeightLin;
        if (w <= 1e-13) continue;
        const lf = Math.log2(scEffFreq[k]);
        wSum += w;
        logFreqAcc += w * lf;
      }

      if (wSum > 1e-13) {
        const meanLogF = logFreqAcc / wSum;
        centroidHz = clamp(Math.pow(2, meanLogF), 25, 18000);
        let varAcc = 0;
        for (let k = 0; k < logSpecs.length; k++) {
          if (scDb[k] < floorDb) continue;
          const w = scPow[k] * logSpecs[k].perceptualWeightLin;
          if (w <= 1e-13) continue;
          const diff = Math.log2(scEffFreq[k]) - meanLogF;
          varAcc += w * diff * diff;
        }
        spreadOctaves = clamp(Math.sqrt(varAcc / wSum), 0.1, 4.5);
      }
    }

    outMetrics.momentaryLufs = momentaryLufs;
    outMetrics.shortTermLufs = shortTermLufs;
    outMetrics.peakDb = peakDb;
    outMetrics.peakLDb = peakLDb;
    outMetrics.peakRDb = peakRDb;
    outMetrics.truePeakDb = truePeakDb;
    outMetrics.rmsDb = rmsDb;
    outMetrics.crestDb = hasSignal ? (useSmoothing ? this._smoothCrest : rawCrest) : 0;
    outMetrics.correlation = useSmoothing ? this._smoothCorr : rawCorr;
    outMetrics.stereoWidth = useSmoothing ? this._smoothWidth : rawWidth;
    outMetrics.lrBalance = lrBalance;
    outMetrics.centroidHz = centroidHz;
    outMetrics.spreadOctaves = spreadOctaves;

    return hasSignal;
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

    const hasSignal = this._computeSpectrumAndMetrics({
      bufTimeL: this._bufTimeL,
      bufTimeR: this._bufTimeR,
      bufTimeKL: this._bufTimeKL,
      bufTimeKR: this._bufTimeKR,
      bufFreqL: this._bufFreqL,
      bufFreqR: this._bufFreqR,
      bufFreqM: this._bufFreqM,
      bufFreqS: this._bufFreqS,
      bufPowMain: this._bufPowMain,
      bufPowM: this._bufPowM,
      bufPowS: this._bufPowS,
      bandSpecs: this._bandSpecs,
      logSpecs: this._logSpecs,
      mainBinHz: this._mainBinHz,
      now,
      useSmoothing: true,
      outMetrics: this._poolMetrics,
    });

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

    store.setAudioRealMetrics(this._poolMetrics);
  }

  getSnapshotMetrics() {
    const m = store.audioReal.metrics;
    const bands = (m.bands || []).map((b) => ({ ...b }));
    return {
      ...m,
      bands,
      dominantBands: extractDominantBands(bands),
      spectrumLog: (m.spectrumLog || []).map((p) => ({ ...p })),
    };
  }

  createCaptureAccumulator({
    silenceThresholdDb = -26,
    frameGateDb = null,
    minActiveFrames = 3,
  } = {}) {
    const resolvedGateDb = Number.isFinite(frameGateDb)
      ? frameGateDb
      : Math.max(-62, silenceThresholdDb - 6);

    const bandPowAcc = new Float64Array(GIBSON_BANDS.length);
    const bandRmsPowAcc = new Float64Array(GIBSON_BANDS.length);
    const bandWidthAcc = new Float64Array(GIBSON_BANDS.length);
    const bandPeakFreqAcc = new Float64Array(GIBSON_BANDS.length);
    const bandPeakWeightAcc = new Float64Array(GIBSON_BANDS.length);
    const specPowAcc = new Float64Array(SPECTRUM_POINTS);
    const specWidthAcc = new Float64Array(SPECTRUM_POINTS);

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

    return {
      pushFrame(m) {
        if (!m) return false;
        totalFrames += 1;
        if (Number.isFinite(m.peakDb) && m.peakDb > peakMaxDb) {
          peakMaxDb = m.peakDb;
        }
        if (!Number.isFinite(m.peakDb) || m.peakDb < resolvedGateDb) {
          return false;
        }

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
            const mb = m.bands[i];
            const bp = dbToPower(mb.db);
            bandPowAcc[i] += bp;
            bandRmsPowAcc[i] += dbToPower(Number.isFinite(mb.rmsDb) ? mb.rmsDb : mb.db);
            bandWidthAcc[i] += mb.width || 0;
            if (mb.peakHz > 0 && bp > 1e-12) {
              bandPeakFreqAcc[i] += Math.log2(mb.peakHz) * bp;
              bandPeakWeightAcc[i] += bp;
            }
          }
        }
        if (Array.isArray(m.spectrumLog)) {
          for (let i = 0; i < specPowAcc.length && i < m.spectrumLog.length; i++) {
            specPowAcc[i] += dbToPower(m.spectrumLog[i].db);
            specWidthAcc[i] += m.spectrumLog[i].width || 0;
          }
        }
        return true;
      },

      getStats() {
        return { activeFrames, totalFrames, peakDb: peakMaxDb };
      },

      isReady() {
        return activeFrames >= minActiveFrames && peakMaxDb >= silenceThresholdDb;
      },

      finalize() {
        if (activeFrames < minActiveFrames || peakMaxDb < silenceThresholdDb) {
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
          const rmsBandDb = bandRmsPowAcc[i] > 1e-12
            ? clamp(powerToDb(bandRmsPowAcc[i] / activeFrames), -100, 0)
            : db;
          const peakHz = bandPeakWeightAcc[i] > 1e-12
            ? Math.round(clamp(Math.pow(2, bandPeakFreqAcc[i] / bandPeakWeightAcc[i]), b.minHz, b.maxHz))
            : Math.round(Math.sqrt(b.minHz * b.maxHz));
          return {
            key: b.key,
            label: b.label,
            shortLabel: b.shortLabel,
            minHz: b.minHz,
            maxHz: b.maxHz,
            color: b.color,
            db,
            rmsDb: rmsBandDb,
            peakHz,
            norm: clamp((db + 72) / 66, 0, 1),
            width: bandWidthAcc[i] / activeFrames,
          };
        });

        const dominantBands = extractDominantBands(bands);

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
          dominantBands,
          spectrumLog,
        };
      },
    };
  }

  flushAnalysisBuffers({ smoothing = null } = {}) {
    this._resetRuntimeState();
    const analysers = [this.analyserL, this.analyserR, this.analyserM, this.analyserS].filter(Boolean);
    if (analysers.length === 0) return;

    const prevSmoothings = analysers.map((an) => an.smoothingTimeConstant);
    try {
      for (const an of analysers) {
        an.smoothingTimeConstant = 0.0;
      }
      // Una lectura con smoothingTimeConstant = 0 descarta 100% la memoria espectral de la pista previa
      this.analyserL?.getFloatFrequencyData(this._bufFreqL);
      this.analyserR?.getFloatFrequencyData(this._bufFreqR);
      this.analyserM?.getFloatFrequencyData(this._bufFreqM);
      this.analyserS?.getFloatFrequencyData(this._bufFreqS);
      this.analyserL?.getFloatTimeDomainData(this._bufTimeL);
      this.analyserR?.getFloatTimeDomainData(this._bufTimeR);
      this.kAnalyserL?.getFloatTimeDomainData(this._bufTimeKL);
      this.kAnalyserR?.getFloatTimeDomainData(this._bufTimeKR);
    } finally {
      const target = typeof smoothing === "number" ? clamp(smoothing, 0, 0.95) : null;
      analysers.forEach((an, idx) => {
        an.smoothingTimeConstant = target !== null ? target : prevSmoothings[idx];
      });
    }
  }

  /**
   * Auto-calibración interna en JS puro (sin plugins ni ruteos externos):
   * 1) Seno 1 kHz a -14.0 dBFS RMS -> verifica dBFS, Hz exactos y RTA.
   * 2) Ruido rosa exacto a -14.0 LUFS -> verifica planitud en 7 bandas y 48 puntos RTA.
   * 3) Espectros sintéticos de instrumentos -> verifica centroide perceptual y bandas dominantes.
   */
  runCalibrationSelfTest({ sampleRate = 48000, log = true } = {}) {
    const maps = this._buildBinMapsForSampleRate(sampleRate);
    const tmpFreqL = new Float32Array(FFT_SIZE_MAIN >> 1);
    const tmpFreqR = new Float32Array(FFT_SIZE_MAIN >> 1);
    const tmpFreqM = new Float32Array(FFT_SIZE_MS >> 1);
    const tmpFreqS = new Float32Array(FFT_SIZE_MS >> 1);
    const tmpPowMain = new Float32Array(FFT_SIZE_MAIN >> 1);
    const tmpPowM = new Float32Array(FFT_SIZE_MS >> 1);
    const tmpPowS = new Float32Array(FFT_SIZE_MS >> 1);
    const tmpMetrics = createEmptyMetrics();

    const evalStereoBlock = (bufL, bufR) => {
      computeAnalyserBlackmanDb(bufL, tmpFreqL);
      computeAnalyserBlackmanDb(bufR, tmpFreqR);

      const msL = bufL.subarray(bufL.length - FFT_SIZE_MS);
      const msR = bufR.subarray(bufR.length - FFT_SIZE_MS);
      const bufM = new Float32Array(FFT_SIZE_MS);
      const bufS = new Float32Array(FFT_SIZE_MS);
      for (let i = 0; i < FFT_SIZE_MS; i++) {
        bufM[i] = 0.5 * (msL[i] + msR[i]);
        bufS[i] = 0.5 * (msL[i] - msR[i]);
      }
      computeAnalyserBlackmanDb(bufM, tmpFreqM);
      computeAnalyserBlackmanDb(bufS, tmpFreqS);

      const kL = applyKWeightingBiquads(bufL, sampleRate).subarray(bufL.length - FFT_SIZE_K);
      const kR = applyKWeightingBiquads(bufR, sampleRate).subarray(bufR.length - FFT_SIZE_K);

      this._computeSpectrumAndMetrics({
        bufTimeL: bufL,
        bufTimeR: bufR,
        bufTimeKL: kL,
        bufTimeKR: kR,
        bufFreqL: tmpFreqL,
        bufFreqR: tmpFreqR,
        bufFreqM: tmpFreqM,
        bufFreqS: tmpFreqS,
        bufPowMain: tmpPowMain,
        bufPowM: tmpPowM,
        bufPowS: tmpPowS,
        bandSpecs: maps.bandSpecs,
        logSpecs: maps.logSpecs,
        mainBinHz: maps.mainBinHz,
        now: 0,
        useSmoothing: false,
        outMetrics: tmpMetrics,
      });
      return tmpMetrics;
    };

    // --- TEST 1: Seno 1 kHz a -14.0 dBFS RMS (pico -10.99 dBFS) ---
    const sineTargetRmsDb = -14.0;
    const sineAmpPeak = Math.pow(10, sineTargetRmsDb / 20) * Math.SQRT2;
    const sineBuf = new Float32Array(FFT_SIZE_MAIN);
    const wSine = (2 * Math.PI * 1000) / sampleRate;
    for (let i = 0; i < FFT_SIZE_MAIN; i++) {
      sineBuf[i] = sineAmpPeak * Math.sin(wSine * i);
    }
    const mSine = evalStereoBlock(sineBuf, sineBuf);
    const midBand = mSine.bands.find((b) => b.key === "mid");
    let rtaPeakPt = mSine.spectrumLog[0];
    for (const pt of mSine.spectrumLog) {
      if (pt.db > rtaPeakPt.db) rtaPeakPt = pt;
    }

    const sineResult = {
      targetRmsDb: sineTargetRmsDb,
      rmsDb: Number(mSine.rmsDb.toFixed(2)),
      peakDb: Number(mSine.peakDb.toFixed(2)),
      centroidHz: Number(mSine.centroidHz.toFixed(1)),
      midBandRmsDb: Number(midBand.rmsDb.toFixed(2)),
      rtaPeakDb: Number(rtaPeakPt.db.toFixed(2)),
      rtaPeakHz: Math.round(rtaPeakPt.effFreqHz || rtaPeakPt.freqHz),
      pass:
        Math.abs(mSine.rmsDb - sineTargetRmsDb) <= 0.15 &&
        Math.abs(mSine.centroidHz - 1000) <= 5 &&
        Math.abs(midBand.rmsDb - sineTargetRmsDb) <= 0.2 &&
        Math.abs(rtaPeakPt.db - sineTargetRmsDb) <= 0.3,
    };

    // --- TEST 2: Ruido rosa plano exacto (síntesis IFFT 1/sqrt(f)) calibrado a -14.0 LUFS ---
    const rng = makeSeededRng(20260095);
    const blocks = 14;
    const pinkBandAcc = new Float64Array(GIBSON_BANDS.length);
    const pinkSpecAcc = new Float64Array(SPECTRUM_POINTS);
    let pinkLufsPowAcc = 0;

    const synthPinkBlock = () => {
      const re = new Float64Array(FFT_SIZE_MAIN);
      const im = new Float64Array(FFT_SIZE_MAIN);
      const half = FFT_SIZE_MAIN >> 1;
      const binHz = sampleRate / FFT_SIZE_MAIN;
      for (let k = 1; k < half; k++) {
        const f = k * binHz;
        if (f < 10 || f > Math.min(22000, sampleRate * 0.48)) continue;
        const amp = 1 / Math.sqrt(f);
        const phi = rng() * 2 * Math.PI;
        re[k] = amp * Math.cos(phi);
        im[k] = amp * Math.sin(phi);
        re[FFT_SIZE_MAIN - k] = re[k];
        im[FFT_SIZE_MAIN - k] = -im[k];
      }
      radix2FFT(re, im, true);
      const out = new Float32Array(FFT_SIZE_MAIN);
      for (let i = 0; i < FFT_SIZE_MAIN; i++) out[i] = re[i];
      return out;
    };

    // Calibra ganancia global del ruido rosa estéreo para clavar -14.0 LUFS
    const rawBlocksL = [];
    const rawBlocksR = [];
    let kPowSum = 0;
    for (let b = 0; b < blocks; b++) {
      const bl = synthPinkBlock();
      const br = synthPinkBlock();
      rawBlocksL.push(bl);
      rawBlocksR.push(br);
      const kl = applyKWeightingBiquads(bl, sampleRate).subarray(FFT_SIZE_MAIN - FFT_SIZE_K);
      const kr = applyKWeightingBiquads(br, sampleRate).subarray(FFT_SIZE_MAIN - FFT_SIZE_K);
      let s = 0;
      for (let i = 0; i < FFT_SIZE_K; i++) s += kl[i] * kl[i] + kr[i] * kr[i];
      kPowSum += s / FFT_SIZE_K;
    }
    const rawLufs = -0.691 + 10 * Math.log10(kPowSum / blocks);
    const pinkGain = Math.pow(10, (-14.0 - rawLufs) / 20);

    for (let b = 0; b < blocks; b++) {
      const bl = rawBlocksL[b];
      const br = rawBlocksR[b];
      for (let i = 0; i < FFT_SIZE_MAIN; i++) {
        bl[i] *= pinkGain;
        br[i] *= pinkGain;
      }
      const mPink = evalStereoBlock(bl, br);
      pinkLufsPowAcc += Math.pow(10, (mPink.momentaryLufs + 0.691) / 10);
      for (let i = 0; i < GIBSON_BANDS.length; i++) {
        pinkBandAcc[i] += dbToPower(mPink.bands[i].db);
      }
      for (let i = 0; i < SPECTRUM_POINTS; i++) {
        pinkSpecAcc[i] += dbToPower(mPink.spectrumLog[i].db);
      }
    }

    const pinkBandsDb = GIBSON_BANDS.map((b, i) => ({
      key: b.key,
      db: Number(powerToDb(pinkBandAcc[i] / blocks).toFixed(2)),
    }));
    const bandVals = pinkBandsDb.map((b) => b.db);
    const pinkBandSpreadDb = Number((Math.max(...bandVals) - Math.min(...bandVals)).toFixed(2));

    const pinkSpecVals = Array.from(pinkSpecAcc, (p) => powerToDb(p / blocks));
    const pinkRtaSpreadDb = Number((Math.max(...pinkSpecVals) - Math.min(...pinkSpecVals)).toFixed(2));
    const pinkMeasuredLufs = Number((-0.691 + 10 * Math.log10(pinkLufsPowAcc / blocks)).toFixed(2));

    const pinkResult = {
      targetLufs: -14.0,
      measuredLufs: pinkMeasuredLufs,
      bandsDb: pinkBandsDb,
      bandSpreadDb: pinkBandSpreadDb,
      rtaSpreadDb: pinkRtaSpreadDb,
      pass:
        Math.abs(pinkMeasuredLufs - -14.0) <= 0.25 &&
        pinkBandSpreadDb <= 1.2 &&
        pinkRtaSpreadDb <= 2.2,
    };

    // --- TEST 3: Validación del Centroide Perceptual sobre instrumentos realistas ---
    const synthInstrument = (bandTargetDb) => {
      const re = new Float64Array(FFT_SIZE_MAIN);
      const im = new Float64Array(FFT_SIZE_MAIN);
      const half = FFT_SIZE_MAIN >> 1;
      const binHz = sampleRate / FFT_SIZE_MAIN;
      for (let k = 1; k < half; k++) {
        const f = k * binHz;
        let db = -95;
        for (let b = 0; b < GIBSON_BANDS.length; b++) {
          if (f >= GIBSON_BANDS[b].minHz && f <= GIBSON_BANDS[b].maxHz) {
            db = bandTargetDb[b];
            break;
          }
        }
        if (db <= -90) continue;
        // Densidad 1/sqrt(f) escalada por nivel objetivo por octava
        const amp = Math.pow(10, db / 20) / Math.sqrt(f);
        const phi = rng() * 2 * Math.PI;
        re[k] = amp * Math.cos(phi);
        im[k] = amp * Math.sin(phi);
        re[FFT_SIZE_MAIN - k] = re[k];
        im[FFT_SIZE_MAIN - k] = -im[k];
      }
      radix2FFT(re, im, true);
      const out = new Float32Array(FFT_SIZE_MAIN);
      let maxAbs = 1e-6;
      for (let i = 0; i < FFT_SIZE_MAIN; i++) {
        const a = Math.abs(re[i]);
        if (a > maxAbs) maxAbs = a;
      }
      const scale = 0.25 / maxAbs;
      for (let i = 0; i < FFT_SIZE_MAIN; i++) out[i] = re[i] * scale;
      return out;
    };

    // Bandas: [sub, bass, lowMid, mid, presence, brilliance, air]
    const instTemplates = [
      { name: "Kick",          target: [-14, -12, -26, -34, -30, -36, -48], minHz: 55,   maxHz: 140 },
      { name: "Bass",          target: [-18, -12, -22, -30, -38, -46, -54], minHz: 75,   maxHz: 190 },
      { name: "Rhythm Guitar", target: [-42, -16, -15, -16, -21, -28, -42], minHz: 450,  maxHz: 1300 },
      { name: "Lead Vocal",    target: [-46, -18, -18, -19, -20, -25, -34], minHz: 700,  maxHz: 2200 },
      { name: "Snare",         target: [-40, -15, -24, -20, -17, -17, -26], minHz: 800,  maxHz: 2600 },
      { name: "Hi-Hat",        target: [-56, -48, -44, -34, -22, -15, -16], minHz: 5000, maxHz: 13000 },
    ];

    const instruments = instTemplates.map((tpl) => {
      const buf = synthInstrument(tpl.target);
      const m = evalStereoBlock(buf, buf);
      const dom = extractDominantBands(m.bands);
      const hz = Math.round(m.centroidHz);
      return {
        name: tpl.name,
        centroidHz: hz,
        spreadOctaves: Number(m.spreadOctaves.toFixed(2)),
        dominant: dom.map((d) => `${d.shortLabel}(~${d.peakHz}Hz)`).join(", "),
        pass: hz >= tpl.minHz && hz <= tpl.maxHz,
      };
    });

    const report = {
      ok: sineResult.pass && pinkResult.pass && instruments.every((x) => x.pass),
      sampleRate,
      fftBlackmanCorrDb: Number((10 * Math.log10(FFT_ONE_SIDED_POWER_CORR)).toFixed(4)),
      sine1k: sineResult,
      pinkNoise: pinkResult,
      instruments,
    };

    if (log && typeof console !== "undefined") {
      console.group(`[Owls3D] Auto-Calibración DSP (${report.ok ? "OK" : "REVISAR"}) @ ${sampleRate} Hz`);
      console.log("Seno 1 kHz @ -14 dBFS:", sineResult);
      console.log("Ruido Rosa @ -14 LUFS:", {
        lufs: pinkResult.measuredLufs,
        bandSpreadDb: pinkResult.bandSpreadDb,
        rtaSpreadDb: pinkResult.rtaSpreadDb,
        pass: pinkResult.pass,
      });
      console.table(pinkBandsDb);
      console.table(instruments);
      console.groupEnd();
    }

    return report;
  }

  async captureAverageProfile({
    durationMs = 2000,
    settleMs = 0,
    flushBuffers = null,
    silenceThresholdDb = -58,
    frameGateDb = null,
    minActiveFrames = 3,
    accumulator = null,
    onProgress = null,
    signal = null,
  } = {}) {
    if (!this.isConnected()) {
      return { ok: false, silent: true, reason: "Audio Real desconectado" };
    }

    const shouldFlush = flushBuffers === null ? settleMs > 0 : Boolean(flushBuffers);
    const analysers = [this.analyserL, this.analyserR, this.analyserM, this.analyserS].filter(Boolean);
    const savedSmoothings = analysers.map((an) => an.smoothingTimeConstant);

    this._activeCaptures += 1;
    try {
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

      if (shouldFlush) {
        // Limpia por completo el historial FFT/M-S/LUFS y usa smoothing bajo durante la captura
        this.flushAnalysisBuffers({ smoothing: 0.22 });
        await waitMs(45);
        const nowFlush = performance.now();
        this._lastTickAt = nowFlush;
        this._analyzeFrame(nowFlush);
      }

      const acc = accumulator || this.createCaptureAccumulator({
        silenceThresholdDb,
        frameGateDb,
        minActiveFrames,
      });

      const t0 = performance.now();
      const stepMs = 40;

      while (performance.now() - t0 < durationMs) {
        if (signal?.aborted) throw new DOMException("Abortado", "AbortError");
        const now = performance.now();
        // Garantiza frames frescos aunque Ableton esté en foco y el navegador throttle rAF
        if (now - this._lastTickAt >= 35) {
          this._lastTickAt = now;
          this._analyzeFrame(now);
        }
        acc.pushFrame(store.audioReal.metrics);
        if (onProgress) {
          onProgress(clamp((now - t0) / durationMs, 0, 1));
        }
        await waitMs(stepMs);
      }

      if (onProgress) onProgress(1);
      return acc.finalize();
    } finally {
      this._activeCaptures = Math.max(0, this._activeCaptures - 1);
      if (this._activeCaptures === 0 && shouldFlush) {
        analysers.forEach((an, idx) => {
          an.smoothingTimeConstant = savedSmoothings[idx] ?? 0.72;
        });
      }
    }
  }
}

export const audioAnalyzerService = new AudioAnalyzerService();

if (typeof window !== "undefined") {
  window.owlsCalibrationTest = (opts) => audioAnalyzerService.runCalibrationSelfTest(opts);
}