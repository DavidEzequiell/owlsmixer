// Motor Psicoacústico — v0.0.8
// Grounded en David Gibson ("The Art of Mixing" 4th Ed.), ITU-R BS.1770-4 (K-Weighting exacto),
// Glasberg & Moore (ERB), Terhardt / ITU-R BS.1387 (enmascaramiento asimétrico en Bark),
// BMLD (desenmascaramiento binaural) y DRR (relación Directo/Reverberante).

export const HALF_W = 5; // X: -5 (L) .. +5 (R)
export const HALF_H = 3; // Y: -3 (20Hz) .. +3 (20kHz)
export const HALF_D = 4; // Z: +4 (+6dB / LVL 1) .. -4 (-36dB / LVL 6)

export const DB_MIN = -36; // Pared trasera (VOL LVL 6)
export const DB_MAX = 6;   // Pared frontal (VOL LVL 1)
export const DB_SPAN = DB_MAX - DB_MIN; // 42 dB = 7 dB por cada uno de los 6 niveles

export const FREQ_MIN = 20;
export const FREQ_MAX = 20000;
export const BOX_VOLUME = (HALF_W * 2) * (HALF_H * 2) * (HALF_D * 2); // 480 u³

export const LUFS_TARGETS = {
  streaming: { label: "Streaming (-14 LUFS)", targetLufs: -14, spaceBudget: 0.62 },
  indie:     { label: "Indie / Alt Rock (-10 LUFS)", targetLufs: -10, spaceBudget: 0.78 },
  heavy:     { label: "Wall / Club (-8 LUFS)", targetLufs: -8, spaceBudget: 0.90 },
  acoustic:  { label: "Acoustic / Jazz (-16 LUFS)", targetLufs: -16, spaceBudget: 0.48 },
};

export const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

// =========================================================================
// 1. CURVA EXACTA DE FADER DE ABLETON LIVE (Invertible 1:1)
//    0.85 = 0.0 dB | 1.0 = +6.0 dB | <0.85 = curva exponencial (47*log10)
// =========================================================================
export function abletonVolToDb(v) {
  if (v <= 0.0005) return -Infinity;
  if (v >= 0.85) return ((v - 0.85) / 0.15) * 6.0;
  return 47.0 * Math.log10(v / 0.85);
}

export function dbToAbletonVol(db) {
  if (!Number.isFinite(db) || db <= -70) return 0;
  if (db >= 0) return clamp(0.85 + (db / 6.0) * 0.15, 0.85, 1.0);
  return clamp(0.85 * Math.pow(10, db / 47.0), 0.0, 0.85);
}
// =========================================================================
// 1B. CURVA DEL VÚMETRO VISUAL DE ABLETON LIVE (output_meter_left/right)
//     A diferencia del fader (0.85 = 0 dB), el vúmetro de Live ubica
//     0 dBFS en ~0.92, -6 dBFS en ~0.85 y +6 dBFS en 1.00.
// =========================================================================
const ABLETON_METER_TABLE = [
  [0.00, -70],
  [0.10, -64],
  [0.20, -56],
  [0.35, -45],
  [0.50, -34],
  [0.64, -23],
  [0.72, -16],
  [0.78, -12],
  [0.85,  -6],
  [0.92,   0],
  [1.00,   6],
];

export function abletonMeterToDb(m) {
  const v = clamp(Number(m) || 0, 0, 1);
  if (v <= 0.0005) return -Infinity;
  for (let i = 1; i < ABLETON_METER_TABLE.length; i++) {
    const [m0, db0] = ABLETON_METER_TABLE[i - 1];
    const [m1, db1] = ABLETON_METER_TABLE[i];
    if (v <= m1) {
      const t = (v - m0) / (m1 - m0);
      return db0 + t * (db1 - db0);
    }
  }
  return 6;
}

export function dbToAbletonMeter(db) {
  if (!Number.isFinite(db) || db <= -70) return 0;
  if (db >= 6) return 1;
  for (let i = 1; i < ABLETON_METER_TABLE.length; i++) {
    const [m0, db0] = ABLETON_METER_TABLE[i - 1];
    const [m1, db1] = ABLETON_METER_TABLE[i];
    if (db <= db1) {
      const t = (db - db0) / (db1 - db0);
      return clamp(m0 + t * (m1 - m0), 0, 1);
    }
  }
  return 1;
}

// =========================================================================
// 2. ESCALA Z LOGARÍTMICA (6 Apparent Volume Levels de Gibson, Chart 12)
// =========================================================================
export function dbToZ(db) {
  const clampedDb = Number.isFinite(db) ? clamp(db, DB_MIN, DB_MAX) : DB_MIN;
  const norm = (clampedDb - DB_MIN) / DB_SPAN; // 0 (-36dB) .. 1 (+6dB)
  return -HALF_D + norm * (HALF_D * 2);
}

export function zToDb(z) {
  const norm = clamp((z + HALF_D) / (HALF_D * 2), 0, 1);
  return DB_MIN + norm * DB_SPAN;
}

export function volToZLog(vol) {
  return dbToZ(abletonVolToDb(vol));
}

export function zToVolLog(z) {
  const db = zToDb(z);
  if (db <= DB_MIN + 0.15) return 0; // En el borde trasero permite llevar a silencio
  return dbToAbletonVol(db);
}

export function getApparentVolumeLevel(db) {
  if (!Number.isFinite(db) || db < -29) return { lvl: 6, label: "LVL 6 · Subliminal" };
  if (db < -22) return { lvl: 5, label: "LVL 5 · Fondo / FX" };
  if (db < -15) return { lvl: 4, label: "LVL 4 · Camas / Pads" };
  if (db < -8)  return { lvl: 3, label: "LVL 3 · Base Rítmica" };
  if (db < -1)  return { lvl: 2, label: "LVL 2 · Lead / Frente" };
  return { lvl: 1, label: "LVL 1 · Extremo" };
}
// =========================================================================
// 2B. TRUE DEPTH (Eje Z compuesto: Volumen + Reverb/DRR, 100% bidireccional)
// =========================================================================
export function computeTrueDepthZ(vol, sendA = 0, reverbDecay = 0.45) {
  const volZ = volToZLog(vol);
  const decayFactor = 0.65 + clamp(reverbDecay, 0, 1) * 0.70;
  const revPush = clamp(sendA, 0, 1) * 2.4 * decayFactor;
  return clamp(volZ - revPush, -HALF_D, HALF_D);
}

// Inversa exacta para arrastrar en Z en modo True Depth sin saltos ni desfasajes
export function solveTrueDepthDrag(startVol, startSendA, dz, reverbDecay = 0.45) {
  const decayFactor = 0.65 + clamp(reverbDecay, 0, 1) * 0.70;
  const kRev = 2.4 * decayFactor;
  const startVolZ = volToZLog(startVol);
  const startZ = clamp(startVolZ - clamp(startSendA, 0, 1) * kRev, -HALF_D, HALF_D);
  const targetZ = clamp(startZ + dz, -HALF_D, HALF_D);
  const effectiveDz = targetZ - startZ;

  // 28% del desplazamiento en Z lo absorbe la reverb (DRR) y el resto el nivel directo
  const desiredSendA = clamp(startSendA - (effectiveDz * 0.28) / kRev, 0, 1);
  const neededVolZ = clamp(targetZ + desiredSendA * kRev, -HALF_D, HALF_D);
  const nextVol = zToVolLog(neededVolZ);

  const actualVolZ = volToZLog(nextVol);
  const finalSendA = Math.abs(actualVolZ - neededVolZ) > 0.01
    ? clamp((actualVolZ - targetZ) / kRev, 0, 1)
    : desiredSendA;

  return {
    vol: nextVol,
    sendA: finalSendA,
    z: computeTrueDepthZ(nextVol, finalSendA, reverbDecay),
  };
}

