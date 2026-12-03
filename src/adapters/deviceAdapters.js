// Patrón Adapter para plugins en Ableton Live (Reverb Return A, EQ y Dinámica por pista).
// Nota AbletonJS v5: param.raw no incluye min/max; se leen una vez vía hydrateParamBounds().

import { abletonVolToDb, dbToAbletonVol } from "../engine/psychoacoustics.js";

export const REVERB_ADAPTERS = [
  {
    id: "ableton_reverb",
    label: "Ableton Reverb",
    matchDevice: (name) => name === "reverb" || name.includes("ableton reverb"),
    decayNames: ["decay time", "decay"],
    predelayNames: ["predelay", "pre-delay"],
  },
  {
    id: "ableton_hybrid_reverb",
    label: "Ableton Hybrid Reverb",
    matchDevice: (name) => name.includes("hybrid reverb"),
    decayNames: ["decay", "algo decay", "ir decay"],
    predelayNames: ["predelay", "pre-delay"],
  },
  {
    id: "fabfilter_pro_r",
    label: "FabFilter Pro-R",
    matchDevice: (name) =>
      name.includes("pro-r") ||
      name.includes("pro r") ||
      (name.includes("fabfilter") && /\br\b|\br2\b/.test(name) && !name.includes("pro-q") && !name.includes("pro-c") && !name.includes("pro-l")),
    decayNames: ["space", "decay rate", "decay"],
    predelayNames: ["pre-delay", "predelay", "pre-delay time", "pre delay"],
  },
  {
    id: "valhalla_reverb",
    label: "Valhalla Reverb",
    matchDevice: (name) => name.includes("valhalla"),
    decayNames: ["decay", "decaynow"],
    predelayNames: ["predelay", "pre-delay"],
  },
  {
    id: "generic_reverb",
    label: "Reverb Genérica",
    matchDevice: (name) => name.includes("verb") || name.includes("room") || name.includes("hall") || name.includes("plate"),
    decayNames: ["decay time", "decay", "space", "time", "size", "length"],
    predelayNames: ["predelay", "pre-delay", "pre delay"],
  },
];

// =========================================================================
// EQ ADAPTERS & CONVERSIÓN LOGARÍTMICA EXACTA
// =========================================================================
export const EQ_FREQ_MIN = 10;
export const EQ_FREQ_MAX = 22000;
const EQ_FREQ_RATIO = EQ_FREQ_MAX / EQ_FREQ_MIN; // 2200

export function eqNormToHz(norm) {
  const n = Math.max(0, Math.min(1, Number(norm) || 0));
  return EQ_FREQ_MIN * Math.pow(EQ_FREQ_RATIO, n);
}

export function hzToEqNorm(hz) {
  const f = Math.max(EQ_FREQ_MIN, Math.min(EQ_FREQ_MAX, Number(hz) || 1000));
  return Math.log(f / EQ_FREQ_MIN) / Math.log(EQ_FREQ_RATIO);
}

// FabFilter Pro-Q 3/4 opera entre 10 Hz y 30.000 Hz
function proQNormToHz(norm) {
  const n = Math.max(0, Math.min(1, Number(norm) || 0));
  return 10 * Math.pow(3000, n);
}
function hzToProQNorm(hz) {
  const f = Math.max(10, Math.min(30000, Number(hz) || 1000));
  return Math.log(f / 10) / Math.log(3000);
}

// Índices estándar de EQ Eight Filter Type A (0..7)
// Índices estándar de EQ Eight Filter Type A (0..7)
export const EQ_FILTER_TYPES = {
  HP_48: 0,
  HP_12: 1,
  LOW_SHELF: 2,
  BELL: 3,
  NOTCH: 4,
  HIGH_SHELF: 5,
  LP_12: 6,
  LP_48: 7,
};

