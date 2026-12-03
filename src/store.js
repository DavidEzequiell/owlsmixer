import { SKINS } from "./data/skins.js";
import {
  HALF_W, HALF_H, HALF_D, clamp,
  abletonVolToDb, dbToAbletonVol,
  volToZLog, zToVolLog,
  freqToY, yToFreq, formatFreq, getApparentVolumeLevel,
} from "./engine/psychoacoustics.js";
import { ROLES } from "./data/roles.js";

export {
  HALF_W, HALF_H, HALF_D, clamp,
  abletonVolToDb, dbToAbletonVol,
  freqToY, yToFreq, formatFreq, getApparentVolumeLevel,
};

export const panToX = (pan) => clamp(pan, -1, 1) * HALF_W;
export const xToPan = (x) => clamp(x / HALF_W, -1, 1);

// Modo Gibson: Escala Logarítmica Real en dB (-36 dB .. +6 dB)
export const volToZ = (vol) => volToZLog(vol);
export const zToVol = (z) => zToVolLog(z);

// Modo Espacial: Z = Send A Reverb (+4 seco .. -4 húmedo)
export const sendToZ = (send) => HALF_D - clamp(send, 0, 1) * (HALF_D * 2);
export const zToSend = (z) => clamp((HALF_D - z) / (HALF_D * 2), 0, 1);

export function formatVolume(v, unit = "db") {
  if (unit === "pct") return `${Math.round(clamp(v, 0, 1) * 100)}%`;
  const db = abletonVolToDb(v);
  if (!Number.isFinite(db) || db <= -69.5) return "-∞ dB";
  return `${db > 0.05 ? "+" : ""}${db.toFixed(1)} dB`;
}

export function formatPan(pan) {
  if (Math.abs(pan) < 0.01) return "C";
  return pan < 0 ? `${Math.round(-pan * 50)}L` : `${Math.round(pan * 50)}R`;
}
export function getTrackBaseY(track) {
  const mp = track?.measuredProfile;
  if (mp && typeof mp.baseY === "number" && Number.isFinite(mp.baseY)) {
    return clamp(mp.baseY, -HALF_H + 0.3, HALF_H - 0.3);
  }
  return ROLES[track?.role]?.defaultY ?? 0;
}
export const APP_VERSION = "0.0.96";

const SETTINGS_KEY = "owls3d_settings_v3";
const SESSIONS_INDEX_KEY = "owls3d_sessions_index_v1";
const SESSION_PREFIX = "owls3d_session_v1_";
const MAX_SAVED_SESSIONS = 15;

const DEFAULT_SETTINGS = {
  volUnit: "db",
  zMode: "gibson",
  showReverbCubes: true,
  showVolLevels: true,
  showFreqBands: true,
  showFloorShadows: true,
  showDropLines: true,
  showTrackIcons: true,    // Iconos de instrumento en el 3D
  showTrackNames: true,    // Nombres de pista en texto en el 3D
  autoFadeSilent: false,   // Atenuar/ocultar pistas sin señal durante Play
  hideEmptyTracks: true,   // Ocultar pistas vacías (sin clips, sin In, sin señal)
  presetRelativeVol: false,// Aplicar presets conservando volumen promedio actual
  macroContextGhosts: true,// Mostrar otros Stems como fantasmas durante Drill-Down
  colorTemplate: "art_of_mixing",
  customRoleColors: {},    // Colores personalizados por rol
  showEqTips: true,
  freqSizing: true,
  showCollisions: true,    // Detector Solar Eclipse en 3D
  lufsTarget: "indie",     // streaming | indie | heavy | acoustic
  autoSize: true,          // Crest Factor + corte <300Hz en EQ
  graphicsQuality: "balanced",
  skin: "gibson_dark",
  audioInputDeviceId: "",
  audioFileMonitorMute: false,
};

function loadSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
    const merged = { ...DEFAULT_SETTINGS, ...raw };
    if (!SKINS[merged.skin]) merged.skin = "gibson_dark";
    if (!["performance", "balanced", "ultra"].includes(merged.graphicsQuality)) {
      merged.graphicsQuality = "balanced";
    }
    return merged;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

// Hash FNV-1a 32-bit para huella determinista de sesión
function hashStr(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

function normalizeTrackSigName(name) {
  return String(name || "").trim().toLowerCase();
}

function jaccardSimilarity(listA, listB) {
  const setA = new Set(listA);
  const setB = new Set(listB);
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const item of setA) {
    if (setB.has(item)) inter++;
  }
  return inter / (setA.size + setB.size - inter);
}