// =========================================================================
// 3. ESCALA Y LOGARÍTMICA REAL EN HERTZ (20 Hz .. 20 kHz = 3 décadas)
// =========================================================================
export function freqToY(hz) {
  const f = clamp(hz, FREQ_MIN, FREQ_MAX);
  const norm = Math.log10(f / FREQ_MIN) / 3.0; // log10(20000/20) = 3
  return -HALF_H + norm * (HALF_H * 2);
}

export function yToFreq(y) {
  const norm = clamp((y + HALF_H) / (HALF_H * 2), 0, 1);
  return FREQ_MIN * Math.pow(10, norm * 3.0);
}

export function formatFreq(hz) {
  if (hz >= 1000) return `${(hz / 1000).toFixed(hz >= 10000 ? 1 : 2)} kHz`;
  return `${Math.round(hz)} Hz`;
}

// =========================================================================
// 4. K-WEIGHTING EXACTO (ITU-R BS.1770-4) + ERB (Glasberg & Moore)
// =========================================================================
const KW_HS_F0 = 1681.974450955533;
const KW_HS_Q  = 0.7071752369554196;
const KW_HS_A  = Math.pow(10, 3.999843853973347 / 40); // sqrt(gain lineal +4 dB)
const KW_HP_F0 = 38.13547087602444;
const KW_HP_Q  = 0.5003270373238773;

// Magnitud analítica exacta de los 2 filtros en cascada de ITU-R BS.1770-4:
// Stage 1: High-Shelf (+4 dB @ 1681.97 Hz, efecto acústico de cabeza/oído externo)
// Stage 2: High-Pass RLB (38.14 Hz, atenuación sub-grave)
export function kWeightDb(hz) {
  const f = clamp(Number(hz) || 1000, 10, 22000);

  // Stage 1: High-Shelf analógico de 2do orden (DC = 0 dB, inf = +4 dB)
  const r1 = f / KW_HS_F0;
  const r1Sq = r1 * r1;
  const mid1 = (KW_HS_A / (KW_HS_Q * KW_HS_Q)) * r1Sq;
  const num1 = (1 - KW_HS_A * r1Sq) ** 2 + mid1;
  const den1 = (KW_HS_A - r1Sq) ** 2 + mid1;
  const mag1Sq = (KW_HS_A * KW_HS_A) * (num1 / den1);

  // Stage 2: High-Pass RLB de 2do orden
  const r2 = f / KW_HP_F0;
  const r2Sq = r2 * r2;
  const mag2Sq = (r2Sq * r2Sq) / ((1 - r2Sq) ** 2 + (r2 / KW_HP_Q) ** 2);

  return 10 * Math.log10(Math.max(1e-12, mag1Sq * mag2Sq));
}

// Ancho de banda rectangular equivalente (ERB en Hz, Glasberg & Moore 1990)
export function hzToErb(hz) {
  const f = clamp(Number(hz) || 1000, 20, 20000);
  return 24.7 * (0.00437 * f + 1.0);
}

// Conversión a Escala Bark de Zwicker (24 bandas críticas del oído humano)
export function hzToBark(hz) {
  const f = clamp(Number(hz) || 1000, 20, 20000);
  return 13 * Math.atan(0.00076 * f) + 3.5 * Math.atan(Math.pow(f / 7500, 2));
}

// Estimación de relación Directo/Reverberante (DRR en dB) según Send A y Decay
export function directToReverbRatioDb(sendA = 0, reverbDecay = 0.45) {
  const wetGain = clamp(sendA, 0, 1) * (0.45 + clamp(reverbDecay, 0, 1) * 0.95);
  if (wetGain <= 0.005) return 30;
  return clamp(-20 * Math.log10(wetGain), -6, 30);
}

// Huella física de enmascaramiento por frecuencia (graves largos = esferas grandes; agudos = chicas)
export function freqMaskingFootprint(hz) {
  const f = clamp(hz, 30, 16000);
  const normF = Math.log10(f / 30) / Math.log10(16000 / 30); // 0..1
  return 1.58 - Math.pow(normF, 0.72) * 1.18; // ~1.58 (30Hz) .. ~0.40 (16kHz)
}

// Deformación 3D real basada en la huella medida de audio (ancho Mid/Side + dispersión en octavas)
export const PSYCHO_BANDS_7 = [
  { key: "sub",        label: "Sub",           shortLabel: "SUB", minHz: 20,   maxHz: 60,    centerHz: 35,    bark: 0.35,  weight: 1.05 },
  { key: "bass",       label: "Graves",        shortLabel: "BAS", minHz: 60,   maxHz: 250,   centerHz: 122,   bark: 1.22,  weight: 1.15 },
  { key: "lowMid",     label: "Medios-Graves", shortLabel: "LMD", minHz: 250,  maxHz: 500,   centerHz: 354,   bark: 3.41,  weight: 1.12 },
  { key: "mid",        label: "Medios",        shortLabel: "MID", minHz: 500,  maxHz: 2000,  centerHz: 1000,  bark: 8.51,  weight: 1.08 },
  { key: "presence",   label: "Presencia",     shortLabel: "PRS", minHz: 2000, maxHz: 4000,  centerHz: 2828,  bark: 15.27, weight: 1.10 },
  { key: "brilliance", label: "Brillo",        shortLabel: "BRI", minHz: 4000, maxHz: 8000,  centerHz: 5657,  bark: 19.35, weight: 0.90 },
  { key: "air",        label: "Aire",          shortLabel: "AIR", minHz: 8000, maxHz: 20000, centerHz: 12649, bark: 23.22, weight: 0.72 },
];

// Deformación 3D perceptual basada en huella medida (apertura horizontal M/S + altura por octavas ocupadas)
export function computeMeasuredDeformation(item) {
  const mp = item?.measuredProfile;
  if (!mp || !Number.isFinite(mp.centroidHz)) {
    return { hasMeasured: false, scaleX: 1, scaleY: 1, scaleZ: 1, activeOctaves: 1 };
  }

  // Apertura horizontal real según ancho Mid/Side (0 = mono compacto, >0.8 = estéreo abierto)
  const rawW = clamp(mp.stereoWidth ?? 0, 0, 1.4);
  const scaleX = rawW < 0.12
    ? clamp(0.92 + (rawW / 0.12) * 0.08, 0.92, 1.0)
    : clamp(1.0 + (rawW - 0.12) * 1.12, 1.0, 2.35);

  // Altura vertical real según dispersión en octavas + cantidad de bandas activas (-14 dB del pico)
  let occupiedOctaves = clamp(mp.spreadOctaves ?? 1.25, 0.25, 3.8);
  if (Array.isArray(mp.bands) && mp.bands.length >= 7) {
    let maxBandDb = -Infinity;
    for (let i = 0; i < 7; i++) {
      const db = mp.bands[i]?.db;
      if (Number.isFinite(db) && db > maxBandDb) maxBandDb = db;
    }
    if (Number.isFinite(maxBandDb) && maxBandDb > -70) {
      let activeOct = 0;
      for (let i = 0; i < 7; i++) {
        const db = mp.bands[i]?.db;
        if (Number.isFinite(db) && db >= maxBandDb - 14) {
          const bSpec = PSYCHO_BANDS_7[i];
          const weight = clamp(1 - (maxBandDb - db) / 14, 0.2, 1);
          activeOct += Math.log2(bSpec.maxHz / bSpec.minHz) * weight * 0.55;
        }
      }
      occupiedOctaves = clamp(occupiedOctaves * 0.65 + activeOct * 0.35, 0.35, 3.8);
    }
  }

  const scaleY = clamp(0.64 + (occupiedOctaves - 0.6) * 0.52, 0.66, 1.85);
  const scaleZ = clamp(1.0 - Math.max(0, rawW - 0.15) * 0.14, 0.80, 1.0);
  return { hasMeasured: true, scaleX, scaleY, scaleZ, activeOctaves: occupiedOctaves };
}