// Mapeo exacto entre Band Shape de FabFilter Pro-Q 3/4 (0..8) y EQ_FILTER_TYPES
const PRO_Q_SHAPE_TO_EQ = [
  EQ_FILTER_TYPES.BELL,       // 0: Bell
  EQ_FILTER_TYPES.LOW_SHELF,  // 1: Low Shelf
  EQ_FILTER_TYPES.HP_12,      // 2: Low Cut
  EQ_FILTER_TYPES.HIGH_SHELF, // 3: High Shelf
  EQ_FILTER_TYPES.LP_12,      // 4: High Cut
  EQ_FILTER_TYPES.NOTCH,      // 5: Notch
  EQ_FILTER_TYPES.BELL,       // 6: Band Pass
  EQ_FILTER_TYPES.BELL,       // 7: Tilt Shelf
  EQ_FILTER_TYPES.BELL,       // 8: Flat Tilt
];

const EQ_TO_PRO_Q_SHAPE = {
  [EQ_FILTER_TYPES.HP_48]: 2,
  [EQ_FILTER_TYPES.HP_12]: 2,
  [EQ_FILTER_TYPES.LOW_SHELF]: 1,
  [EQ_FILTER_TYPES.BELL]: 0,
  [EQ_FILTER_TYPES.NOTCH]: 5,
  [EQ_FILTER_TYPES.HIGH_SHELF]: 3,
  [EQ_FILTER_TYPES.LP_12]: 4,
  [EQ_FILTER_TYPES.LP_48]: 4,
};

export const EQ_ADAPTERS = [
  {
    id: "ableton_eq_eight",
    label: "EQ Eight",
    bandCount: 8,
    maxFreq: 22000,
    matchDevice: (name) => name === "eq eight" || name.includes("eq eight"),
    freqToNorm: hzToEqNorm,
    normToFreq: eqNormToHz,
    typeParamToEqType: (_param, raw) => Math.round(Number(raw) ?? EQ_FILTER_TYPES.BELL),
    eqTypeToTypeParam: (_param, eqType) => Math.round(Math.max(0, Math.min(7, Number(eqType) || 0))),
    gainParamToDb: (_param, raw) => Number(raw) || 0,
    dbToGainParam: (param, db) => {
      const min = param?._bounds?.min ?? -15;
      const max = param?._bounds?.max ?? 15;
      return Math.max(min, Math.min(max, db));
    },
    getBandParamNames: (n) => ({
      on: [`${n} filter on a`],
      enabled: [],
      type: [`${n} filter type a`],
      freq: [`${n} frequency a`],
      gain: [`${n} gain a`],
      q: [`${n} resonance a`],
    }),
  },
  {
    id: "fabfilter_pro_q",
    label: "FabFilter Pro-Q",
    bandCount: 8,
    maxFreq: 30000,
    matchDevice: (name) => name.includes("pro-q") || name.includes("pro q"),
    freqToNorm: hzToProQNorm,
    normToFreq: proQNormToHz,
    typeParamToEqType: (param, raw) => {
      const min = param?._bounds?.min ?? 0;
      const max = param?._bounds?.max ?? 1;
      const idx = (min >= 0 && max <= 1.01)
        ? Math.round(paramToNorm(param, raw) * 8)
        : Math.round(Number(raw) || 0);
      return PRO_Q_SHAPE_TO_EQ[Math.max(0, Math.min(8, idx))] ?? EQ_FILTER_TYPES.BELL;
    },
    eqTypeToTypeParam: (param, eqType) => {
      const idx = EQ_TO_PRO_Q_SHAPE[eqType] ?? 0;
      const min = param?._bounds?.min ?? 0;
      const max = param?._bounds?.max ?? 1;
      if (min >= 0 && max <= 1.01) return normToParam(param, idx / 8);
      return Math.max(min, Math.min(max, idx));
    },
    gainParamToDb: (param, raw) => {
      const min = param?._bounds?.min ?? 0;
      const max = param?._bounds?.max ?? 1;
      // Si VST3 expone 0..1, 0.5 = 0 dB (-30..+30 dB); si expone dB directos, devolver tal cual
      if (min >= 0 && max <= 1.01) return (paramToNorm(param, raw) - 0.5) * 60;
      return Number(raw) || 0;
    },
    dbToGainParam: (param, db) => {
      const min = param?._bounds?.min ?? 0;
      const max = param?._bounds?.max ?? 1;
      if (min >= 0 && max <= 1.01) {
        return normToParam(param, Math.max(0, Math.min(1, db / 60 + 0.5)));
      }
      return Math.max(min, Math.min(max, db));
    },
    getBandParamNames: (n) => ({
      on: [`band ${n} used`, `band ${n} enabled`],
      enabled: [`band ${n} enabled`],
      type: [`band ${n} shape`],
      freq: [`band ${n} frequency`],
      gain: [`band ${n} gain`],
      q: [`band ${n} q`],
    }),
  },
  {
    id: "ableton_eq_three",
    label: "EQ Three",
    bandCount: 3,
    maxFreq: 22000,
    matchDevice: (name) => name === "eq three" || name.includes("eq three"),
    freqToNorm: hzToEqNorm,
    normToFreq: eqNormToHz,
    getBandDefaults: (idx) => {
      if (idx === 0) return { type: EQ_FILTER_TYPES.LOW_SHELF, freqHz: 150 };
      if (idx === 1) return { type: EQ_FILTER_TYPES.BELL, freqHz: 1000 };
      return { type: EQ_FILTER_TYPES.HIGH_SHELF, freqHz: 5000 };
    },
    typeParamToEqType: (_param, raw) => Math.round(Number(raw) ?? EQ_FILTER_TYPES.BELL),
    eqTypeToTypeParam: (_param, eqType) => eqType,
    gainParamToDb: (_param, raw) => {
      const db = abletonVolToDb(Number(raw) || 0);
      return Number.isFinite(db) ? Math.max(-18, Math.min(6, db)) : -18;
    },
    dbToGainParam: (_param, db) => dbToAbletonVol(Math.max(-18, Math.min(6, db))),
    getBandParamNames: (n) => {
      if (n === 1) return { on: ["lowon", "low on"], enabled: [], type: [], freq: ["freqlo", "freq lo"], gain: ["gainlo", "gain lo", "low gain"], q: [] };
      if (n === 2) return { on: ["midon", "mid on"], enabled: [], type: [], freq: [], gain: ["gainmid", "gain mid", "mid gain"], q: [] };
      return { on: ["highon", "high on"], enabled: [], type: [], freq: ["freqhi", "freq hi"], gain: ["gainhi", "gain hi", "high gain"], q: [] };
    },
  },
];