class Store extends EventTarget {
  constructor() {
    super();
    this.tracks = [];
    this.virtualGroups = [];
    this.collapsedGroups = new Set();
    this.ignoredCollisions = new Set();
    this.selectedIds = new Set();
    this.isPlaying = false;
    this.showBuses = true;
    this.settings = loadSettings();

    this.reverbReturns = [];
    this.selectedReverbIndex = 0;
    this.reverbInfo = {
      connected: false,
      returnIndex: 0,
      returnLetter: "A",
      returnName: "Return A",
      deviceName: "Sin Return A",
      adapterName: null,
      decay: 0.45,
      predelay: 0.2,
      decayParam: null,
      predelayParam: null,
    };

    this.viewMode = "mix"; // "mix" | "macro" | "eq"
    this.lastSpatialViewMode = "mix"; // "mix" | "macro"
    this.expandedMacroId = null; // null | "bus:<trackId>" | "vg:<vGroupId>"
    this.isAbRefActive = false;
    this.abRefSavedState = null;

    // Telemetría Master & Análisis Psicoacústico
    // Telemetría Master & Análisis Psicoacústico
    this.masterStats = {
      connected: false,
      shortTermLufs: -Infinity,
      peakDb: -Infinity,
      clipping: false,
    };

    this.masterMono = {
      connected: false,
      active: false,
      deviceName: null,
    };
    this.audioReal = {
      status: "disconnected", // "disconnected" | "connecting" | "connected" | "silent" | "error"
      sourceType: null,       // null | "device" | "file"
      deviceId: "",
      deviceLabel: "",
      fileName: "",
      filePlaying: false,
      sampleRate: 48000,
      errorMessage: "",
      lastSignalAt: 0,
      metrics: {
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
        bands: [],
        dominantBands: [],
        spectrumLog: [],
      },
    };
    this.refProfile = null;
    this.autoScanState = {
      active: false,
      index: 0,
      total: 0,
      currentTrackId: null,
      currentTrackName: "",
      progress: 0,
      scannedCount: 0,
      silentCount: 0,
    };
    this.mixAnalysis = {
      occupancyPct: 0,
      lowEndPct: 0,
      densityZone: "Sparse",
      densityClass: "zone-sparse",
      activeCount: 0,
      collisions: [],
      lowEndStereoWarnings: [],
      phaseWarnings: [],
      unexpectedSubWarnings: [],
      clippingWarnings: [],
      spectralBalance: { low: 0, lowMid: 0, highMid: 0, high: 0 },
    };

    this.undoStack = [];
    this.redoStack = [];
    this.MAX_HISTORY = 40;

    // Bancos rápidos A/B/C/D y estado DRY (Bypass espacial/EQ)
    this.banks = { A: null, B: null, C: null, D: null };
    this.activeBank = null;
    this.isDryBypass = false;
    this.dryReturnSnapshot = null;
    this.flashFreeze = false;
    this.scenes = [];
    this.scenesAutoEnabled = false;
    this.syncLocators = false;
    this.currentSongBeat = 0;
    this.lastSceneRuleId = null;

    // Autoguardado por sesión
    this._restoredSessionKey = null;
    this._autosaveTimer = null;
    this.lastAutosaveAt = null;
    this.lastSessionRestored = false;

    // Se registra primero para restaurar metadata 3D/roles/bancos ANTES de que la UI y el 3D rendericen
    // Se registra primero para restaurar metadata 3D/roles/bancos ANTES de que la UI y el 3D rendericen
    this.on("tracks-loaded", () => {
      this.restoreSessionForCurrentTracks();
      this.pruneMacroState();
      if (this.isAbRefActive && !this.hasReferenceTracks()) {
        this.clearAbRefState();
      }
    });

    const autosaveEvents = [
      "history",
      "groups",
      "banks-changed",
      "scenes-changed",
      "snapshot-applied",
      "track-renamed",
    ];
    autosaveEvents.forEach((ev) => {
      this.on(ev, () => this.scheduleSessionSave());
    });

    if (typeof window !== "undefined") {
      window.addEventListener("beforeunload", () => {
        if (this._autosaveTimer) {
          clearTimeout(this._autosaveTimer);
          this._autosaveTimer = null;
          this.saveSessionNow();
        }
      });
    }
  }

  emit(eventName, detail = null) {
    this.dispatchEvent(new CustomEvent(eventName, { detail }));
  }

  on(eventName, handler) {
    const wrapped = (e) => handler(e.detail);
    this.addEventListener(eventName, wrapped);
    return () => this.removeEventListener(eventName, wrapped);
  }