export function computePsychoRadius(item, { freqSizing = true, roleSizeFactor = 1.0, autoSize = true, lowCutScale = 1.0 } = {}) {
  const hz = yToFreq(item.y);
  const db = abletonVolToDb(item.vol);
  const clampedDb = Number.isFinite(db) ? clamp(db, DB_MIN, DB_MAX) : DB_MIN;

  const apparentDb = clamp(clampedDb + kWeightDb(hz) * 0.25, DB_MIN, DB_MAX + 3);
  const volFactor = 0.32 + ((apparentDb - DB_MIN) / (DB_SPAN + 3)) * 0.64;

  const physFootprint = freqSizing ? (freqMaskingFootprint(hz) * 0.75 + roleSizeFactor * 0.25) : 0.80;
  const manualScale = item.sizeScale ?? 1.0;

  // Reducción real de huella física cuando se esculpe con EQ carving o ducking
  let carveCutDb = 0;
  if (Array.isArray(item.eqCuts)) {
    for (const c of item.eqCuts) {
      if (c.gainDb < -0.5) carveCutDb += Math.min(6.5, -c.gainDb);
    }
  }
  carveCutDb += (item.dynamics?.duckSteps || 0) * (item.dynamics?.hasSidechain ? 2.0 : 1.0);
  const carveScale = clamp(1 - carveCutDb * 0.015, 0.80, 1.0);

  // Si la pista tiene Crest Factor real medido, reemplaza la heurística de envolvente LOM
  const mp = item.measuredProfile;
  const measuredCrestScale =
    mp && Number.isFinite(mp.crestDb)
      ? clamp(1.0 + (11.0 - mp.crestDb) * 0.032, 0.72, 1.28)
      : null;
  const crestFactorScale = measuredCrestScale !== null ? measuredCrestScale : (item.crestScale ?? 1.0);

  const energyScale = autoSize ? crestFactorScale * clamp(lowCutScale, 0.60, 1.05) : 1.0;

  return clamp(volFactor * physFootprint * manualScale * energyScale * carveScale, 0.18, 1.65);
}

// =========================================================================
// 5. ANALIZADOR DE ESPACIO 3D & ENMASCARAMIENTO ASIMÉTRICO (BARK + BMLD + DRR)
// =========================================================================
const ROLE_CARVE_PRIORITY = {
  lead_vox: 100,
  kick: 95,
  bass: 85,
  sub_808: 85,
  snare: 80,
  lead_gtr: 72,
  drums: 68,
  rhythm_gtr_l: 55,
  rhythm_gtr_r: 55,
  guitar: 55,
  piano_keys: 50,
  tom: 48,
  floor_tom: 48,
  backing_vox: 42,
  synth_pad: 38,
  hihat: 35,
  overhead: 35,
  bus: 30,
  other: 25,
};

export function isAmbienceOrFxTrack(track) {
  const name = String(track?.name || "");
  return /\b(reverb|verb|ambience|ambient|room|hall|plate|chamber|delay|echo|fx|sfx|parallel|par)\b/i.test(name);
}

export function pickSuggestedWinner(a, b) {
  const ambA = isAmbienceOrFxTrack(a);
  const ambB = isAmbienceOrFxTrack(b);
  if (ambA !== ambB) return ambA ? b : a;

  const pa = ROLE_CARVE_PRIORITY[a.role] ?? 25;
  const pb = ROLE_CARVE_PRIORITY[b.role] ?? 25;
  if (pa !== pb) return pa > pb ? a : b;
  return (a.vol ?? 0) >= (b.vol ?? 0) ? a : b;
}

function getCarveRelief(trackA, trackB, targetHz) {
  const targetBark = hzToBark(targetHz);
  let reliefDb = 0;
  const appliedCuts = [];

  for (const t of [trackA, trackB]) {
    if (Array.isArray(t.eqCuts)) {
      for (const cut of t.eqCuts) {
        if (cut.gainDb >= -0.5) continue;
        const distBark = Math.abs(hzToBark(cut.freqHz) - targetBark);
        if (distBark < 1.15) {
          const proximity = 1 - distBark / 1.15;
          const contrib = clamp(-cut.gainDb * proximity * 0.92, 0, 5.8);
          reliefDb += contrib;
          appliedCuts.push({
            trackId: t.id,
            trackName: t.name,
            freqHz: Math.round(cut.freqHz),
            gainDb: Number(cut.gainDb.toFixed(1)),
          });
        }
      }
    }

    const duckSteps = t.dynamics?.duckSteps || 0;
    if (duckSteps > 0) {
      const perStep = t.dynamics?.hasSidechain ? 2.4 : 1.3;
      reliefDb += clamp(duckSteps * perStep, 0, 5.5);
      appliedCuts.push({
        trackId: t.id,
        trackName: t.name,
        isDuck: true,
        hasSidechain: Boolean(t.dynamics?.hasSidechain),
        steps: duckSteps,
      });
    }
  }

  return {
    reliefDb: clamp(reliefDb, 0, 8.0),
    appliedCuts,
  };
}

export function computeDirectionalMasking(masker, target, reverbDecay = 0.45) {
  const dBark = target.bark - masker.bark;
  const absBark = Math.abs(dBark);

  const getBwBark = (it) => {
    const sp = it?.measuredProfile?.spreadOctaves;
    if (Number.isFinite(sp)) return clamp(0.55 + sp * 0.46, 0.65, 2.15);
    return it?.shape === "oblong" ? 1.15 : 0.85;
  };
  const sourceBwBark = Math.max(getBwBark(masker.item), getBwBark(target.item));
  const effectiveBarkGap = Math.max(0, absBark - sourceBwBark);

  const maskerSpl = clamp(83 + masker.db, 38, 92);

  const isUpward = dBark >= 0;
  const slopeDbPerBark = isUpward
    ? clamp(24 + 230 / Math.max(masker.hz, 40) - 0.2 * maskerSpl, 6.5, 22.0)
    : 27.0;

  const freqAttenDb = effectiveBarkGap * slopeDbPerBark;

  const panDiff = Math.abs((masker.item.pan ?? 0) - (target.item.pan ?? 0));
  const avgSend = ((masker.item.sendA || 0) + (target.item.sendA || 0)) * 0.5;
  const reverbBlur = clamp(avgSend * (0.65 + reverbDecay * 0.75), 0, 0.85);
  const stereoSpreadBlur = clamp(
    (((masker.item.measuredProfile?.stereoWidth || 0) + (target.item.measuredProfile?.stereoWidth || 0)) * 0.5 - 0.25) * 0.45,
    0,
    0.45
  );
  const effectivePanSep = clamp(panDiff * 0.5, 0, 1) * (1 - reverbBlur * 0.65) * (1 - stereoSpreadBlur);

  const bmldFreqFactor = target.hz < 1500 ? 1.15 : 0.95;
  const bmldReleaseDb = effectivePanSep * 12.0 * bmldFreqFactor;

  const rawLevelDiff = masker.apparentDb - target.apparentDb;
  const cappedLevelDiff = clamp(rawLevelDiff, -8.0, 9.5);
  const targetBgFactor = target.db < -13 ? clamp((target.db + 28) / 15, 0.22, 1.0) : 1.0;

  const rawMaskingDb = cappedLevelDiff - freqAttenDb - bmldReleaseDb + 5.5;
  const maskingDb = rawMaskingDb > 0 ? rawMaskingDb * targetBgFactor : rawMaskingDb;

  return {
    maskingDb,
    isUpward: isUpward && absBark > 0.45,
    reverbBlur,
    bmldReleaseDb,
  };
}

export function computeCarvePlan(winner, loser, collision) {
  const winnerHz = yToFreq(winner.y);
  // Si el choque vino de las 7 bandas medidas, apuntar directo a la frecuencia exacta de la banda en conflicto
  const freqHz = collision?.fromMeasuredBands && Number.isFinite(collision?.avgHz)
    ? Math.round(clamp(collision.avgHz, 40, 14000))
    : Math.round(clamp(Math.sqrt(winnerHz * (collision?.avgHz || Math.sqrt(winnerHz * yToFreq(loser.y)))), 40, 14000));
  const isLow = freqHz < 250;

  const erbRatio = freqHz / hzToErb(freqHz);
  const q = Number(clamp(0.46 + erbRatio * 0.022 + (isLow ? 0.06 : 0), 0.48, 0.70).toFixed(2));

  const maskDb = collision?.maskingDb ?? 4.5;
  const baseCut = isLow ? 3.0 : 2.2;
  const dynamicExtra = clamp((maskDb - 2.0) * 0.22, 0, 1.5);
  const gainDb = -Number(clamp(baseCut + dynamicExtra, 2.0, 4.5).toFixed(1));

  return { freqHz, gainDb, q, isLow };
}