// =========================================================================
// DYNAMICS / COMPRESSOR ADAPTERS (Detección rápida + Sidechain badge)
// =========================================================================
// =========================================================================
// DYNAMICS / COMPRESSOR ADAPTERS (Detección rápida + Sidechain + Ducking)
// =========================================================================
export const DYNAMICS_ADAPTERS = [
  {
    id: "ableton_compressor",
    label: "Compressor",
    controllable: true,
    matchDevice: (name) =>
      name === "compressor" ||
      (name.includes("compressor") && !name.includes("glue") && !name.includes("multiband")),
    sidechainNames: ["s/c on", "sidechain"],
    scGainNames: ["s/c gain", "sidechain gain"],
    scMixNames: ["s/c mix", "sidechain mix"],
    thresholdNames: ["threshold"],
    ratioNames: ["ratio"],
    gainNames: ["output gain", "gain"],
    dryWetNames: ["dry/wet"],
  },
  {
    id: "ableton_glue_comp",
    label: "Glue Compressor",
    controllable: true,
    matchDevice: (name) => name.includes("glue compressor"),
    sidechainNames: ["s/c on", "sidechain"],
    scGainNames: ["s/c gain", "sidechain gain"],
    scMixNames: ["s/c mix", "sidechain mix"],
    thresholdNames: ["threshold"],
    ratioNames: ["ratio"],
    gainNames: ["makeup", "output gain"],
    dryWetNames: ["dry/wet"],
  },
  {
    id: "ableton_multiband",
    label: "Multiband Dynamics (manual)",
    controllable: false,
    matchDevice: (name) => name.includes("multiband"),
    sidechainNames: [],
    scGainNames: [],
    scMixNames: [],
    thresholdNames: [],
    ratioNames: [],
    gainNames: [],
    dryWetNames: [],
  },
  {
    id: "ableton_limiter",
    label: "Limiter (manual)",
    controllable: false,
    matchDevice: (name) => name === "limiter" || name.includes("ableton limiter"),
    sidechainNames: [],
    scGainNames: [],
    scMixNames: [],
    thresholdNames: [],
    ratioNames: [],
    gainNames: [],
    dryWetNames: [],
  },
];
// Convierte Threshold real de Live en "Fijar plano Z / Compresión" (0 = abierto/sin comprimir .. 1 = máxima compresión)
export function dynamicsThresholdToComp01(param, rawVal) {
  if (!param) return 0;
  const norm = paramToNorm(param, Number(rawVal) || 0);
  return Math.max(0, Math.min(1, 1 - norm));
}