  updateSettings(patch) {
    if (!patch || typeof patch !== "object") return;
    const safe = { ...patch };
    if (safe.skin && !SKINS[safe.skin]) delete safe.skin;
    this.settings = { ...this.settings, ...safe };
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
    } catch {}
    this.emit("settings", this.settings);
  }
  isAudioRealConnected() {
    const st = this.audioReal?.status;
    return st === "connected" || st === "silent";
  }

  isAudioRealLive() {
    return this.audioReal?.status === "connected";
  }

  setAudioRealState(patch) {
    if (!patch || typeof patch !== "object") return;
    this.audioReal = { ...this.audioReal, ...patch };
    this.emit("audio-real-state", this.audioReal);
  }

  setAudioRealMetrics(metrics) {
    if (!metrics || typeof metrics !== "object") return;
    this.audioReal.metrics = metrics;
    this.emit("audio-real-frame", metrics);
  }

  setRefProfile(profile) {
    if (!profile || !Array.isArray(profile.bands)) return false;
    const round2 = (n) => (Number.isFinite(n) ? Math.round(n * 100) / 100 : null);
    this.refProfile = {
      name: String(profile.name || "Referencia").trim(),
      capturedAt: profile.capturedAt || Date.now(),
      avgLufs: round2(profile.avgLufs),
      peakDb: round2(profile.peakDb),
      rmsDb: round2(profile.rmsDb),
      crestDb: round2(profile.crestDb) ?? 0,
      correlation: round2(profile.correlation) ?? 1,
      stereoWidth: round2(profile.stereoWidth) ?? 0,
      bands: profile.bands.map((b) => ({
        key: b.key,
        label: b.label,
        shortLabel: b.shortLabel,
        minHz: b.minHz,
        maxHz: b.maxHz,
        color: b.color,
        db: round2(b.db) ?? -100,
        norm: round2(b.norm) ?? 0,
        width: round2(b.width) ?? 0,
      })),
      spectrumLog: Array.isArray(profile.spectrumLog)
        ? profile.spectrumLog.map((p) => ({
            freqHz: Math.round(p.freqHz * 10) / 10,
            db: round2(p.db) ?? -100,
            norm: round2(p.norm) ?? 0,
            width: round2(p.width) ?? 0,
          }))
        : [],
    };
    this.scheduleSessionSave();
    this.emit("ref-profile-changed", this.refProfile);
    return true;
  }

  clearRefProfile() {
    if (!this.refProfile) return;
    this.refProfile = null;
    this.scheduleSessionSave();
    this.emit("ref-profile-changed", null);
  }
  setAutoScanState(patch) {
    if (!patch || typeof patch !== "object") return;
    this.autoScanState = { ...this.autoScanState, ...patch };
    this.emit("autoscan-state", this.autoScanState);
  }

  setTrackMeasuredProfile(trackId, rawProfile, { applyY = true } = {}) {
    const t = this.getTrackById(trackId);
    if (!t || !rawProfile || !Number.isFinite(rawProfile.centroidHz)) return false;

    const r2 = (n) => (Number.isFinite(n) ? Math.round(n * 100) / 100 : null);
    const centroidHz = clamp(Math.round(rawProfile.centroidHz), 25, 18000);
    const measuredY = clamp(freqToY(centroidHz), -HALF_H + 0.3, HALF_H - 0.3);
    const eqShift = Number(t._lastEqYShift) || 0;
    const baseY = clamp(measuredY - eqShift, -HALF_H + 0.3, HALF_H - 0.3);

    t.measuredProfile = {
      measuredAt: rawProfile.capturedAt || Date.now(),
      centroidHz,
      baseY: r2(baseY),
      spreadOctaves: r2(clamp(rawProfile.spreadOctaves ?? 1.2, 0.2, 4.2)),
      stereoWidth: r2(clamp(rawProfile.stereoWidth ?? 0, 0, 1.5)),
      correlation: r2(clamp(rawProfile.correlation ?? 1, -1, 1)),
      crestDb: r2(clamp(rawProfile.crestDb ?? 10, 0, 30)),
      rmsDb: r2(rawProfile.rmsDb),
      peakDb: r2(rawProfile.peakDb),
      avgLufs: r2(rawProfile.avgLufs),
      bands: Array.isArray(rawProfile.bands)
        ? rawProfile.bands.map((b) => ({
            key: b.key,
            db: r2(b.db) ?? -100,
            rmsDb: r2(b.rmsDb) ?? r2(b.db) ?? -100,
            peakHz: Number.isFinite(b.peakHz) ? Math.round(b.peakHz) : null,
            width: r2(b.width) ?? 0,
          }))
        : [],
      dominantBands: Array.isArray(rawProfile.dominantBands)
        ? rawProfile.dominantBands.slice(0, 3).map((d) => ({
            key: d.key,
            label: d.label || d.key,
            shortLabel: d.shortLabel || String(d.key || "").slice(0, 3).toUpperCase(),
            db: r2(d.db) ?? -100,
            peakHz: Number.isFinite(d.peakHz) ? Math.round(d.peakHz) : null,
            relDb: r2(d.relDb) ?? 0,
          }))
        : [],
    };
    t._lastScanStatus = "measured";

    if (applyY && !t.locked) {
      t.y = measuredY;
    }

    this.scheduleSessionSave();
    this.emit("track-measured", t);
    this.emit("track-changed", t);
    return true;
  }

  clearTrackMeasuredProfile(trackId, { resetY = false } = {}) {
    const t = this.getTrackById(trackId);
    if (!t) return false;
    t.measuredProfile = null;
    t._lastScanStatus = null;
    if (resetY && !t.locked) {
      t.y = ROLES[t.role]?.defaultY ?? 0;
    }
    this.scheduleSessionSave();
    this.emit("track-measured", t);
    this.emit("track-changed", t);
    this.emit("request-mix-analysis");
    return true;
  }   
  // Limpia el estado efímero de sesión (al cambiar Demo ↔ Live o cambiar de proyecto)
  // Limpia el estado efímero de sesión (al cambiar Demo ↔ Live o cambiar de proyecto)
  resetSessionState() {
    clearTimeout(this._autosaveTimer);
    this._autosaveTimer = null;
    this.undoStack = [];
    this.redoStack = [];
    this.banks = { A: null, B: null, C: null, D: null };
    this.activeBank = null;
    this.isDryBypass = false;
    this.dryReturnSnapshot = null;
    this.virtualGroups = [];
    this.collapsedGroups.clear();
    this.ignoredCollisions.clear();
    this.selectedIds.clear();
    this.expandedMacroId = null;
    this.isAbRefActive = false;
    this.abRefSavedState = null;
    this.refProfile = null;
    this.scenes = [];
    this.scenesAutoEnabled = false;
    this.syncLocators = false;
    this.lastSceneRuleId = null;
    this._restoredSessionKey = null;
    this.lastAutosaveAt = null;
    this.lastSessionRestored = false;
    this.masterMono = { connected: false, active: false, deviceName: null };
    this.emit("master-mono-changed", this.masterMono);
    this.emit("history");
    this.emit("banks-changed");
    this.emit("scenes-changed");
    this.emit("selection");
    this.emit("macro-changed", this.expandedMacroId);
    this.emit("ab-ref-changed", false);
    this.emit("ref-profile-changed", null);
    
  }

  pruneInvalidSelection() {
    const validIds = new Set(this.tracks.map((t) => t.id));
    let changed = false;
    for (const id of Array.from(this.selectedIds)) {
      if (!validIds.has(id)) {
        this.selectedIds.delete(id);
        changed = true;
      }
    }
    this.pruneMacroState();
    if (changed) this.emit("selection");
  }

  collisionPairKey(idA, idB) {
    return [String(idA), String(idB)].sort().join("|");
  }

  ignoreCollision(idA, idB) {
    this.ignoredCollisions.add(this.collisionPairKey(idA, idB));
    this.scheduleSessionSave();
    this.emit("request-mix-analysis");
  }

  clearIgnoredCollisions() {
    this.ignoredCollisions.clear();
    this.scheduleSessionSave();
    this.emit("request-mix-analysis");
  }

  getTrackById(id) {
    return this.tracks.find((t) => t.id === String(id)) || null;
  }

  getSelectedTracks() {
    return this.tracks.filter((t) => this.selectedIds.has(t.id));
  }

  setSelection(ids) {
    this.selectedIds = new Set(ids.map(String));
    this.emit("selection");
  }

  setViewMode(mode) {
    const next = mode === "eq" ? "eq" : mode === "macro" ? "macro" : "mix";
    if (this.viewMode === next) return;
    const prev = this.viewMode;
    this.viewMode = next;
    if (next === "mix" || next === "macro") {
      this.lastSpatialViewMode = next;
    }
    if (next === "mix" && prev === "macro" && this.expandedMacroId !== null) {
      this.expandedMacroId = null;
      this.emit("macro-changed", null);
    }
    this.emit("view-mode", next);
  }

  toggleInSelection(id) {
    const sid = String(id);
    if (this.selectedIds.has(sid)) this.selectedIds.delete(sid);
    else this.selectedIds.add(sid);
    this.emit("selection");
  }

  // =========================================================================
  // MODO MACRO (BUSES & STEMS) + DRILL-DOWN + A/B REF
  // =========================================================================
  getTrackAbletonBusId(track) {
    if (!track) return null;
    const raw = track.groupId ?? track.parentGroupId ?? track.parentId ?? null;
    if (raw === null || raw === undefined || raw === "") return null;
    const gid = String(raw);
    if (gid === String(track.id)) return null;
    return this.tracks.some((t) => t.isGroup && String(t.id) === gid) ? gid : null;
  }

  _isTrackVisiblyHidden(t) {
    return Boolean(t.hidden || (this.settings.hideEmptyTracks && (t.isEmpty || t._isEmptyHidden)));
  }

  getMacroNodes() {
    const nodes = [];
    const collapsedTrackIds = new Set();

    // 1. Buses reales de Ableton (isGroup)
    const busTracks = this.tracks.filter((t) => t.isGroup);
    for (const bus of busTracks) {
      const childTracks = this.tracks.filter(
        (t) => !t.isGroup && !t.isReference && this.getTrackAbletonBusId(t) === String(bus.id)
      );
      childTracks.forEach((c) => collapsedTrackIds.add(String(c.id)));

      if (this._isTrackVisiblyHidden(bus) && childTracks.every((c) => this._isTrackVisiblyHidden(c))) {
        continue;
      }

      const activeChildren = childTracks.filter((c) => !this._isTrackVisiblyHidden(c));
      const count = activeChildren.length > 0 ? activeChildren.length : childTracks.length;

      nodes.push({
        macroId: `bus:${bus.id}`,
        kind: "bus",
        id: String(bus.id),
        name: bus.name,
        colorHex: bus.colorHex || "#60a5fa",
        role: bus.role || "bus",
        busTrack: bus,
        vGroup: null,
        childTracks,
        activeChildCount: count,
        pan: Number(bus.pan) || 0,
        vol: Number.isFinite(Number(bus.vol)) ? Number(bus.vol) : 0.85,
        sendA: Number(bus.sendA) || 0,
        y: Number(bus.y) || 0,
        shape: bus.shape || "sphere",
        sizeScale: clamp((Number(bus.sizeScale) || 1) * (1 + Math.min(0.45, Math.max(0, count - 1) * 0.06)), 0.75, 2.4),
        meter: Math.max(Number(bus.meter) || 0, Number(bus.meterL) || 0, Number(bus.meterR) || 0),
        mute: Boolean(bus.mute),
        solo: Boolean(bus.solo),
        locked: Boolean(bus.locked),
      });
    }

    // 2. Grupos Virtuales de Owls (síntesis ponderada por volumen)
    for (const vg of this.virtualGroups) {
      const childTracks = this.tracks.filter(
        (t) => !t.isGroup && !t.isReference && t.vGroupId === vg.id
      );
      childTracks.forEach((c) => collapsedTrackIds.add(String(c.id)));
      if (childTracks.length === 0) continue;

      const activeChildren = childTracks.filter((c) => !this._isTrackVisiblyHidden(c));
      const pool = activeChildren.length > 0 ? activeChildren : childTracks;

      let wSum = 0;
      let panSum = 0;
      let ySum = 0;
      let volSum = 0;
      let sendSum = 0;
      let sizeSum = 0;
      let maxMeter = 0;

      for (const ch of pool) {
        const w = Math.max(0.05, Number(ch.vol) || 0.05);
        wSum += w;
        panSum += (Number(ch.pan) || 0) * w;
        ySum += (Number(ch.y) || 0) * w;
        volSum += Number(ch.vol) || 0;
        sendSum += (Number(ch.sendA) || 0) * w;
        sizeSum += Number(ch.sizeScale) || 1;
        const m = Math.max(Number(ch.meter) || 0, Number(ch.meterL) || 0, Number(ch.meterR) || 0);
        if (m > maxMeter) maxMeter = m;
      }

      const avgSize = pool.length > 0 ? sizeSum / pool.length : 1;
      nodes.push({
        macroId: `vg:${vg.id}`,
        kind: "vgroup",
        id: String(vg.id),
        name: vg.name,
        colorHex: vg.color || "#38bdf8",
        role: pool[0]?.role || "synth",
        busTrack: null,
        vGroup: vg,
        childTracks,
        activeChildCount: pool.length,
        pan: wSum > 0 ? clamp(panSum / wSum, -1, 1) : 0,
        vol: pool.length > 0 ? clamp(volSum / pool.length, 0, 1) : 0.85,
        sendA: wSum > 0 ? clamp(sendSum / wSum, 0, 1) : 0,
        y: wSum > 0 ? clamp(ySum / wSum, -HALF_H + 0.25, HALF_H - 0.25) : 0,
        shape: "sphere",
        sizeScale: clamp(avgSize * (1 + Math.min(0.45, Math.max(0, pool.length - 1) * 0.07)), 0.7, 2.4),
        meter: maxMeter,
        mute: pool.length > 0 && pool.every((c) => Boolean(c.mute)),
        solo: pool.length > 0 && pool.every((c) => Boolean(c.solo)),
        someSolo: pool.some((c) => Boolean(c.solo)),
        locked: pool.length > 0 && pool.every((c) => Boolean(c.locked)),
      });
    }

    // 3. Pistas sueltas (sin Bus ni Grupo Virtual) + Pista(s) REF siempre diferenciadas
    const looseTracks = this.tracks.filter((t) => {
      if (t.isGroup) return false;
      if (t.isReference) return !t.hidden;
      if (collapsedTrackIds.has(String(t.id))) return false;
      return !this._isTrackVisiblyHidden(t);
    });

    return { nodes, looseTracks, collapsedTrackIds };
  }

  getMacroNodeById(macroId) {
    if (!macroId) return null;
    return this.getMacroNodes().nodes.find((n) => n.macroId === String(macroId)) || null;
  }

  getMacroChildTrackIds(macroId) {
    const node = this.getMacroNodeById(macroId);
    if (!node) return new Set();
    return new Set(node.childTracks.map((t) => String(t.id)));
  }

  enterMacroBus(macroId) {
    const node = this.getMacroNodeById(macroId);
    if (!node) return false;
    this.expandedMacroId = node.macroId;
    if (this.viewMode !== "macro") {
      this.viewMode = "macro";
      this.lastSpatialViewMode = "macro";
      this.emit("view-mode", "macro");
    }
    this.emit("macro-changed", this.expandedMacroId);
    return true;
  }

  exitMacroDrillDown() {
    if (this.expandedMacroId === null) return false;
    this.expandedMacroId = null;
    this.emit("macro-changed", null);
    return true;
  }

  pruneMacroState() {
    if (!this.expandedMacroId) return;
    if (!this.getMacroNodeById(this.expandedMacroId)) {
      this.expandedMacroId = null;
      this.emit("macro-changed", null);
    }
  }

  hasReferenceTracks() {
    return this.tracks.some((t) => Boolean(t.isReference) && !t.isGroup);
  }

  clearAbRefState() {
    if (!this.isAbRefActive && !this.abRefSavedState) return;
    this.isAbRefActive = false;
    this.abRefSavedState = null;
    this.emit("ab-ref-changed", false);
  }

  toggleAbRefState() {
    if (!this.isAbRefActive) {
      const refs = this.tracks.filter((t) => Boolean(t.isReference) && !t.isGroup);
      if (refs.length === 0) return { active: false, changes: [] };

      this.abRefSavedState = this.tracks.map((t) => ({
        id: String(t.id),
        solo: Boolean(t.solo),
        mute: Boolean(t.mute),
      }));

      const changes = [];
      for (const t of this.tracks) {
        const isRef = Boolean(t.isReference) && !t.isGroup;
        const nextSolo = isRef;
        const nextMute = isRef ? false : Boolean(t.mute);
        if (Boolean(t.solo) !== nextSolo || Boolean(t.mute) !== nextMute) {
          t.solo = nextSolo;
          t.mute = nextMute;
          changes.push({ trackId: t.id, solo: nextSolo, mute: nextMute });
        }
      }

      this.isAbRefActive = true;
      this.emit("ab-ref-changed", true);
      this.emit("tracks");
      return { active: true, changes };
    }

    const savedMap = new Map((this.abRefSavedState || []).map((s) => [String(s.id), s]));
    const changes = [];
    for (const t of this.tracks) {
      const prev = savedMap.get(String(t.id));
      const nextSolo = prev ? Boolean(prev.solo) : false;
      const nextMute = prev ? Boolean(prev.mute) : Boolean(t.mute);
      if (Boolean(t.solo) !== nextSolo || Boolean(t.mute) !== nextMute) {
        t.solo = nextSolo;
        t.mute = nextMute;
        changes.push({ trackId: t.id, solo: nextSolo, mute: nextMute });
      }
    }

    this.isAbRefActive = false;
    this.abRefSavedState = null;
    this.emit("ab-ref-changed", false);
    this.emit("tracks");
    return { active: false, changes };
  }
  setTrackReference(trackId, val, recordHistory = true) {
    const t = this.getTrackById(trackId);
    if (!t || t.isGroup) return false;
    const next = Boolean(val);
    if (Boolean(t.isReference) === next) return false;
    if (recordHistory) this.pushHistory(this.captureSnapshot());
    t.isReference = next;
    this.scheduleSessionSave();
    this.emit("track-changed", t);
    this.emit("groups");
    this.emit("request-mix-analysis");
    return true;
  }

  cloneSnapshot(snap, { compact = false } = {}) {
    if (!snap || !Array.isArray(snap.tracks)) return null;
    return {
      reverb: snap.reverb
        ? {
            decay: Number.isFinite(Number(snap.reverb.decay)) ? clamp(Number(snap.reverb.decay), 0, 1) : 0.45,
            predelay: Number.isFinite(Number(snap.reverb.predelay)) ? clamp(Number(snap.reverb.predelay), 0, 1) : 0.2,
          }
        : null,
      virtualGroups: Array.isArray(snap.virtualGroups)
        ? snap.virtualGroups
            .filter((g) => g && g.id)
            .map((g) => ({
              id: String(g.id),
              name: String(g.name || "Grupo").trim(),
              color: String(g.color || "#38bdf8"),
            }))
        : [],
      tracks: snap.tracks
        .filter((t) => t && typeof t === "object")
        .map((t) => ({
          id: t.id != null ? String(t.id) : "",
          index: typeof t.index === "number" && Number.isFinite(t.index) ? t.index : undefined,
          isGroup: Boolean(t.isGroup),
          name: String(t.name || ""),
          colorHex: typeof t.colorHex === "string" ? t.colorHex : "#3b82f6",
          pan: Number.isFinite(Number(t.pan)) ? clamp(Number(t.pan), -1, 1) : 0,
          vol: Number.isFinite(Number(t.vol)) ? clamp(Number(t.vol), 0, 1) : 0.85,
          sendA: Number.isFinite(Number(t.sendA)) ? clamp(Number(t.sendA), 0, 1) : 0,
          y: Number.isFinite(Number(t.y)) ? clamp(Number(t.y), -HALF_H + 0.25, HALF_H - 0.25) : 0,
          mute: Boolean(t.mute),
          solo: Boolean(t.solo),
          role: t.role && ROLES[t.role] ? t.role : "other",
          shape: t.shape === "oblong" ? "oblong" : "sphere",
          sizeScale: Number.isFinite(Number(t.sizeScale)) ? clamp(Number(t.sizeScale), 0.4, 2.4) : 1.0,
          hidden: Boolean(t.hidden),
          locked: Boolean(t.locked),
          isReference: !t.isGroup && Boolean(t.isReference),
          vGroupId: !t.isGroup && t.vGroupId ? String(t.vGroupId) : null,
          measuredProfile:
            !compact && t.measuredProfile && Number.isFinite(t.measuredProfile.centroidHz)
              ? JSON.parse(JSON.stringify(t.measuredProfile))
              : null,
          eqBands: Array.isArray(t.eqBands)
            ? t.eqBands.map((b, idx) => ({
                bandNum: Number.isFinite(Number(b?.bandNum)) ? Number(b.bandNum) : idx + 1,
                on: Boolean(b?.on),
                type: Number.isFinite(Number(b?.type)) ? Math.round(clamp(Number(b.type), 0, 7)) : 3,
                freqHz: Number.isFinite(Number(b?.freqHz)) ? clamp(Number(b.freqHz), 10, 22000) : 1000,
                gainDb: Number.isFinite(Number(b?.gainDb)) ? clamp(Number(b.gainDb), -18, 18) : 0,
                q: Number.isFinite(Number(b?.q)) ? clamp(Number(b.q), 0, 1) : 0.38,
              }))
            : null,
        })),
    };
  }

  sanitizeScenes(rawScenes) {
    if (!Array.isArray(rawScenes)) return [];
    return rawScenes
      .filter((s) => s && typeof s === "object")
      .map((s, idx) => {
        const beat = Math.max(0, Math.round((Number(s.beat) || 0) * 4) / 4);
        const bar = Math.floor(beat / 4) + 1;
        const bank = ["A", "B", "C", "D"].includes(s.bank) ? s.bank : "A";
        return {
          id: String(s.id || `sc_${Date.now().toString(36)}_${idx}`),
          beat,
          bar,
          bank,
          label: String(s.label || `Compás ${bar}`).trim() || `Compás ${bar}`,
        };
      })
      .sort((a, b) => a.beat - b.beat);
  }

  setScenes(nextScenes) {
    this.scenes = this.sanitizeScenes(nextScenes);
    this.lastSceneRuleId = null;
    this.emit("scenes-changed");
  }

  captureSnapshot() {
    return {
      reverb: { decay: this.reverbInfo.decay, predelay: this.reverbInfo.predelay },
      virtualGroups: this.virtualGroups.map((g) => ({ ...g })),
      tracks: this.tracks.map((t) => ({
        id: t.id,
        index: t.index,
        isGroup: Boolean(t.isGroup),
        name: t.name,
        colorHex: t.colorHex,
        pan: t.pan,
        vol: t.vol,
        sendA: t.sendA,
        y: t.y,
        mute: t.mute,
        solo: t.solo,
        role: t.role,
        shape: t.shape,
        sizeScale: t.sizeScale ?? 1.0,
        hidden: t.hidden,
        locked: t.locked,
        isReference: Boolean(t.isReference),
        vGroupId: t.vGroupId,
        measuredProfile: t.measuredProfile ? JSON.parse(JSON.stringify(t.measuredProfile)) : null,
        eqBands: t.eq?.bound
          ? t.eq.bands.map((b) => ({
              bandNum: b.bandNum,
              on: b.on,
              type: b.type,
              freqHz: b.freqHz,
              gainDb: b.gainDb,
              q: b.q,
            }))
          : null,
      })),
    };
  }

  toggleFlashFreeze() {
    this.flashFreeze = !this.flashFreeze;
    this.emit("flash-changed", this.flashFreeze);
  }

  pushHistory(beforeSnapshot) {
    if (!beforeSnapshot) return;
    this.undoStack.push(beforeSnapshot);
    if (this.undoStack.length > this.MAX_HISTORY) this.undoStack.shift();
    this.redoStack = [];
    this.emit("history");
  }

  canUndo() { return this.undoStack.length > 0; }
  canRedo() { return this.redoStack.length > 0; }

  popUndo() {
    if (!this.canUndo()) return null;
    this.redoStack.push(this.captureSnapshot());
    const snap = this.undoStack.pop();
    this.emit("history");
    return snap;
  }

  popRedo() {
    if (!this.canRedo()) return null;
    this.undoStack.push(this.captureSnapshot());
    const snap = this.redoStack.pop();
    this.emit("history");
    return snap;
  }

  createVirtualGroup(name) {
    const palette = ["#f472b6", "#38bdf8", "#a78bfa", "#34d399", "#fbbf24", "#fb7185"];
    const vg = {
      id: "vg_" + Date.now().toString(36),
      name: name.trim(),
      color: palette[this.virtualGroups.length % palette.length],
    };
    this.virtualGroups.push(vg);
    this.emit("groups");
    return vg;
  }

  renameVirtualGroup(vGroupId, newName) {
    const clean = String(newName || "").trim();
    const vg = this.virtualGroups.find((g) => g.id === String(vGroupId));
    if (!vg || !clean || clean === vg.name) return false;
    const before = this.captureSnapshot();
    vg.name = clean;
    this.pushHistory(before);
    this.emit("groups");
    return true;
  }

  getAutomatedTracks(pool = this.tracks) {
    return (pool || []).filter((t) => Boolean(t?.automation?.anyActive));
  }

  assignTrackToVirtualGroup(trackId, vGroupId) {
    const t = this.getTrackById(trackId);
    if (!t || t.isGroup) return;
    const before = this.captureSnapshot();
    t.vGroupId = vGroupId || null;
    this.pushHistory(before);
    this.emit("groups");
    this.emit("tracks");
  }

  toggleCollapseGroup(groupId) {
    const gid = String(groupId);
    if (this.collapsedGroups.has(gid)) this.collapsedGroups.delete(gid);
    else this.collapsedGroups.add(gid);
    this.emit("groups");
  }

  saveBank(slot) {
    if (!["A", "B", "C", "D"].includes(slot)) return;
    this.banks[slot] = this.captureSnapshot();
    this.activeBank = slot;
    this.isDryBypass = false;
    this.dryReturnSnapshot = null;
    this.emit("banks-changed");
  }

  clearBank(slot) {
    if (!["A", "B", "C", "D"].includes(slot)) return;
    this.banks[slot] = null;
    if (this.activeBank === slot) this.activeBank = null;
    this.emit("banks-changed");
  }

  buildDrySnapshot(baseSnap, { preserveAutomated = false } = {}) {
    return {
      reverb: baseSnap.reverb,
      virtualGroups: baseSnap.virtualGroups,
      tracks: baseSnap.tracks.map((t) => {
        if (t.isReference) return { ...t };
        const live = preserveAutomated ? this.getTrackById(t.id) : null;
        const auto = live?.automation || null;
        return {
          ...t,
          pan: auto?.pan ? t.pan : 0,
          vol: auto?.vol ? t.vol : 0.85, // 0.0 dB neutro de Ableton Live
          sendA: auto?.sendA ? t.sendA : 0,
          y: getTrackBaseY(t),
          shape: "sphere",
          sizeScale: 1.0,
          eqBands: Array.isArray(t.eqBands)
            ? t.eqBands.map((b) => ({ ...b, on: false }))
            : null,
        };
      }),
    };
  }

  backfillBankEq(trackItem) {
    if (!trackItem?.eq?.bound) return;
    const eqSnapshot = trackItem.eq.bands.map((b) => ({
      bandNum: b.bandNum,
      on: b.on,
      type: b.type,
      freqHz: b.freqHz,
      gainDb: b.gainDb,
      q: b.q,
    }));
    const targets = [
      ...Object.values(this.banks),
      this.dryReturnSnapshot,
      ...this.undoStack,
      ...this.redoStack,
    ];
    for (const snap of targets) {
      if (!snap || !Array.isArray(snap.tracks)) continue;
      const entry = snap.tracks.find((t) => t.id === trackItem.id);
      if (entry && entry.eqBands === null) {
        entry.eqBands = eqSnapshot.map((b) => ({ ...b }));
      }
    }
  }

  addSceneRule(beat = 0, bank = "A", label = "") {
    const cleanBeat = Math.max(0, Math.round((Number(beat) || 0) * 4) / 4);
    const bar = Math.floor(cleanBeat / 4) + 1;
    const rule = {
      id: "sc_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      beat: cleanBeat,
      bar,
      bank: ["A", "B", "C", "D"].includes(bank) ? bank : "A",
      label: (label || "").trim() || `Compás ${bar}`,
    };
    this.scenes.push(rule);
    this.scenes.sort((a, b) => a.beat - b.beat);
    this.emit("scenes-changed");
    return rule;
  }

  updateSceneRule(id, patch) {
    const r = this.scenes.find((s) => s.id === id);
    if (!r) return;
    if (typeof patch.beat === "number") {
      r.beat = Math.max(0, patch.beat);
      r.bar = Math.floor(r.beat / 4) + 1;
    }
    if (patch.bank && ["A", "B", "C", "D"].includes(patch.bank)) r.bank = patch.bank;
    if (typeof patch.label === "string") r.label = patch.label;
    this.scenes.sort((a, b) => a.beat - b.beat);
    this.emit("scenes-changed");
  }

  removeSceneRule(id) {
    this.scenes = this.scenes.filter((s) => s.id !== id);
    this.emit("scenes-changed");
  }

  getActiveSceneForBeat(beat) {
    let active = null;
    for (const r of this.scenes) {
      if (beat + 0.05 >= r.beat) active = r;
      else break;
    }
    return active;
  }

  // =========================================================================
  // AUTOGUARDADO POR SESIÓN (LocalStorage con huella + tolerancia de pistas)
  // =========================================================================
  computeSessionSignature() {
    const names = this.tracks.map((t) => `${t.isGroup ? "G" : "T"}:${normalizeTrackSigName(t.name)}`);
    const sorted = [...names].sort();
    return {
      key: "sess_" + hashStr(sorted.join("|")),
      names: sorted,
    };
  }

  _readSessionsIndex() {
    try {
      const parsed = JSON.parse(localStorage.getItem(SESSIONS_INDEX_KEY) || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  _writeSessionsIndex(index) {
    try {
      const sorted = [...index].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      const kept = sorted.slice(0, MAX_SAVED_SESSIONS);
      const dropped = sorted.slice(MAX_SAVED_SESSIONS);
      for (const old of dropped) {
        try { localStorage.removeItem(SESSION_PREFIX + old.key); } catch {}
      }
      localStorage.setItem(SESSIONS_INDEX_KEY, JSON.stringify(kept));
    } catch {}
  }

  scheduleSessionSave(delayMs = 700) {
    if (this.tracks.length === 0 || this.isDryBypass) return;
    clearTimeout(this._autosaveTimer);
    this._autosaveTimer = setTimeout(() => {
      this._autosaveTimer = null;
      this.saveSessionNow();
    }, delayMs);
  }

  _buildSerializedBanks({ compact = false } = {}) {
    const out = { A: null, B: null, C: null, D: null };
    for (const slot of ["A", "B", "C", "D"]) {
      if (this.banks[slot]?.tracks) {
        out[slot] = this.cloneSnapshot(this.banks[slot], { compact });
      }
    }
    // Mantiene actualizado el banco activo con la mezcla real más reciente
    if (this.activeBank && ["A", "B", "C", "D"].includes(this.activeBank)) {
      const liveBase = this.isDryBypass && this.dryReturnSnapshot
        ? this.dryReturnSnapshot
        : this.tracks.length > 0
          ? this.captureSnapshot()
          : null;
      if (liveBase) {
        out[this.activeBank] = this.cloneSnapshot(liveBase, { compact });
      }
    }
    return out;
  }

  saveSessionNow() {
    if (this.tracks.length === 0 || this.isDryBypass) return false;
    const { key, names } = this.computeSessionSignature();
    const now = Date.now();
    const serializedBanks = this._buildSerializedBanks({ compact: true });
    const safeActiveBank =
      this.activeBank && serializedBanks[this.activeBank] ? this.activeBank : null;

    const payload = {
      version: APP_VERSION,
      updatedAt: now,
      virtualGroups: this.virtualGroups.map((g) => ({ ...g })),
      collapsedGroups: Array.from(this.collapsedGroups),
      ignoredCollisions: Array.from(this.ignoredCollisions),
      banks: serializedBanks,
      activeBank: safeActiveBank,
      scenes: this.scenes.map((s) => ({ ...s })),
      scenesAutoEnabled: Boolean(this.scenesAutoEnabled),
      syncLocators: Boolean(this.syncLocators),
      refProfile: this.refProfile || null,
      tracksMeta: this.tracks.map((t) => ({
        id: t.id,
        name: t.name,
        isGroup: t.isGroup,
        role: t.role,
        y: t.y,
        shape: t.shape,
        sizeScale: t.sizeScale ?? 1.0,
        hidden: Boolean(t.hidden),
        locked: Boolean(t.locked),
        isReference: Boolean(t.isReference),
        vGroupId: t.vGroupId || null,
        measuredProfile: t.measuredProfile || null,
      })),
    };

    const storageKey = SESSION_PREFIX + key;
    try {
      localStorage.setItem(storageKey, JSON.stringify(payload));
    } catch {
      // Fallback si se llena localStorage: intenta recortar refProfile primero, antes que perder bancos
      try {
        const noRef = { ...payload, refProfile: null };
        localStorage.setItem(storageKey, JSON.stringify(noRef));
      } catch {
        try {
          const slim = { ...payload, refProfile: null, banks: { A: null, B: null, C: null, D: null }, activeBank: null };
          localStorage.setItem(storageKey, JSON.stringify(slim));
        } catch {
          return false;
        }
      }
    }

    const index = this._readSessionsIndex().filter((e) => e.key !== key);
    index.unshift({ key, updatedAt: now, trackNames: names });
    this._writeSessionsIndex(index);

    this._restoredSessionKey = key;
    this.lastAutosaveAt = now;
    this.emit("session-autosaved", { key, updatedAt: now });
    return true;
  }

  _applySavedSessionData(data) {
    if (!data || !Array.isArray(data.tracksMeta)) return false;

    if (Array.isArray(data.virtualGroups)) {
      this.virtualGroups = data.virtualGroups.map((g) => ({ ...g }));
    } else {
      this.virtualGroups = [];
    }
    const validVGroups = new Set(this.virtualGroups.map((g) => g.id));

    if (Array.isArray(data.collapsedGroups)) {
      this.collapsedGroups = new Set(data.collapsedGroups.map(String));
    }
    if (Array.isArray(data.ignoredCollisions)) {
      this.ignoredCollisions = new Set(data.ignoredCollisions.map(String));
    }

    const unusedMeta = [...data.tracksMeta];
    const takeMatch = (track) => {
      let idx = unusedMeta.findIndex((m) => String(m.id) === String(track.id));
      if (idx === -1) {
        const targetName = normalizeTrackSigName(track.name);
        idx = unusedMeta.findIndex(
          (m) => Boolean(m.isGroup) === Boolean(track.isGroup) && normalizeTrackSigName(m.name) === targetName
        );
      }
      if (idx === -1) return null;
      return unusedMeta.splice(idx, 1)[0];
    };

    for (const t of this.tracks) {
      const meta = takeMatch(t);
      if (!meta) continue;
      if (meta.role && ROLES[meta.role]) t.role = meta.role;
      if (typeof meta.y === "number" && Number.isFinite(meta.y)) {
        t.y = clamp(meta.y, -HALF_H + 0.25, HALF_H - 0.25);
      }
      if (meta.shape === "sphere" || meta.shape === "oblong") t.shape = meta.shape;
      if (typeof meta.sizeScale === "number" && Number.isFinite(meta.sizeScale)) {
        t.sizeScale = clamp(meta.sizeScale, 0.4, 2.4);
      }
      t.hidden = Boolean(meta.hidden);
      t.locked = Boolean(meta.locked);
      t.isReference = !t.isGroup && Boolean(meta.isReference);
      t.vGroupId = !t.isGroup && meta.vGroupId && validVGroups.has(meta.vGroupId) ? meta.vGroupId : null;
      t.measuredProfile =
        meta.measuredProfile && Number.isFinite(meta.measuredProfile.centroidHz)
          ? JSON.parse(JSON.stringify(meta.measuredProfile))
          : null;
    }

    this.banks = { A: null, B: null, C: null, D: null };
    this.activeBank = null;
    if (data.banks && typeof data.banks === "object") {
      for (const slot of ["A", "B", "C", "D"]) {
        if (data.banks[slot]?.tracks) {
          this.banks[slot] = this.cloneSnapshot(data.banks[slot]);
        }
      }
      if (data.activeBank && this.banks[data.activeBank]) {
        this.activeBank = data.activeBank;
      } else {
        this.activeBank = ["A", "B", "C", "D"].find((s) => Boolean(this.banks[s])) || null;
      }
    }

    if (Array.isArray(data.scenes)) {
      this.scenes = this.sanitizeScenes(data.scenes);
      this.scenesAutoEnabled = Boolean(data.scenesAutoEnabled);
      this.syncLocators = Boolean(data.syncLocators);
      this.lastSceneRuleId = null;
    }

    if (data.refProfile && Array.isArray(data.refProfile.bands)) {
      this.refProfile = data.refProfile;
    } else {
      this.refProfile = null;
    }

    this.lastAutosaveAt = data.updatedAt || Date.now();
    this.lastSessionRestored = true;
    this.emit("ref-profile-changed", this.refProfile);
    this.emit("banks-changed");
    this.emit("scenes-changed");
    this.emit("groups");
    this.emit("session-restored", { updatedAt: this.lastAutosaveAt });
    return true;
  }

  restoreSessionForCurrentTracks() {
    if (this.tracks.length === 0) return false;
    const { key, names } = this.computeSessionSignature();

    // Evita pisar el estado vivo en memoria al hacer Rescan (↻) dentro de la misma sesión
    if (this._restoredSessionKey === key) return false;

    let raw = null;
    try {
      raw = localStorage.getItem(SESSION_PREFIX + key);
    } catch {}

    // Fallback inteligente: si agregaste/renombraste 1-2 pistas, busca sesión con >=70% coincidencia
    if (!raw && names.length >= 2) {
      const index = this._readSessionsIndex();
      let bestEntry = null;
      let bestScore = 0;
      for (const entry of index) {
        if (!Array.isArray(entry.trackNames)) continue;
        const score = jaccardSimilarity(names, entry.trackNames);
        if (score >= 0.70 && score > bestScore) {
          bestScore = score;
          bestEntry = entry;
        }
      }
      if (bestEntry) {
        try { raw = localStorage.getItem(SESSION_PREFIX + bestEntry.key); } catch {}
      }
    }

    this._restoredSessionKey = key;
    if (!raw) {
      this.lastSessionRestored = false;
      return false;
    }

    try {
      return this._applySavedSessionData(JSON.parse(raw));
    } catch (err) {
      console.warn("No se pudo restaurar autoguardado de sesión:", err);
      return false;
    }
  }

  getSavedSessionsCount() {
    return this._readSessionsIndex().length;
  }

  listSavedSessions() {
    const currentKey = this.tracks.length > 0 ? this.computeSessionSignature().key : null;
    return this._readSessionsIndex()
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .map((entry) => {
        const rawNames = Array.isArray(entry.trackNames) ? entry.trackNames : [];
        const cleanNames = rawNames
          .map((n) => String(n).replace(/^[GT]:/, ""))
          .filter(Boolean);
        return {
          key: entry.key,
          updatedAt: entry.updatedAt || 0,
          trackCount: cleanNames.length,
          previewNames: cleanNames.slice(0, 4).join(", ") + (cleanNames.length > 4 ? "…" : ""),
          isCurrent: Boolean(currentKey && entry.key === currentKey),
        };
      });
  }

  loadSavedSessionByKey(key) {
    if (!key || this.tracks.length === 0) return false;
    let raw = null;
    try {
      raw = localStorage.getItem(SESSION_PREFIX + key);
    } catch {}
    if (!raw) return false;
    try {
      const ok = this._applySavedSessionData(JSON.parse(raw));
      if (ok) {
        this.emit("groups");
        this.emit("banks-changed");
        this.emit("scenes-changed");
        this.emit("snapshot-applied");
      }
      return ok;
    } catch (err) {
      console.warn("Error aplicando sesión guardada:", err);
      return false;
    }
  }

  deleteSavedSession(key) {
    if (!key) return false;
    try {
      localStorage.removeItem(SESSION_PREFIX + key);
    } catch {}
    const nextIndex = this._readSessionsIndex().filter((e) => e.key !== key);
    this._writeSessionsIndex(nextIndex);
    if (this._restoredSessionKey === key) {
      this.lastAutosaveAt = null;
      this.lastSessionRestored = false;
    }
    this.emit("session-cleared", { scope: "single", key });
    return true;
  }

  clearCurrentSavedSession() {
    clearTimeout(this._autosaveTimer);
    this._autosaveTimer = null;
    if (this.tracks.length === 0) return false;
    const { key } = this.computeSessionSignature();
    return this.deleteSavedSession(key);
  }

  clearAllSavedSessions() {
    clearTimeout(this._autosaveTimer);
    this._autosaveTimer = null;
    const index = this._readSessionsIndex();
    for (const entry of index) {
      try {
        localStorage.removeItem(SESSION_PREFIX + entry.key);
      } catch {}
    }
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && k.startsWith(SESSION_PREFIX)) localStorage.removeItem(k);
      }
      localStorage.removeItem(SESSIONS_INDEX_KEY);
    } catch {}
    this.lastAutosaveAt = null;
    this.lastSessionRestored = false;
    this.emit("session-cleared", { scope: "all" });
    return true;
  }

  buildExportPayload() {
    const baseSnapshot =
      this.isDryBypass && this.dryReturnSnapshot
        ? this.cloneSnapshot(this.dryReturnSnapshot)
        : this.captureSnapshot();
    const banks = this._buildSerializedBanks({ compact: false });
    const activeBank = this.activeBank && banks[this.activeBank] ? this.activeBank : null;

    return {
      app: "Owls3DMixer",
      version: APP_VERSION,
      projectTitle: "Mix by OwlsMixer3D",
      exportedAt: new Date().toISOString(),
      settings: { ...this.settings },
      reverb: { decay: this.reverbInfo.decay, predelay: this.reverbInfo.predelay },
      snapshot: baseSnapshot,
      banks,
      activeBank,
      scenes: this.scenes.map((s) => ({ ...s })),
      scenesAutoEnabled: Boolean(this.scenesAutoEnabled),
      syncLocators: Boolean(this.syncLocators),
      collapsedGroups: Array.from(this.collapsedGroups),
      ignoredCollisions: Array.from(this.ignoredCollisions),
      refProfile: this.refProfile || null,
    };
  }
}

export const store = new Store();