function _buildTrack7BandProfile(entry) {
  const mpBands = entry.item?.measuredProfile?.bands;
  const hasReal = Array.isArray(mpBands) && mpBands.length >= 7;

  if (hasReal) {
    let maxDb = -Infinity;
    for (let i = 0; i < 7; i++) {
      const d = mpBands[i]?.db;
      if (Number.isFinite(d) && d > maxDb) maxDb = d;
    }
    if (Number.isFinite(maxDb) && maxDb > -78) {
      return {
        isMeasured: true,
        bands: PSYCHO_BANDS_7.map((spec, i) => {
          const raw = mpBands[i] || {};
          const rawDb = Number.isFinite(raw.db) ? raw.db : -100;
          const relDb = rawDb > -85 ? clamp(rawDb - maxDb, -42, 0) : -42;
          const peakHz = Number.isFinite(raw.peakHz) && raw.peakHz >= spec.minHz && raw.peakHz <= spec.maxHz
            ? raw.peakHz
            : spec.centerHz;
          const effDb = entry.db + relDb + kWeightDb(peakHz) * 0.28;
          const width = Number.isFinite(raw.width)
            ? clamp(raw.width, 0, 1.4)
            : clamp(entry.item.measuredProfile?.stereoWidth ?? 0.2, 0, 1.4);
          return { rawDb, relDb, effDb, peakHz, width };
        }),
      };
    }
  }

  // Fallback espectral suave para pares mixtos (1 pista medida + 1 sin escanear)
  const bwBark = entry.item?.shape === "oblong" ? 2.4 : 1.7;
  const estWidth = entry.item?.shape === "oblong" ? 0.55 : 0.16;
  return {
    isMeasured: false,
    bands: PSYCHO_BANDS_7.map((spec) => {
      const distBark = Math.abs(spec.bark - entry.bark);
      const relDb = clamp(-distBark * (9.5 / bwBark), -42, 0);
      const effDb = entry.db + relDb + kWeightDb(spec.centerHz) * 0.28;
      return {
        rawDb: -18 + relDb,
        relDb,
        effDb,
        peakHz: spec.centerHz,
        width: spec.maxHz <= 250 ? estWidth * 0.3 : estWidth,
      };
    }),
  };
}

export function compute7BandMasking(a, b, reverbDecay = 0.45) {
  const profA = a.bandProfile;
  const profB = b.bandProfile;
  if (!profA || !profB || (!profA.isMeasured && !profB.isMeasured)) return null;

  const panDiff = Math.abs((a.item.pan ?? 0) - (b.item.pan ?? 0));
  const avgSend = ((a.item.sendA || 0) + (b.item.sendA || 0)) * 0.5;
  const reverbBlur = clamp(avgSend * (0.65 + reverbDecay * 0.75), 0, 0.85);

  const bgFactorA = a.db < -13 ? clamp((a.db + 28) / 15, 0.22, 1.0) : 1.0;
  const bgFactorB = b.db < -13 ? clamp((b.db + 28) / 15, 0.22, 1.0) : 1.0;

  const conflictBands = [];
  let maxAB = 0;
  let maxBA = 0;
  let hasUpward = false;

  for (let i = 0; i < PSYCHO_BANDS_7.length; i++) {
    const spec = PSYCHO_BANDS_7[i];
    const ba = profA.bands[i];
    const bb = profB.bands[i];

    const aActive = ba.relDb > -16 && ba.rawDb > -64;
    const bActive = bb.relDb > -16 && bb.rawDb > -64;

    // BMLD + ancho M/S real por banda
    const avgWidth = (ba.width + bb.width) * 0.5;
    const stereoOverlapBlur = clamp((avgWidth - 0.25) * 0.48, 0, 0.48);
    const effectivePanSep = clamp(panDiff * 0.5, 0, 1) * (1 - reverbBlur * 0.65) * (1 - stereoOverlapBlur);
    const msContrastRelief =
      spec.centerHz >= 250 && panDiff < 0.25
        ? clamp(Math.abs(ba.width - bb.width) * 3.0, 0, 2.8) * (1 - reverbBlur * 0.5)
        : 0;
    const bmldFreqFactor = spec.centerHz < 1500 ? 1.15 : 0.95;
    const bmldReleaseDb = effectivePanSep * 12.0 * bmldFreqFactor + msContrastRelief;

    let maskAB = 0;
    let maskBA = 0;
    let bandUpward = false;

    if (aActive && bActive) {
      const weakestRel = Math.min(ba.relDb, bb.relDb);
      const bothPresent = clamp(1 + weakestRel / 16, 0.08, 1.0);

      // Si los picos internos dentro de una banda ancha (ej. BAS 60–250 Hz) están separados en Bark, suaviza el choque
      const inBandBarkDist = Math.abs(hzToBark(ba.peakHz) - hzToBark(bb.peakHz));
      const inBandProx = inBandBarkDist > 1.0 ? clamp(1 - (inBandBarkDist - 1.0) * 0.22, 0.48, 1.0) : 1.0;

      const diffAB = clamp(ba.effDb - bb.effDb, -8.0, 9.5);
      const diffBA = clamp(bb.effDb - ba.effDb, -8.0, 9.5);

      const rawAB = (diffAB - bmldReleaseDb + 5.6) * bothPresent * spec.weight * inBandProx;
      const rawBA = (diffBA - bmldReleaseDb + 5.6) * bothPresent * spec.weight * inBandProx;

      maskAB = rawAB > 0 ? rawAB * bgFactorB : 0;
      maskBA = rawBA > 0 ? rawBA * bgFactorA : 0;
    }

    // Propagación ascendente (upward masking) desde la banda inferior contigua (i - 1 -> i)
    if (i > 0) {
      const prevA = profA.bands[i - 1];
      const prevB = profB.bands[i - 1];
      if (prevA.relDb >= -4.5 && prevA.rawDb > -52 && bActive && bb.relDb >= -8) {
        const upAB = (clamp(prevA.effDb - bb.effDb, -4, 10) - bmldReleaseDb - 1.5) * 0.62 * bgFactorB;
        if (upAB > maskAB) {
          maskAB = upAB;
          bandUpward = true;
        }
      }
      if (prevB.relDb >= -4.5 && prevB.rawDb > -52 && aActive && ba.relDb >= -8) {
        const upBA = (clamp(prevB.effDb - ba.effDb, -4, 10) - bmldReleaseDb - 1.5) * 0.62 * bgFactorA;
        if (upBA > maskBA) {
          maskBA = upBA;
          bandUpward = true;
        }
      }
    }

    const bestBandDb = Math.max(maskAB, maskBA);
    if (bestBandDb > 1.2) {
      const clashHz = Math.sqrt(ba.peakHz * bb.peakHz);
      conflictBands.push({
        key: spec.key,
        label: spec.label,
        shortLabel: spec.shortLabel,
        freqHz: Math.round(clashHz),
        maskingDb: Number(bestBandDb.toFixed(1)),
        maskerSide: maskAB >= maskBA ? "a" : "b",
        isLow: i <= 1,
        isUpward: bandUpward,
      });
      if (maskAB > maxAB) maxAB = maskAB;
      if (maskBA > maxBA) maxBA = maskBA;
      if (bandUpward) hasUpward = true;
    }
  }

  if (conflictBands.length === 0) {
    return {
      maskingAB: 0,
      maskingBA: 0,
      conflictBands: [],
      avgHz: Math.sqrt(a.hz * b.hz),
      isLowMud: false,
      isUpward: false,
      reverbBlur,
    };
  }

  conflictBands.sort((x, y) => y.maskingDb - x.maskingDb);
  // Bonus acotado cuando el choque ocurre simultáneamente en múltiples bandas (ej. viola + voz en LMD+MID+PRS)
  const multiBonus = clamp(
    (conflictBands[1]?.maskingDb || 0) * 0.30 + (conflictBands[2]?.maskingDb || 0) * 0.15,
    0,
    3.2
  );
  const maskingAB = maxAB > 0 ? maxAB + (maxAB >= maxBA ? multiBonus : multiBonus * 0.65) : 0;
  const maskingBA = maxBA > 0 ? maxBA + (maxBA > maxAB ? multiBonus : multiBonus * 0.65) : 0;

  const worst = conflictBands[0];
  const isLowMud = worst.key === "sub" || worst.key === "bass" || worst.key === "lowMid";

  return {
    maskingAB,
    maskingBA,
    conflictBands: conflictBands.slice(0, 3),
    avgHz: worst.freqHz,
    isLowMud,
    isUpward: Boolean(worst.isUpward || hasUpward),
    reverbBlur,
  };
}