export function comp01ToDynamicsThreshold(param, comp01) {
  if (!param) return 0;
  const c = Math.max(0, Math.min(1, Number(comp01) || 0));
  return normToParam(param, 1 - c);
}

export function formatDynamicsThreshold(adapterId, param, rawVal) {
  if (!param || !Number.isFinite(Number(rawVal))) return "--";
  const min = param._bounds?.min ?? 0;
  const max = param._bounds?.max ?? 1;
  if (max - min > 5) {
    // Glue Compressor expone dB directos (-40..0 dB)
    return `${Number(rawVal).toFixed(1)} dB`;
  }
  const compPct = Math.round(dynamicsThresholdToComp01(param, rawVal) * 100);
  return `${compPct}%`;
}

export function createDefaultEqBands(count = 8) {
  const defaultFreqs = [30, 100, 250, 800, 2000, 5000, 10000, 16000];
  return Array.from({ length: count }, (_, idx) => ({
    bandNum: idx + 1,
    on: false,
    type: idx === 0 ? EQ_FILTER_TYPES.HP_12 : idx === 7 ? EQ_FILTER_TYPES.LP_12 : EQ_FILTER_TYPES.BELL,
    freqHz: defaultFreqs[idx] || 1000,
    gainDb: 0,
    q: 0.38,
    _localWriteUntil: 0,
  }));
}

function findParamByNames(params, candidates = []) {
  const list = Array.isArray(candidates) ? candidates : [candidates];
  for (const cand of list) {
    if (!cand) continue;
    const hit = params.find((p) => (p.raw?.name || "").toLowerCase().trim() === cand);
    if (hit) return hit;
  }
  for (const cand of list) {
    if (!cand) continue;
    const hit = params.find((p) => (p.raw?.name || "").toLowerCase().includes(cand));
    if (hit) return hit;
  }
  return null;
}

export async function hydrateParamBounds(param) {
  if (!param) return null;
  if (param._bounds) return param;

  let min = param.raw?.min;
  let max = param.raw?.max;
  const fetches = [];
  if (typeof min !== "number") {
    fetches.push(param.get("min").then((v) => { min = v; }).catch(() => { min = 0; }));
  }
  if (typeof max !== "number") {
    fetches.push(param.get("max").then((v) => { max = v; }).catch(() => { max = 1; }));
  }
  if (fetches.length > 0) await Promise.all(fetches);

  param._bounds = {
    min: typeof min === "number" ? min : 0,
    max: typeof max === "number" ? max : 1,
  };
  return param;
}

export function paramToNorm(param, val) {
  if (!param) return 0;
  const min = param._bounds?.min ?? param.raw?.min ?? 0;
  const max = param._bounds?.max ?? param.raw?.max ?? 1;
  if (max === min) return 0;
  return Math.max(0, Math.min(1, (val - min) / (max - min)));
}