function _buildActiveEntry(item, orb, reverbDecay, extra = {}) {
  const pos = orb.mesh.position;
  const rx = orb.mesh.scale.x;
  const ry = orb.mesh.scale.y;
  const rz = orb.mesh.scale.z;
  const hz = yToFreq(item.y);
  const db = abletonVolToDb(item.vol);
  const clampedDb = Number.isFinite(db) ? clamp(db, DB_MIN, DB_MAX) : DB_MIN;
  const apparentDb = clampedDb + kWeightDb(hz) * 0.35;
  const bark = hzToBark(hz);

  const sphereVol = (4 / 3) * Math.PI * rx * ry * rz;
  const reverbVol = item.sendA > 0.04 ? sphereVol * item.sendA * (0.65 + reverbDecay * 0.85) : 0;
  const itemVol = sphereVol + reverbVol;

  const entry = {
    item,
    pos,
    rx,
    ry,
    rz,
    hz,
    db: clampedDb,
    apparentDb,
    bark,
    itemVol,
    bandProfile: null,
    ...extra,
  };
  entry.bandProfile = _buildTrack7BandProfile(entry);
  return entry;
}

function _evaluatePairCollision(a, b, reverbDecay, ignoredPairsSet, { isCrossStem = false, forcedWinner = null } = {}) {
  if (ignoredPairsSet && ignoredPairsSet.size > 0) {
    const key = [String(a.item.id), String(b.item.id)].sort().join("|");
    if (ignoredPairsSet.has(key)) return null;
  }

  // Si al menos una pista del par tiene espectro medido real, evalúa Solar Eclipse banda por banda
  const measured7 = compute7BandMasking(a, b, reverbDecay);
  const fromMeasuredBands = Boolean(measured7);

  let aIsMasker;
  let dominantMaskDb;
  let secondaryMaskDb;
  let avgHz;
  let isLowMud;
  let isUpward;
  let reverbBlur;
  let conflictBands = [];

  if (measured7) {
    aIsMasker = measured7.maskingAB >= measured7.maskingBA;
    dominantMaskDb = aIsMasker ? measured7.maskingAB : measured7.maskingBA;
    secondaryMaskDb = aIsMasker ? measured7.maskingBA : measured7.maskingAB;
    avgHz = measured7.avgHz;
    isLowMud = measured7.isLowMud;
    isUpward = measured7.isUpward;
    reverbBlur = measured7.reverbBlur;
    conflictBands = measured7.conflictBands;
  } else {
    const mAB = computeDirectionalMasking(a, b, reverbDecay);
    const mBA = computeDirectionalMasking(b, a, reverbDecay);
    aIsMasker = mAB.maskingDb >= mBA.maskingDb;
    const dominant = aIsMasker ? mAB : mBA;
    const secondary = aIsMasker ? mBA : mAB;
    dominantMaskDb = dominant.maskingDb;
    secondaryMaskDb = secondary.maskingDb;
    avgHz = Math.sqrt(a.hz * b.hz);
    isLowMud = a.hz < 380 && b.hz < 380;
    isUpward = dominant.isUpward;
    reverbBlur = dominant.reverbBlur;
  }

  if (dominantMaskDb <= 0.8) return null;

  const dx = (a.pos.x - b.pos.x) / Math.max(0.1, a.rx + b.rx);
  const dyGeo = Math.abs(a.pos.y - b.pos.y) / Math.max(0.1, a.ry + b.ry);
  const dz = (a.pos.z - b.pos.z) / Math.max(0.1, a.rz + b.rz);
  const normDist = Math.sqrt(dx * dx + dyGeo * dyGeo + dz * dz);
  const geoOverlap = normDist < 0.85 ? 1 - normDist / 0.85 : 0;

  const isReverbMud = reverbBlur >= 0.35 && Math.abs((a.item.pan ?? 0) - (b.item.pan ?? 0)) > 0.35;
  const { reliefDb, appliedCuts } = getCarveRelief(a.item, b.item, avgHz);

  const involvesAmbience = isAmbienceOrFxTrack(a.item) || isAmbienceOrFxTrack(b.item);
  const isDrumPair =
    (a.item.role === "overhead" && ["hihat", "snare", "tom"].includes(b.item.role)) ||
    (b.item.role === "overhead" && ["hihat", "snare", "tom"].includes(a.item.role));

  const effectiveMaskingDb = Math.max(0, dominantMaskDb - reliefDb);
  if (effectiveMaskingDb <= 1.0) return null;

  const relevanceScale = involvesAmbience ? 0.58 : isDrumPair && avgHz > 3000 ? 0.65 : 1.0;
  const reliefFactor = dominantMaskDb > 0 ? clamp(effectiveMaskingDb / dominantMaskDb, 0.15, 1) : 1;
  const psychoSev = clamp(effectiveMaskingDb / 13.0, 0, 1);
  // Cuando hay espectro medido real, pesa más la psicoacústica de 7 bandas que la distancia geométrica del centroide
  const geoWeight = fromMeasuredBands ? 0.10 : 0.18;
  const combinedSev = (psychoSev * (1 - geoWeight) + geoOverlap * geoWeight * reliefFactor) * relevanceScale;
  const severity = clamp(combinedSev * (isLowMud ? 1.12 : 1.0), 0, 1);

  const minSev = isCrossStem ? 0.34 : 0.28;
  if (severity < minSev) return null;

  const suggested = forcedWinner || pickSuggestedWinner(a.item, b.item);
  const masker = aIsMasker ? a.item : b.item;
  const masked = aIsMasker ? b.item : a.item;
  const isMutual = Math.abs(dominantMaskDb - secondaryMaskDb) < 2.2;

  return {
    pairKey: [String(a.item.id), String(b.item.id)].sort().join("|"),
    a: a.item,
    b: b.item,
    maskerId: masker.id,
    maskedId: masked.id,
    isMutual,
    isCrossStem,
    fromMeasuredBands,
    conflictBands,
    suggestedWinnerId: suggested.id,
    severity,
    rawMaskingDb: Number(dominantMaskDb.toFixed(1)),
    maskingDb: Number(effectiveMaskingDb.toFixed(1)),
    reliefDb: Number(reliefDb.toFixed(1)),
    appliedCuts,
    overlapPct: Math.round(severity * 100),
    avgHz,
    isLowMud,
    isUpward,
    isReverbMud,
    involvesAmbience,
    posA: a.pos.clone(),
    posB: b.pos.clone(),
  };
}

export function analyzeMixSpace(
  tracks,
  orbsMap,
  reverbDecay = 0.45,
  lufsTargetKey = "indie",
  ignoredPairsSet = null,
  macroOptions = null
) {
  const targetCfg = LUFS_TARGETS[lufsTargetKey] || LUFS_TARGETS.indie;
  const anySolo = tracks.some((t) => t.solo);

  const isMacro = macroOptions?.viewMode === "macro" && Boolean(macroOptions?.macroData);
  const expandedMacroId = isMacro ? macroOptions.expandedMacroId : null;
  const macroData = isMacro ? macroOptions.macroData : null;
  const virtualOrbsMap = macroOptions?.virtualOrbsMap || null;
  const showContextGhosts = macroOptions?.showContextGhosts !== false;

  const active = [];
  const crossStemBackground = [];
  let contextLabel = "";

  if (!isMacro) {
    // MODO MIX 3D (Detalle): solo pistas hoja activas, nunca Buses ni pistas REF
    for (const t of tracks) {
      if (t.isGroup || t.isReference || t.hidden || t._isSilentHidden) continue;
      const isSilent = t.mute || (anySolo && !t.solo) || t.vol <= 0.01;
      if (isSilent) continue;
      const orb = orbsMap.get(t.id);
      if (!orb || !orb.group.visible) continue;
      active.push(_buildActiveEntry(t, orb, reverbDecay));
    }
  } else if (!expandedMacroId) {
    // MODO MACRO RAÍZ: Stems (Buses reales + Grupos Virtuales) + pistas sueltas, sin doble conteo ni REF
    contextLabel = "Modo Macro · Stems & Buses";

    for (const node of macroData.nodes) {
      if (node.kind === "bus") {
        const bus = node.busTrack;
        if (!bus || bus.hidden || bus._isSilentHidden) continue;
        const children = node.childTracks || [];
        const allChildrenMuted = children.length > 0 && children.every((c) => c.mute || c.vol <= 0.01);
        const childSoloed = children.some((c) => c.solo);
        const isSilent =
          bus.mute ||
          allChildrenMuted ||
          (anySolo && !bus.solo && !childSoloed) ||
          bus.vol <= 0.01;
        if (isSilent) continue;

        const orb = orbsMap.get(bus.id);
        if (!orb || !orb.group.visible) continue;
        active.push(_buildActiveEntry(bus, orb, reverbDecay));
      } else if (node.kind === "vgroup") {
        const vOrb = virtualOrbsMap?.get(node.macroId);
        const vItem = vOrb?.item;
        if (!vOrb || !vItem || !vOrb.group.visible) continue;
        const children = node.childTracks || [];
        const childSoloed = children.some((c) => c.solo);
        const isSilent =
          vItem.mute ||
          (anySolo && !childSoloed && !vItem.solo) ||
          vItem.vol <= 0.01;
        if (isSilent) continue;
        active.push(_buildActiveEntry(vItem, vOrb, reverbDecay));
      }
    }

    for (const t of macroData.looseTracks || []) {
      if (t.isGroup || t.isReference || t.hidden || t._isSilentHidden) continue;
      const isSilent = t.mute || (anySolo && !t.solo) || t.vol <= 0.01;
      if (isSilent) continue;
      const orb = orbsMap.get(t.id);
      if (!orb || !orb.group.visible) continue;
      active.push(_buildActiveEntry(t, orb, reverbDecay));
    }
  } else {
    // MODO MACRO DRILL-DOWN: analiza pistas hijas del Stem expandido + choques opcionales contra otros Stems
    const expandedNode = macroData.nodes.find((n) => n.macroId === expandedMacroId);
    contextLabel = expandedNode ? `Drill-Down · ${expandedNode.name}` : "Drill-Down";
    const childIds = new Set((expandedNode?.childTracks || []).map((c) => String(c.id)));

    for (const t of tracks) {
      if (!childIds.has(String(t.id))) continue;
      if (t.isGroup || t.isReference || t.hidden || t._isSilentHidden) continue;
      const isSilent = t.mute || (anySolo && !t.solo) || t.vol <= 0.01;
      if (isSilent) continue;
      const orb = orbsMap.get(t.id);
      if (!orb || !orb.group.visible) continue;
      active.push(_buildActiveEntry(t, orb, reverbDecay));
    }

    // Otros Stems como referencia de choque cruzado (sin sumarlos a la ocupación del Stem)
    for (const node of macroData.nodes) {
      if (node.macroId === expandedMacroId) continue;
      if (node.kind === "bus") {
        const bus = node.busTrack;
        if (!bus || bus.hidden || bus.mute || bus.vol <= 0.01) continue;
        const children = node.childTracks || [];
        if (children.length > 0 && children.every((c) => c.mute || c.vol <= 0.01)) continue;
        if (anySolo && !bus.solo && !children.some((c) => c.solo)) continue;
        const orb = orbsMap.get(bus.id);
        if (!orb) continue;
        crossStemBackground.push(_buildActiveEntry(bus, orb, reverbDecay));
      } else if (node.kind === "vgroup") {
        const vOrb = virtualOrbsMap?.get(node.macroId);
        const vItem = vOrb?.item;
        if (!vOrb || !vItem || vItem.mute || vItem.vol <= 0.01) continue;
        const children = node.childTracks || [];
        if (anySolo && !children.some((c) => c.solo) && !vItem.solo) continue;
        crossStemBackground.push(_buildActiveEntry(vItem, vOrb, reverbDecay));
      }
    }
  }

  let totalGeoVol = 0;
  let lowEndGeoVol = 0;
  const bandEnergy = { low: 0, lowMid: 0, highMid: 0, high: 0 };
  const lowEndStereoWarnings = [];

  const phaseWarnings = [];
  const unexpectedSubWarnings = [];
  const clippingWarnings = [];

  const HIGH_ROLES_NO_SUB = {
    hihat: 260,
    overhead: 260,
    backing_vox: 140,
    lead_vox: 95,
    guitar: 100,
    rhythm_gtr_l: 100,
    rhythm_gtr_r: 100,
    lead_gtr: 110,
    piano_keys: 85,
    synth_pad: 100,
    snare: 95,
  };

  for (const entry of active) {
    const t = entry.item;
    totalGeoVol += entry.itemVol;

    const energy = Math.pow(10, entry.apparentDb / 10);
    if (entry.bandProfile?.isMeasured) {
      // Distribución real en los 4 cuadrantes según la energía medida en las 7 bandas
      const bs = entry.bandProfile.bands;
      const p = bs.map((b) => (b.relDb > -28 ? Math.pow(10, b.relDb / 10) : 0));
      const pSum = p[0] + p[1] + p[2] + p[3] + p[4] + p[5] + p[6];
      if (pSum > 1e-9) {
        const lowFrac = (p[0] + p[1]) / pSum;
        lowEndGeoVol += entry.itemVol * lowFrac;
        bandEnergy.low += energy * lowFrac;
        bandEnergy.lowMid += energy * (p[2] / pSum);
        bandEnergy.highMid += energy * ((p[3] + p[4]) / pSum);
        bandEnergy.high += energy * ((p[5] + p[6]) / pSum);
      } else {
        if (entry.hz < 250) lowEndGeoVol += entry.itemVol;
        bandEnergy.lowMid += energy;
      }
    } else {
      if (entry.hz < 250) lowEndGeoVol += entry.itemVol;
      if (entry.hz < 250) bandEnergy.low += energy;
      else if (entry.hz < 1000) bandEnergy.lowMid += energy;
      else if (entry.hz < 5000) bandEnergy.highMid += energy;
      else bandEnergy.high += energy;
    }

    const mpBands = t.measuredProfile?.bands;
    const measuredLowStereo =
      Array.isArray(mpBands) &&
      mpBands.slice(0, 2).some((b) => b.db > -48 && (b.width || 0) > 0.42);

    if (
      entry.db > -24 &&
      ((entry.hz < 150 && Math.abs(t.pan ?? 0) > 0.22) || measuredLowStereo)
    ) {
      lowEndStereoWarnings.push({
        id: t.id,
        name: t.name,
        hz: entry.hz,
        pan: t.pan ?? 0,
        db: entry.db,
        fromMeasured: measuredLowStereo,
      });
      const mp = t.measuredProfile;
    const hasValidMp = Boolean(mp && Number.isFinite(mp.centroidHz));

    // 1) Alerta de Fase / Cancelación Mono (correlation < 0.05)
    if (
      hasValidMp &&
      Number.isFinite(mp.correlation) &&
      mp.correlation < 0.05 &&
      (!Number.isFinite(mp.peakDb) || mp.peakDb > -48)
    ) {
      phaseWarnings.push({
        id: t.id,
        name: t.name,
        correlation: Number(mp.correlation.toFixed(2)),
        stereoWidth: Number((mp.stereoWidth || 0).toFixed(2)),
        hasUtility: Boolean(t.utility?.hasDevice),
      });
    }

    // 2) Alerta de Sub inesperado (<150 Hz) en roles agudos/medios
    const suggestedHpfHz = HIGH_ROLES_NO_SUB[t.role] || null;
    if (suggestedHpfHz && hasValidMp && Array.isArray(mp.bands) && mp.bands.length >= 7) {
      let trackMaxBandDb = -Infinity;
      for (let bi = 0; bi < 7; bi++) {
        const d = mp.bands[bi]?.db;
        if (Number.isFinite(d) && d > trackMaxBandDb) trackMaxBandDb = d;
      }

      const subBand = mp.bands[0]; // 20–60 Hz
      const bassBand = mp.bands[1]; // 60–250 Hz
      const subDb = Number.isFinite(subBand?.db) ? subBand.db : -100;
      const bassDb = Number.isFinite(bassBand?.db) ? bassBand.db : -100;
      const bassUnder150 = !Number.isFinite(bassBand?.peakHz) || bassBand.peakHz <= 160;
      const lowEnergyDb = Math.max(subDb, bassUnder150 ? bassDb : -100);

      // Verifica si la pista ya tiene un HPF activo razonable en su EQ
      const hasActiveHpf = Array.isArray(t.eq?.bands) && t.eq.bands.some(
        (b) => b?.on && (b.type === 0 || b.type === 1) && (b.freqHz || 0) >= Math.min(90, suggestedHpfHz * 0.75)
      );

      if (
        !hasActiveHpf &&
        Number.isFinite(trackMaxBandDb) &&
        lowEnergyDb > -46 &&
        lowEnergyDb >= trackMaxBandDb - 14
      ) {
        const peakHz = subDb >= bassDb
          ? (subBand?.peakHz || 45)
          : (bassBand?.peakHz || 110);
        unexpectedSubWarnings.push({
          id: t.id,
          name: t.name,
          role: t.role,
          lowEnergyDb: Number(lowEnergyDb.toFixed(1)),
          relToPeakDb: Number((lowEnergyDb - trackMaxBandDb).toFixed(1)),
          peakHz: Math.round(peakHz),
          suggestedHpfHz,
          hasEq: Boolean(t.eq?.hasDevice),
        });
      }
    }

    // 3) Alerta de Clipping (peakDb medido >= -0.2 dBFS o vúmetro vivo >= -0.2 dBFS)
    const measuredPeak = hasValidMp && Number.isFinite(mp.peakDb) ? mp.peakDb : -Infinity;
    const liveMeterDb = (t.meter || 0) > 0.01 ? abletonMeterToDb(t.meter) : -Infinity;
    const worstPeakDb = Math.max(measuredPeak, liveMeterDb);
    if (Number.isFinite(worstPeakDb) && worstPeakDb >= -0.2) {
      clippingWarnings.push({
        id: t.id,
        name: t.name,
        peakDb: Number(worstPeakDb.toFixed(1)),
        fromLive: liveMeterDb >= -0.2,
        locked: Boolean(t.locked),
      });
    }
    }
  }

  const usableBudget = BOX_VOLUME * 0.24 * (targetCfg.spaceBudget / 0.78);
  const occupancyPct = Math.round(clamp((totalGeoVol / usableBudget) * 100, 0, 140));
  const lowEndPct = totalGeoVol > 0 ? Math.round((lowEndGeoVol / totalGeoVol) * 100) : 0;

  const totalEnergy = bandEnergy.low + bandEnergy.lowMid + bandEnergy.highMid + bandEnergy.high;
  const spectralBalance = totalEnergy > 0
    ? {
        low: Math.round((bandEnergy.low / totalEnergy) * 100),
        lowMid: Math.round((bandEnergy.lowMid / totalEnergy) * 100),
        highMid: Math.round((bandEnergy.highMid / totalEnergy) * 100),
        high: Math.round((bandEnergy.high / totalEnergy) * 100),
      }
    : { low: 0, lowMid: 0, highMid: 0, high: 0 };

  let densityZone = "Sparse";
  let densityClass = "zone-sparse";
  if (occupancyPct >= 85) {
    densityZone = "Mudd City!";
    densityClass = "zone-mudd";
  } else if (occupancyPct >= 55) {
    densityZone = "Wall of Sound";
    densityClass = "zone-wall";
  } else if (occupancyPct >= 22) {
    densityZone = "Balanced";
    densityClass = "zone-balanced";
  }

  const collisions = [];
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const col = _evaluatePairCollision(active[i], active[j], reverbDecay, ignoredPairsSet, {
        isCrossStem: false,
      });
      if (col) collisions.push(col);
    }
  }

  const crossStemWarnings = [];
  if (expandedMacroId && crossStemBackground.length > 0) {
    for (const childEntry of active) {
      for (const otherStem of crossStemBackground) {
        const col = _evaluatePairCollision(childEntry, otherStem, reverbDecay, ignoredPairsSet, {
          isCrossStem: true,
          forcedWinner: otherStem.item,
        });
        if (!col) continue;
        if (showContextGhosts) collisions.push(col);
        else crossStemWarnings.push(col);
      }
    }
  }

  collisions.sort((x, y) => y.severity - x.severity);
  crossStemWarnings.sort((x, y) => y.severity - x.severity);

  const topCollisions = collisions.slice(0, 6);
  const trackMasking = {};
  const registerMask = (trackId, col, isMasked) => {
    const key = String(trackId);
    const prev = trackMasking[key];
    const sev = col.severity || 0;
    if (!prev || sev > prev.severity) {
      trackMasking[key] = {
        severity: sev,
        maskingDb: col.maskingDb || 0,
        isLowMud: Boolean(col.isLowMud),
        isMasked: Boolean(isMasked),
        fromMeasuredBands: Boolean(col.fromMeasuredBands),
        topBandShort: col.conflictBands?.[0]?.shortLabel || "",
        count: (prev?.count || 0) + 1,
      };
    } else {
      prev.count += 1;
      if (isMasked) prev.isMasked = true;
    }
  };
  for (const col of topCollisions) {
    registerMask(col.a.id, col, col.maskedId === col.a.id || col.isMutual);
    registerMask(col.b.id, col, col.maskedId === col.b.id || col.isMutual);
  }

  return {
    occupancyPct,
    lowEndPct,
    spectralBalance,
    lowEndStereoWarnings,
    phaseWarnings: phaseWarnings.sort((a, b) => a.correlation - b.correlation),
    unexpectedSubWarnings: unexpectedSubWarnings.sort((a, b) => b.lowEnergyDb - a.lowEnergyDb),
    clippingWarnings: clippingWarnings.sort((a, b) => b.peakDb - a.peakDb),
    densityZone,
    densityClass,
    activeCount: active.length,
    contextLabel,
    collisions: topCollisions,
    crossStemWarnings: crossStemWarnings.slice(0, 3),
    trackMasking,
  };

}
// =========================================================================
// 6. ESTIMADOR SHORT-TERM LUFS (Ventana 3s desde Master Meter de Ableton)
//    Nota: Sin PCM, estima LUFS a partir de la envolvente del vúmetro de Live.
// =========================================================================
export class MasterLoudnessTracker {
  constructor(windowMs = 3000) {
    this.windowMs = windowMs;
    this.samples = []; // [{ t, p, peakDb }]
    this.peakDb = -Infinity;
    this.lastPeakTime = 0;
    this.shortTermLufs = -Infinity;
    this.clipping = false;
    this.clipHoldUntil = 0;
    this.rawMeterMax = 0;
    this.crestEstimateDb = 0;
  }