export function normToParam(param, norm01) {
  if (!param) return 0;
  const min = param._bounds?.min ?? param.raw?.min ?? 0;
  const max = param._bounds?.max ?? param.raw?.max ?? 1;
  return min + Math.max(0, Math.min(1, norm01)) * (max - min);
}

export async function bindReturnReverb(returnTrack) {
  if (!returnTrack) return null;
  let devices = [];
  try {
    devices = await returnTrack.get("devices");
  } catch {
    return null;
  }

  for (const dev of devices) {
    const rawName = (dev.raw?.name || "").trim();
    const lowerName = rawName.toLowerCase();
    const adapter = REVERB_ADAPTERS.find((a) => a.matchDevice(lowerName));
    if (!adapter) continue;

    let params = [];
    try {
      params = await dev.get("parameters");
    } catch {
      continue;
    }

    const [decayParam, predelayParam] = await Promise.all([
      hydrateParamBounds(findParamByNames(params, adapter.decayNames)),
      hydrateParamBounds(findParamByNames(params, adapter.predelayNames)),
    ]);

    const adapterLabel =
      adapter.id === "fabfilter_pro_r" && lowerName.includes("2")
        ? "FabFilter Pro-R 2"
        : adapter.label;

    return {
      device: dev,
      deviceName: rawName,
      adapterName: adapterLabel,
      decayParam,
      predelayParam,
    };
  }
  return null;
}

export const bindReturnAReverb = bindReturnReverb;

// Detección rápida en scanAll() sin bajar todos los parámetros de EQ todavía
export async function findTrackEqDevice(track, cachedDevices = null) {
  if (!track) return null;
  let devices = cachedDevices;
  if (!devices) {
    try {
      devices = await track.get("devices");
    } catch {
      return null;
    }
  }

  for (const dev of devices) {
    const rawName = (dev.raw?.name || "").trim();
    const lowerName = rawName.toLowerCase();
    const adapter = EQ_ADAPTERS.find((a) => a.matchDevice(lowerName));
    if (adapter) {
      return { device: dev, deviceName: rawName, adapter };
    }
  }
  return null;
}

// Detección rápida de Compresor nativo / Sidechain para badges, Ducking y control de Plano Z
export async function findTrackDynamicsDevice(track, cachedDevices = null) {
  if (!track) return null;
  let devices = cachedDevices;
  if (!devices) {
    try {
      devices = await track.get("devices");
    } catch {
      return null;
    }
  }

  for (const dev of devices) {
    const rawName = (dev.raw?.name || "").trim();
    const lowerName = rawName.toLowerCase();
    const adapter = DYNAMICS_ADAPTERS.find((a) => a.matchDevice(lowerName));
    if (!adapter) continue;

    const controllable = Boolean(adapter.controllable);
    let hasSidechain = false;
    if (controllable && adapter.sidechainNames?.length) {
      try {
        const params = await dev.get("parameters");
        const scParam = findParamByNames(params, adapter.sidechainNames);
        if (scParam) {
          const val = await scParam.get("value");
          hasSidechain = Boolean(val >= 0.5);
        }
      } catch {}
    }

    return {
      device: dev,
      deviceName: rawName,
      adapter,
      adapterName: adapter.label,
      controllable,
      hasSidechain,
      canDuck: controllable && Boolean(adapter.thresholdNames?.length),
    };
  }
  return null;
}

// Binding on-demand de Compressor / Glue Compressor nativo de Ableton
export async function bindDynamicsDevice(device, adapter) {
  if (!device || !adapter || !adapter.controllable) return null;
  let params = [];
  try {
    params = await device.get("parameters");
  } catch {
    return null;
  }

  const [thresholdParam, ratioParam, gainParam, sidechainParam, scGainParam, scMixParam, dryWetParam] = await Promise.all([
    hydrateParamBounds(findParamByNames(params, adapter.thresholdNames)),
    hydrateParamBounds(findParamByNames(params, adapter.ratioNames)),
    hydrateParamBounds(findParamByNames(params, adapter.gainNames)),
    hydrateParamBounds(findParamByNames(params, adapter.sidechainNames)),
    hydrateParamBounds(findParamByNames(params, adapter.scGainNames)),
    hydrateParamBounds(findParamByNames(params, adapter.scMixNames)),
    hydrateParamBounds(findParamByNames(params, adapter.dryWetNames)),
  ]);

  return {
    device,
    adapter,
    thresholdParam,
    ratioParam,
    gainParam,
    sidechainParam,
    scGainParam,
    scMixParam,
    dryWetParam,
  };
} 