  pushMeter(left01, right01) {
    const now = performance.now();
    const l = clamp(Number(left01) || 0, 0, 1);
    const r = clamp(Number(right01) || 0, 0, 1);

    const peakMeter = Math.max(l, r);
    this.rawMeterMax = peakMeter;
    const instPeakDb = abletonMeterToDb(peakMeter);

    // Energía estéreo promedio L/R calibrada a la escala real del vúmetro
    const dbL = abletonMeterToDb(l);
    const dbR = abletonMeterToDb(r);
    const pL = Number.isFinite(dbL) && dbL > -68 ? Math.pow(10, dbL / 10) : 0;
    const pR = Number.isFinite(dbR) && dbR > -68 ? Math.pow(10, dbR / 10) : 0;
    const stereoPower = (pL + pR) * 0.5;

    this.samples.push({ t: now, p: stereoPower, peakDb: instPeakDb });
    const cutoff = now - this.windowMs;
    while (this.samples.length > 0 && this.samples[0].t < cutoff) {
      this.samples.shift();
    }

    if (instPeakDb >= this.peakDb || now - this.lastPeakTime > 1800) {
      this.peakDb = instPeakDb;
      this.lastPeakTime = now;
    }

    // Clipping real: 0 dBFS corresponde a ~0.92 en el vúmetro de Live (hold 1.2 s)
    if (instPeakDb >= -0.15) {
      this.clipHoldUntil = now + 1200;
    }
    this.clipping = now < this.clipHoldUntil;

    if (this.samples.length > 0) {
      let sumP = 0;
      let winMaxDb = -Infinity;
      for (let i = 0; i < this.samples.length; i++) {
        sumP += this.samples[i].p;
        if (this.samples[i].peakDb > winMaxDb) winMaxDb = this.samples[i].peakDb;
      }
      const avgP = sumP / this.samples.length;
      if (avgP > 1e-7) {
        const avgEnvDb = 10 * Math.log10(avgP);
        // Compensación adaptativa: el output_meter de Live es peak-envelope suavizado,
        // queda ~2.8 a 5.2 dB arriba del Short-Term LUFS real según la dinámica de la mezcla.
        const envCrest = Number.isFinite(winMaxDb) ? clamp(winMaxDb - avgEnvDb, 0, 14) : 4;
        this.crestEstimateDb = Number(envCrest.toFixed(1));
        const envelopeToLufsOffset = clamp(2.8 + envCrest * 0.24, 2.8, 5.2);
        this.shortTermLufs = avgEnvDb - envelopeToLufsOffset;
      } else {
        this.shortTermLufs = -Infinity;
        this.crestEstimateDb = 0;
      }
    } else {
      this.shortTermLufs = -Infinity;
      this.crestEstimateDb = 0;
    }
  }

  reset() {
    this.samples = [];
    this.peakDb = -Infinity;
    this.lastPeakTime = 0;
    this.shortTermLufs = -Infinity;
    this.clipping = false;
    this.clipHoldUntil = 0;
    this.rawMeterMax = 0;
    this.crestEstimateDb = 0;
  }
}

// =========================================================================
// 7. DIAGNÓSTICO ACCIONABLE VS REF (7 BANDAS → RESPONSABLES EXACTOS EN dB)
// =========================================================================
export function diagnoseMixVsRef(liveMetrics, refProfile, tracks = [], { matchLevel = true, thresholdDb = 2.2 } = {}) {
  if (!liveMetrics?.bands?.length || !refProfile?.bands?.length) {
    return { ok: false, reason: "Necesitás Audio Real activo y una huella REF capturada.", findings: [] };
  }

  let offsetDb = 0;
  if (matchLevel) {
    const liveLufs = Number.isFinite(liveMetrics.shortTermLufs)
      ? liveMetrics.shortTermLufs
      : liveMetrics.momentaryLufs;
    if (Number.isFinite(liveLufs) && liveLufs > -55 && Number.isFinite(refProfile.avgLufs) && refProfile.avgLufs > -55) {
      offsetDb = clamp(liveLufs - refProfile.avgLufs, -24, 24);
    } else {
      let acc = 0;
      let cnt = 0;
      for (let i = 1; i <= 5 && i < liveMetrics.bands.length && i < refProfile.bands.length; i++) {
        if (liveMetrics.bands[i].db > -75 && refProfile.bands[i].db > -75) {
          acc += liveMetrics.bands[i].db - refProfile.bands[i].db;
          cnt++;
        }
      }
      if (cnt > 0) offsetDb = clamp(acc / cnt, -24, 24);
    }
  }

  const anySolo = tracks.some((t) => t.solo);
  const activeTracks = tracks.filter((t) => {
    if (t.isGroup || t.isReference || t.hidden || t.mute) return false;
    if (anySolo && !t.solo) return false;
    return (t.vol ?? 0) > 0.02;
  });

  const findings = [];
  for (let i = 0; i < PSYCHO_BANDS_7.length && i < liveMetrics.bands.length && i < refProfile.bands.length; i++) {
    const spec = PSYCHO_BANDS_7[i];
    const liveDb = liveMetrics.bands[i]?.db;
    const refDb = refProfile.bands[i]?.db;
    if (!Number.isFinite(liveDb) || !Number.isFinite(refDb) || liveDb <= -76 || refDb <= -76) continue;

    const deltaDb = liveDb - (refDb + offsetDb);
    if (Math.abs(deltaDb) < thresholdDb) continue;

    const direction = deltaDb > 0 ? "excess" : "deficit";
    const scored = [];

    for (const t of activeTracks) {
      const faderDb = abletonVolToDb(t.vol);
      if (!Number.isFinite(faderDb)) continue;
      const mpBands = t.measuredProfile?.bands;

      if (Array.isArray(mpBands) && mpBands.length >= 7) {
        let peakDb = -Infinity;
        for (let k = 0; k < 7; k++) {
          const d = mpBands[k]?.db;
          if (Number.isFinite(d) && d > peakDb) peakDb = d;
        }
        const bDb = mpBands[i]?.db;
        if (!Number.isFinite(bDb) || !Number.isFinite(peakDb) || bDb <= -68) continue;
        const relDb = bDb - peakDb;
        if (relDb < -15) continue;

        const effDb = faderDb + relDb;
        const power = Math.pow(10, effDb / 10);
        const targetHz = Number.isFinite(mpBands[i]?.peakHz) ? mpBands[i].peakHz : spec.centerHz;
        scored.push({
          track: t,
          power,
          measured: true,
          bandDb: Number(bDb.toFixed(1)),
          targetHz: Math.round(targetHz),
        });
      } else {
        const trackHz = yToFreq(t.y);
        const barkDist = Math.abs(hzToBark(trackHz) - spec.bark);
        if (barkDist > 3.2) continue;
        const proxDb = -barkDist * 4.2;
        const power = Math.pow(10, (faderDb + proxDb) / 10) * 0.55;
        scored.push({
          track: t,
          power,
          measured: false,
          bandDb: null,
          targetHz: Math.round(spec.centerHz),
        });
      }
    }

    scored.sort((a, b) => b.power - a.power);
    const totalPower = scored.reduce((acc, s) => acc + s.power, 0);
    const suggestedMag = Number(clamp(Math.abs(deltaDb) * 0.55, 1.5, 3.0).toFixed(1));
    const suggestedGainDb = direction === "excess" ? -suggestedMag : suggestedMag;

    const culprits = scored.slice(0, 3).map((s) => ({
      track: s.track,
      sharePct: totalPower > 0 ? Math.round((s.power / totalPower) * 100) : 0,
      measured: s.measured,
      bandDb: s.bandDb,
      targetHz: s.targetHz,
      suggestedGainDb,
    }));

    findings.push({
      bandIndex: i,
      key: spec.key,
      label: spec.label,
      shortLabel: spec.shortLabel,
      centerHz: spec.centerHz,
      deltaDb: Number(deltaDb.toFixed(1)),
      direction,
      culprits,
    });
  }

  findings.sort((a, b) => Math.abs(b.deltaDb) - Math.abs(a.deltaDb));
  return {
    ok: true,
    status: findings.length === 0 ? "ok" : "deviations",
    offsetDb: Number(offsetDb.toFixed(1)),
    findings: findings.slice(0, 3),
  };
}