// Binding completo on-demand (paralelo para máxima velocidad)
// Binding completo on-demand (paralelo para máxima velocidad)
export async function bindEqDevice(device, adapter) {
  if (!device || !adapter) return null;
  let params = [];
  try {
    params = await device.get("parameters");
  } catch {
    return null;
  }

  const bandNumbers = Array.from({ length: adapter.bandCount }, (_, i) => i + 1);
  const bands = await Promise.all(
    bandNumbers.map(async (n) => {
      const names = adapter.getBandParamNames(n);
      const onParam = findParamByNames(params, names.on);
      const rawEnabledParam = names.enabled?.length ? findParamByNames(params, names.enabled) : null;
      const enabledParam = rawEnabledParam && rawEnabledParam !== onParam ? rawEnabledParam : null;
      const [typeParam, freqParam, gainParam, qParam] = await Promise.all([
        hydrateParamBounds(findParamByNames(params, names.type)),
        hydrateParamBounds(findParamByNames(params, names.freq)),
        hydrateParamBounds(findParamByNames(params, names.gain)),
        hydrateParamBounds(findParamByNames(params, names.q)),
      ]);

      return {
        bandNum: n,
        onParam,
        enabledParam,
        typeParam,
        freqParam,
        gainParam,
        qParam,
      };
    })
  );

  const [outputGainParam, scaleParam] = await Promise.all([
    hydrateParamBounds(findParamByNames(params, ["output gain"])),
    hydrateParamBounds(findParamByNames(params, ["scale"])),
  ]);

  const controllableCount = bands.filter((b) => b.freqParam || b.gainParam).length;

  return {
    device,
    adapter,
    outputGainParam,
    scaleParam,
    bands,
    controllableCount,
  };
  
}

// =========================================================================
// ABLETON UTILITY NATIVO (Stereo Width por pista & MONO Check en Master)
// =========================================================================
export async function findTrackUtilityDevice(track, cachedDevices = null) {
  if (!track) return null;
  let devices = cachedDevices;
  if (!devices) {
    try {
      devices = await track.get("devices");
    } catch {
      return null;
    }
  }

  for (const dev of devices) {
    const rawName = (dev.raw?.name || "").trim();
    const lowerName = rawName.toLowerCase();
    if (lowerName === "utility" || /\butility\b/.test(lowerName)) {
      return { device: dev, deviceName: rawName };
    }
  }
  return null;
}

export async function bindUtilityDevice(device) {
  if (!device) return null;
  let params = [];
  try {
    params = await device.get("parameters");
  } catch {
    return null;
  }

  // Match estricto para "Mono" (nunca confundir con "Bass Mono")
  const monoParam =
    params.find((p) => (p.raw?.name || "").toLowerCase().trim() === "mono") || null;

  const widthParam =
    params.find((p) => {
      const n = (p.raw?.name || "").toLowerCase().trim();
      return n === "stereo width" || n === "width";
    }) ||
    params.find((p) => (p.raw?.name || "").toLowerCase().includes("width")) ||
    null;

  const gainParam =
    params.find((p) => (p.raw?.name || "").toLowerCase().trim() === "gain") || null;

  const [hMono, hWidth, hGain] = await Promise.all([
    hydrateParamBounds(monoParam),
    hydrateParamBounds(widthParam),
    hydrateParamBounds(gainParam),
  ]);

  return {
    device,
    monoParam: hMono,
    widthParam: hWidth,
    gainParam: hGain,
  };
}