import { demoService } from "./demoService.js";
import { audioAnalyzerService, GIBSON_BANDS, extractDominantBands } from "./audioAnalyzerService.js";
import { ROLES, autoDetectRole } from "../data/roles.js";
import { computePresetRelativeOffsetDb, resolvePresetTrackVol } from "../data/presets.js";
import { store, clamp, HALF_H, getTrackBaseY } from "../store.js";
import { computeEqYShift, computeEqLowCutScale, pickCarveBandSlot } from "../data/eqBands.js";
import {
  bindReturnReverb, findTrackEqDevice, findTrackDynamicsDevice, bindDynamicsDevice,
  bindEqDevice, createDefaultEqBands,
  paramToNorm, normToParam, EQ_FILTER_TYPES,
} from "../adapters/deviceAdapters.js";
import {
  MasterLoudnessTracker, computeCarvePlan, abletonVolToDb, dbToAbletonVol,
  formatFreq, computeTrueDepthZ, HALF_D,
} from "../engine/psychoacoustics.js";
import { findNearestAbletonColor } from "../data/colorTemplates.js";



async function loadAbletonSdk() {
  try {
    const mod = await import("../../../ableton.js");
    if (!mod?.Ableton) throw new Error("Módulo ableton.js sin export Ableton.");
    return mod.Ableton;
  } catch (err) {
    throw new Error("No se encontró el puente local AbletonJS (ableton.js). En la web o sin Live abierto podés usar el Modo Demo.");
  }
}
function normalizeAbletonColor(c) {
  if (typeof c === "number") {
    return "#" + (c & 0xffffff).toString(16).padStart(6, "0");
  }
  const str = String(c?.hex ?? c?.numberVal ?? c ?? "#3b82f6").trim();
  if (/^\d+$/.test(str)) {
    return "#" + (parseInt(str, 10) & 0xffffff).toString(16).padStart(6, "0");
  }
  const clean = str.replace(/^#+/, "");
  return /^[0-9a-f]{6}$/i.test(clean) ? "#" + clean.toLowerCase() : "#3b82f6";
}

function createThrottledSetter(fn, ms = 35) {
  let last = 0;
  let timer = null;
  return (val, immediate = false) => {
    const now = performance.now();
    clearTimeout(timer);
    if (immediate || now - last >= ms) {
      last = now;
      fn(val);
    } else {
      timer = setTimeout(() => {
        last = performance.now();
        fn(val);
      }, ms);
    }
  };
}

// Pool de concurrencia controlada para no saturar el Remote Script de AbletonJS
async function runPool(items, concurrency, fn) {
  if (!items || items.length === 0) return;
  let idx = 0;
  const workerCount = Math.min(concurrency, items.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (idx < items.length) {
      const current = idx++;
      await fn(items[current], current);
    }
  });
  await Promise.all(workers);
}

class AbletonService {
  constructor() {
    this.ableton = null;
    this.mode = "ableton"; // "ableton" | "demo"
    this.unsubs = [];
    this.reverbSetDecayLive = null;
    this.reverbSetPredelayLive = null;
    this.masterTracker = new MasterLoudnessTracker(3000);
    this.masterLeft = 0;
    this.masterRight = 0;
    this.lastMasterEmit = 0;
    this._bankBusy = false;
    this._batchQuiet = false;
    this._scanBusy = false;
    this._scanAbort = null;
    this._meterFlushTimer = null;
    this._metersDirty = false;
    this._masterMeterDirty = false;
  }

  isDemoMode() {
    return this.mode === "demo";
  }

  isBusy() {
    return Boolean(this._bankBusy || this._batchQuiet || this._scanBusy);
  }

  enterDemoMode() {
    this.clearListeners();
    clearInterval(this._playSyncTimer);
    this._playSyncTimer = null;
    store.resetSessionState();
    this.mode = "demo";
    demoService.start();
    store.emit("mode-changed", "demo");
  }

  exitDemoMode() {
    if (this.mode === "demo") {
      demoService.stop();
      store.resetSessionState();
      this.mode = "ableton";
      store.emit("mode-changed", "ableton");
    }
  }

  

  _setBusy(busy, label = "") {
    store.emit("busy-state", { busy: Boolean(busy), label });
  }

  // Pausa brevemente Live en operaciones pesadas (DRY inicial / cambios masivos de EQ)
  // para liberar el socket de meters/audio y retoma en el mismo beat con continuePlaying()
   async _withBatchAudioGuard(shouldPause, label, fn) {
    if (this.mode === "demo") {
      return await fn();
    }
    const wasPlaying = Boolean(shouldPause && store.isPlaying && this.ableton);
    this._batchQuiet = true;
    this._setBusy(true, label);
    try {
      if (wasPlaying) {
        await this.ableton.song.stopPlaying().catch(() => {});
      }
      return await fn();
    } finally {
      if (wasPlaying) {
        if (typeof this.ableton.song.continuePlaying === "function") {
          await this.ableton.song.continuePlaying().catch(() => {});
        } else {
          await this.ableton.song.startPlaying().catch(() => {});
        }
      }
      this._batchQuiet = false;
      this._setBusy(false, "");
    }
  }

   async connect({ timeoutMs = 4500 } = {}) {
    this.exitDemoMode();
    const AbletonCtor = await loadAbletonSdk();
    this.ableton = new AbletonCtor();

    await Promise.race([
      this.ableton.start(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("Tiempo de espera agotado conectando a Ableton Live (WebSocket).")), timeoutMs)
      ),
    ]);

    store.isPlaying = Boolean(await this.ableton.song.get("is_playing"));
    store.emit("playstate", store.isPlaying);

    await this.ableton.song.addListener("is_playing", (v) => {
      store.isPlaying = Boolean(v);
      if (!store.isPlaying && !this._batchQuiet) {
        this.masterTracker.reset();
        store.masterStats.shortTermLufs = -Infinity;
        store.masterStats.clipping = false;
        store.emit("master-meter");
        store.lastSceneRuleId = null;
      }
      store.emit("playstate", store.isPlaying);
    });

    try {
      await this.ableton.song.addListener("current_song_time", (beats) => {
        store.currentSongBeat = Number(beats) || 0;
        if (this._batchQuiet) return;
        const now = performance.now();
        if (now - (this._lastSongTimeEmit || 0) > 120) {
          this._lastSongTimeEmit = now;
          store.emit("song-time", store.currentSongBeat);
        }

        if (store.scenesAutoEnabled && store.isPlaying && !store.isDryBypass && !this._bankBusy) {
          const rule = store.getActiveSceneForBeat(store.currentSongBeat);
          if (rule && rule.id !== store.lastSceneRuleId && store.banks[rule.bank]) {
            store.lastSceneRuleId = rule.id;
            if (store.activeBank !== rule.bank) {
              this.applySceneBank(rule.bank);
            }
          }
        }
      });
      try {
      const uCues = await this.ableton.song.addListener("cue_points", () => {
        if (store.syncLocators && !this._cueSyncBusy) {
          this.refreshLocatorsFromLive();
        }
      });
      this.unsubs.push(uCues);
    } catch {}
    } catch (err) {
      console.warn("Listener current_song_time omitido:", err);
    }
    // Respaldo liviano para que Play/Pause nunca quede desincronizado si AbletonJS pierde un evento
    clearInterval(this._playSyncTimer);
    this._playSyncTimer = setInterval(async () => {
      if (this.mode !== "ableton" || !this.ableton?.song || this._batchQuiet || this._bankBusy || this._scanBusy) {
        return;
      }
      try {
        const playing = Boolean(await this.ableton.song.get("is_playing"));
        if (playing !== store.isPlaying) {
          store.isPlaying = playing;
          store.emit("playstate", store.isPlaying);
        }
      } catch {}
    }, 1000);
  }

  _stopMeterCoalescer() {
    if (this._meterFlushTimer !== null) {
      clearInterval(this._meterFlushTimer);
      this._meterFlushTimer = null;
    }
    this._metersDirty = false;
    this._masterMeterDirty = false;
  }

  _startMeterCoalescer() {
    this._stopMeterCoalescer();
    if (this.mode !== "ableton") return;
    // Tasa fija limpia (~30 Hz) para consolidar ráfagas WebSocket de 30–60 pistas
    this._meterFlushTimer = setInterval(() => this._flushCoalescedMeters(), 33);
  }

  _flushCoalescedMeters() {
    if (this.mode !== "ableton" || this._batchQuiet || (typeof document !== "undefined" && document.hidden)) {
      return;
    }

    if (this._metersDirty) {
      this._metersDirty = false;
      let anyActivated = false;
      const tracks = store.tracks;
      for (let i = 0; i < tracks.length; i++) {
        const item = tracks[i];
        if (!item._meterDirty) continue;
        item._meterDirty = false;
        item._meterL = item._rawMeterL || 0;
        item._meterR = item._rawMeterR || 0;
        item.meter = item._meterL > item._meterR ? item._meterL : item._meterR;
        if (item.isEmpty && item.meter > 0.025) {
          item.isEmpty = false;
          anyActivated = true;
        }
      }
      if (anyActivated) store.emit("groups");
    }

    if (this._masterMeterDirty) {
      this._masterMeterDirty = false;
      this.masterTracker.pushMeter(this.masterLeft, this.masterRight);
      const now = performance.now();
      if (now - this.lastMasterEmit >= 100) {
        this.lastMasterEmit = now;
        store.masterStats.shortTermLufs = this.masterTracker.shortTermLufs;
        store.masterStats.peakDb = this.masterTracker.peakDb;
        store.masterStats.clipping = this.masterTracker.clipping;
        store.masterStats.rawMeterMax = this.masterTracker.rawMeterMax;
        store.masterStats.crestEstimateDb = this.masterTracker.crestEstimateDb;
        store.emit("master-meter");
      }
    }
  }

  clearListeners() {
    this._stopMeterCoalescer();
    const jobs = [];
    for (const u of this.unsubs) {
      try {
        if (typeof u === "function") jobs.push(Promise.resolve(u()).catch(() => {}));
      } catch {}
    }
    this.unsubs = [];
    for (const t of store.tracks) {
      if (Array.isArray(t._ableton?.eqUnsubs)) {
        for (const u of t._ableton.eqUnsubs) {
          try {
            if (typeof u === "function") jobs.push(Promise.resolve(u()).catch(() => {}));
          } catch {}
        }
        t._ableton.eqUnsubs = [];
      }
    }
    return Promise.allSettled(jobs);
  }

  async scanAll() {
    if (this.mode === "demo") {
      demoService.loadDemoSession();
      return;
    }
    this.clearListeners();
    const prevById = new Map(store.tracks.map((t) => [t.id, t]));
    const tracks = await this.ableton.song.get("tracks");
    const nextTracks = [];

    for (let i = 0; i < tracks.length; i++) {
      const t = tracks[i];
      const id = String(t.raw.id);
      const name = t.raw.name || `Track ${i + 1}`;
      const colorHex = normalizeAbletonColor(t.raw.color);

      let isGroup = false;
      let isGrouped = false;
      try {
        [isGroup, isGrouped] = await Promise.all([
          t.get("is_foldable").then(Boolean).catch(() => false),
          t.get("is_grouped").then(Boolean).catch(() => false),
        ]);
      } catch {}

      let groupId = null;
      if (isGrouped) {
        try {
          const gt = await t.get("group_track");
          groupId = gt?.raw?.id ?? gt?.id ?? null;
        } catch {}
      }

      let mixer, volParam, panParam, sends, sendAParam;
      try {
        mixer = await t.get("mixer_device");
        [volParam, panParam, sends] = await Promise.all([
          mixer.get("volume"),
          mixer.get("panning"),
          mixer.get("sends"),
        ]);
        sendAParam = sends && sends.length > 0 ? sends[0] : null;
      } catch {
        continue;
      }

      const readClipRanges = async () => {
        if (isGroup) return [];
        try {
          const clips = await t.get("arrangement_clips");
          if (!Array.isArray(clips) || clips.length === 0) return [];
          const ranges = await Promise.all(
            clips.map(async (c) => {
              const start = typeof c.raw?.start_time === "number"
                ? c.raw.start_time
                : Number(await c.get("start_time").catch(() => NaN));
              const end = typeof c.raw?.end_time === "number"
                ? c.raw.end_time
                : Number(await c.get("end_time").catch(() => NaN));
              const isMuted = typeof c.raw?.muted === "boolean"
                ? c.raw.muted
                : Boolean(await c.get("muted").catch(() => false));
              if (Number.isFinite(start) && Number.isFinite(end) && end > start && !isMuted) {
                return { start, end };
              }
              return null;
            })
          );
          return ranges.filter(Boolean);
        } catch {
          return [];
        }
      };

      const readPlayingSlot = async () => {
        if (isGroup) return -1;
        try {
          const idx = await t.get("playing_slot_index");
          return typeof idx === "number" ? idx : -1;
        } catch {
          return -1;
        }
      };

      const readMonitoringState = async () => {
        if (isGroup) return 1;
        try {
          const st = await t.get("current_monitoring_state");
          return typeof st === "number" ? st : 1;
        } catch {
          return 1;
        }
      };

      const readArm = async () => {
        if (isGroup) return false;
        try {
          return Boolean(await t.get("arm"));
        } catch {
          return false;
        }
      };

      const readHasSessionClip = async () => {
        if (isGroup) return false;
        try {
          const slots = await t.get("clip_slots");
          if (!Array.isArray(slots) || slots.length === 0) return false;
          for (const s of slots) {
            if (s.raw?.has_clip) return true;
          }
          const flags = await Promise.all(
            slots.slice(0, 16).map((s) => s.get("has_clip").then(Boolean).catch(() => false))
          );
          return flags.some(Boolean);
        } catch {
          return false;
        }
      };

      const devices = await t.get("devices").catch(() => []);
      const [
        vol, pan, sendA, mute, solo, eqMeta, dynMeta,
        clipRanges, playingSlotIndex, monitoringState, armed, hasSessionClip,
      ] = await Promise.all([
        volParam.get("value"),
        panParam.get("value"),
        sendAParam ? sendAParam.get("value") : Promise.resolve(0),
        t.get("mute").then(Boolean),
        t.get("solo").then(Boolean),
        findTrackEqDevice(t, devices),
        findTrackDynamicsDevice(t, devices),
        readClipRanges(),
        readPlayingSlot(),
        readMonitoringState(),
        readArm(),
        readHasSessionClip(),
      ]);

      const prev = prevById.get(id);
      const role = prev ? prev.role : autoDetectRole(name, isGroup);
      const roleCfg = ROLES[role] || ROLES.other;

      const hasAudioOutput = t.raw.has_audio_output !== false;
      const hasClips =
        (Array.isArray(clipRanges) && clipRanges.length > 0) ||
        Boolean(hasSessionClip) ||
        (playingSlotIndex ?? -1) >= 0;
      const isLiveInput = monitoringState === 0 || (monitoringState === 1 && Boolean(armed));
      const isEmpty = !isGroup && (!hasAudioOutput || (!hasClips && !isLiveInput));

      const item = {
        id,
        index: i,
        name,
        colorHex,
        isGroup,
        isGrouped,
        groupId: groupId !== null ? String(groupId) : null,
        vGroupId: prev?.vGroupId || null,
        role,
        shape: prev?.shape || roleCfg.shape || "sphere",
        sizeScale: prev?.sizeScale ?? 1.0,
        pan,
        vol,
        sendA,
        y: prev ? prev.y : roleCfg.defaultY,
        mute,
        solo,
        hidden: prev?.hidden || false,
        locked: prev?.locked || false,
        isReference: Boolean(prev?.isReference),
        measuredProfile: prev?.measuredProfile ? { ...prev.measuredProfile } : null,
        _lastScanStatus: prev?._lastScanStatus || null,
        meter: 0,
        smoothMeter: 0,
        peakEnv: 0,
        rmsEnv: 0,
        crestScale: 1.0,
        _eqLowCutScale: prev?._eqLowCutScale ?? 1.0,
        _lastEqYShift: prev?._lastEqYShift ?? 0,
        _airEqManaged: prev?._airEqManaged ?? false,
        eqCuts: Array.isArray(prev?.eqCuts) ? [...prev.eqCuts] : [],
        _lastCarve: null,
        hasAudioOutput,
        hasSessionClip,
        isEmpty,
        clipRanges,
        playingSlotIndex,
        monitoringState,
        armed,
        isDragging: false,
        eq: {
          hasDevice: Boolean(eqMeta),
          bound: false,
          loading: false,
          deviceName: eqMeta?.deviceName || null,
          adapterName: eqMeta?.adapter?.label || null,
          bands: createDefaultEqBands(8),
          needsConfigure: false,
        },
        dynamics: {
          hasDevice: Boolean(dynMeta),
          deviceName: dynMeta?.deviceName || null,
          adapterName: dynMeta?.adapterName || null,
          hasSidechain: Boolean(dynMeta?.hasSidechain),
          canDuck: Boolean(dynMeta?.canDuck),
          duckSteps: 0,
        },
        _ableton: {
          track: t,
          volParam,
          panParam,
          sendAParam,
          eqDevice: eqMeta?.device || null,
          eqAdapter: eqMeta?.adapter || null,
          eqBinding: null,
          eqBandSetters: [],
          eqUnsubs: [],
          dynDevice: dynMeta?.device || null,
          dynAdapter: dynMeta?.adapter || null,
          dynBinding: null,
          setPanLive: createThrottledSetter((v) => panParam.set("value", clamp(v, -1, 1))),
          setVolLive: createThrottledSetter((v) => volParam.set("value", clamp(v, 0, 1))),
          setSendALive: createThrottledSetter((v) => sendAParam && sendAParam.set("value", clamp(v, 0, 1))),
        },
      };

      nextTracks.push(item);

      try {
        const listenerJobs = [
          panParam.addListener("value", (v) => {
            if (!this._batchQuiet && !item.isDragging && performance.now() >= (item._mixWriteUntil || 0)) {
              item.pan = v;
              store.emit("track-changed", item);
            }
          }),
          volParam.addListener("value", (v) => {
            if (!this._batchQuiet && !item.isDragging && performance.now() >= (item._mixWriteUntil || 0)) {
              item.vol = v;
              store.emit("track-changed", item);
            }
          }),
          t.addListener("mute", (v) => {
            if (this._batchQuiet) return;
            item.mute = Boolean(v);
            store.emit("mute-solo");
          }),
          t.addListener("solo", (v) => {
            if (this._batchQuiet) return;
            item.solo = Boolean(v);
            store.emit("mute-solo");
          }),
          t.addListener("name", (v) => {
            if (v && v !== item.name) { item.name = v; store.emit("track-renamed", item); }
          }),
          t.addListener("color", (c) => {
            if (this._batchQuiet || performance.now() < (item._colorWriteUntil || 0)) return;
            const hex = normalizeAbletonColor(c);
            if (hex !== item.colorHex.toLowerCase()) {
              item.colorHex = hex;
              store.emit("track-color-changed", item);
            }
          }),
        ];

        if (sendAParam) {
          listenerJobs.push(
            sendAParam.addListener("value", (v) => {
              if (!this._batchQuiet && !item.isDragging && performance.now() >= (item._mixWriteUntil || 0)) {
                item.sendA = v;
                store.emit("track-changed", item);
              }
            })
          );
        }

        if (t.raw.has_audio_output !== false) {
          item._meterL = 0;
          item._meterR = 0;
          item._rawMeterL = 0;
          item._rawMeterR = 0;
          item._meterDirty = false;
          listenerJobs.push(
            t.addListener("output_meter_left", (lvl) => {
              if (this._batchQuiet) return;
              item._rawMeterL = lvl || 0;
              item._meterDirty = true;
              this._metersDirty = true;
            }),
            t.addListener("output_meter_right", (lvl) => {
              if (this._batchQuiet) return;
              item._rawMeterR = lvl || 0;
              item._meterDirty = true;
              this._metersDirty = true;
            })
          );
        }

        if (!isGroup) {
          listenerJobs.push(
            t.addListener("playing_slot_index", (idx) => {
              item.playingSlotIndex = typeof idx === "number" ? idx : -1;
              if (item.isEmpty && item.playingSlotIndex >= 0) {
                item.isEmpty = false;
                store.emit("groups");
              }
            }).catch(() => () => {}),
            t.addListener("current_monitoring_state", (st) => {
              item.monitoringState = typeof st === "number" ? st : 1;
              if (item.isEmpty && item.monitoringState === 0) {
                item.isEmpty = false;
                store.emit("groups");
              }
            }).catch(() => () => {}),
            t.addListener("arm", (v) => {
              item.armed = Boolean(v);
              if (item.isEmpty && item.armed) {
                item.isEmpty = false;
                store.emit("groups");
              }
            }).catch(() => () => {})
          );
        }

        const unsubs = await Promise.all(listenerJobs);
        this.unsubs.push(...unsubs);
      } catch (err) {
        console.warn("Listener omitido en", name, err);
      }
    }

    const prevNames = Array.from(prevById.values()).map((t) => `${t.isGroup ? "G" : "T"}:${(t.name || "").trim().toLowerCase()}`);
    const nextNames = nextTracks.map((t) => `${t.isGroup ? "G" : "T"}:${(t.name || "").trim().toLowerCase()}`);
    if (prevNames.length >= 2 && nextNames.length >= 2) {
      const prevSet = new Set(prevNames);
      const overlap = nextNames.filter((n) => prevSet.has(n)).length;
      const ratio = overlap / Math.max(prevSet.size, new Set(nextNames).size);
      if (ratio < 0.35) {
        store.resetSessionState();
      }
    }

    store.tracks = nextTracks;
    store.pruneInvalidSelection();
    await Promise.all([this.scanReturnAReverb(), this.bindMasterMeter()]);
    this._startMeterCoalescer();
    store.emit("tracks-loaded");
    if (Object.values(store.banks).every((b) => !b) && store.tracks.length > 0) {
      store.saveBank("A");
    }

    const selWithEq = store.getSelectedTracks().filter((sel) => sel.eq.hasDevice);
    if (selWithEq.length > 0) {
      await runPool(selWithEq, 3, (sel) => this.ensureEqBound(sel));
    }
  }
  // =========================================================================
  // VALIDACIÓN DE SESIÓN VACÍA & CREACIÓN DE PROYECTO DESDE TEMPLATE
  // =========================================================================
  async inspectSessionEmptyState() {
    if (this.mode === "demo") {
      return {
        isEmpty: true,
        mode: "demo",
        trackCount: store.tracks.length,
        defaultEmptyIndices: [],
        blockingReasons: [],
        capabilities: {
          canCreateAudio: true,
          canCreateMidi: true,
          canDeleteTrack: true,
          canCreateDevices: false,
        },
      };
    }

    if (!this.ableton?.song) {
      return {
        isEmpty: false,
        mode: "ableton",
        trackCount: 0,
        defaultEmptyIndices: [],
        blockingReasons: ["No hay conexión activa con Ableton Live."],
        capabilities: {
          canCreateAudio: false,
          canCreateMidi: false,
          canDeleteTrack: false,
          canCreateDevices: false,
        },
      };
    }

    const song = this.ableton.song;
    const tracks = await song.get("tracks").catch(() => []);
    const list = Array.isArray(tracks) ? tracks : [];
    const capabilities = {
      canCreateAudio: typeof song.createAudioTrack === "function",
      canCreateMidi: typeof song.createMidiTrack === "function",
      canDeleteTrack: typeof song.deleteTrack === "function",
      canCreateDevices: false,
    };

    if (list.length === 0) {
      return {
        isEmpty: true,
        mode: "ableton",
        trackCount: 0,
        defaultEmptyIndices: [],
        blockingReasons: [],
        capabilities,
      };
    }

    const defaultNameRe = /^((\d+\s*[- ]\s*)?(audio|midi)(\s*\d+)?|track\s*\d+)$/i;
    const blockingReasons = [];
    const defaultEmptyIndices = [];

    if (list.length > 4) {
      blockingReasons.push(`La sesión ya tiene ${list.length} pistas.`);
    }

    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      const name = (t.raw?.name || "").trim();
      const [isGroup, devices, arrClips, slots, mixer] = await Promise.all([
        t.get("is_foldable").then(Boolean).catch(() => false),
        t.get("devices").catch(() => []),
        t.get("arrangement_clips").catch(() => []),
        t.get("clip_slots").catch(() => []),
        t.get("mixer_device").catch(() => null),
      ]);

      let hasSessionClip = false;
      if (Array.isArray(slots) && slots.length > 0) {
        if (slots.some((s) => s.raw?.has_clip)) {
          hasSessionClip = true;
        } else {
          const flags = await Promise.all(
            slots.slice(0, 16).map((s) => s.get("has_clip").then(Boolean).catch(() => false))
          );
          hasSessionClip = flags.some(Boolean);
        }
      }

      let hasMixerEdits = false;
      if (mixer) {
        try {
          const [vp, pp] = await Promise.all([mixer.get("volume"), mixer.get("panning")]);
          const [v, p] = await Promise.all([vp.get("value"), pp.get("value")]);
          if (Math.abs((v ?? 0.85) - 0.85) > 0.025 || Math.abs(p ?? 0) > 0.025) {
            hasMixerEdits = true;
          }
        } catch {}
      }

      const hasDevices = Array.isArray(devices) && devices.length > 0;
      const hasArrClips = Array.isArray(arrClips) && arrClips.length > 0;
      const hasCustomName = Boolean(name && !defaultNameRe.test(name));

      const trackReasons = [];
      if (isGroup) trackReasons.push("es un Grupo");
      if (hasArrClips || hasSessionClip) trackReasons.push("tiene clips");
      if (hasDevices) trackReasons.push("tiene devices/plugins");
      if (hasCustomName) trackReasons.push("tiene nombre personalizado");
      if (hasMixerEdits) trackReasons.push("tiene ajustes de Pan/Vol");

      if (trackReasons.length > 0) {
        blockingReasons.push(`"${name || `Track ${i + 1}`}" ${trackReasons.join(", ")}.`);
      } else {
        defaultEmptyIndices.push(i);
      }
    }

    return {
      isEmpty: blockingReasons.length === 0,
      mode: "ableton",
      trackCount: list.length,
      defaultEmptyIndices,
      blockingReasons,
      capabilities,
    };
  }

  async createProjectFromTemplate(template) {
    if (!template || !Array.isArray(template.tracks) || template.tracks.length === 0) {
      return { ok: false, reason: "El template seleccionado no tiene pistas configuradas." };
    }
    if (this._bankBusy) {
      return { ok: false, reason: "Hay otra operación de sincronización en curso." };
    }

    if (this.mode === "demo") {
      demoService.createSessionFromTemplate(template);
      return {
        ok: true,
        mode: "demo",
        createdCount: template.tracks.length,
        deletedDefaultCount: 0,
        warnings: [],
        limitations: [
          "Modo Demo: pistas simuladas en memoria con EQ Eight virtual listo para probar.",
        ],
      };
    }

    const state = await this.inspectSessionEmptyState();
    if (!state.isEmpty) {
      return {
        ok: false,
        blocked: true,
        reason: "Para crear un proyecto desde template, abrí un Live Set vacío en Ableton.",
        details: state.blockingReasons,
      };
    }

    if (!state.capabilities.canCreateAudio) {
      return {
        ok: false,
        unsupported: true,
        reason: "Tu puente AbletonJS actual no expone createAudioTrack().",
      };
    }

    this._bankBusy = true;
    this._batchQuiet = true;
    this._setBusy(true, `Creando "${template.name}" en Ableton...`);
    const song = this.ableton.song;
    const warnings = [];
    let createdCount = 0;
    let deletedDefaultCount = 0;

    try {
      await this.clearListeners();
      const preTracks = await song.get("tracks").catch(() => []);
      const existingIds = new Set((preTracks || []).map((t) => String(t.raw?.id)));

      for (let i = 0; i < template.tracks.length; i++) {
        const tp = template.tracks[i];
        this._setBusy(true, `Creando pista ${i + 1}/${template.tracks.length}: ${tp.name}...`);

        let newTrack = null;
        try {
          if (tp.type === "midi" && state.capabilities.canCreateMidi) {
            newTrack = await song.createMidiTrack(-1);
          } else {
            newTrack = await song.createAudioTrack(-1);
          }
        } catch (err) {
          warnings.push(`No se pudo crear "${tp.name}": ${err?.message || "error LOM"}`);
          continue;
        }

        if (!newTrack) continue;
        createdCount++;

        await newTrack.set("name", tp.name).catch(() => {});
        if (tp.colorHex) {
          const nearest = findNearestAbletonColor(normalizeAbletonColor(tp.colorHex));
          await newTrack.set("color_index", nearest.index).catch(() =>
            newTrack.set("color", parseInt(nearest.hex.slice(1), 16)).catch(() => {})
          );
        }

        try {
          const mixer = await newTrack.get("mixer_device");
          const [volParam, panParam, sends] = await Promise.all([
            mixer.get("volume"),
            mixer.get("panning"),
            mixer.get("sends"),
          ]);
          const writes = [];
          if (panParam && typeof tp.pan === "number") {
            writes.push(panParam.set("value", clamp(tp.pan, -1, 1)).catch(() => {}));
          }
          if (volParam && typeof tp.vol === "number") {
            writes.push(volParam.set("value", clamp(tp.vol, 0, 1)).catch(() => {}));
          }
          if (sends?.[0] && typeof tp.sendA === "number") {
            writes.push(sends[0].set("value", clamp(tp.sendA, 0, 1)).catch(() => {}));
          }
          if (writes.length > 0) await Promise.all(writes);
        } catch {
          warnings.push(`Mixer parcial en "${tp.name}".`);
        }
      }

      if (createdCount === 0) {
        return {
          ok: false,
          unsupported: true,
          reason: "AbletonJS no pudo crear ninguna pista nueva en el Live Set.",
          details: warnings,
        };
      }

      // Borrar pistas vacías por defecto solo después de crear las nuevas (Live no permite 0 pistas)
      if (state.capabilities.canDeleteTrack && state.defaultEmptyIndices.length > 0) {
        const desc = [...state.defaultEmptyIndices].sort((a, b) => b - a);
        for (const idx of desc) {
          try {
            await song.deleteTrack(idx);
            deletedDefaultCount++;
          } catch {}
        }
      }

      // Si no hay Return A, intentar crearlo
      let hasReturnA = false;
      try {
        const rets = await song.get("return_tracks");
        hasReturnA = Array.isArray(rets) && rets.length > 0;
        if (!hasReturnA && typeof song.createReturnTrack === "function") {
          await song.createReturnTrack();
          hasReturnA = true;
        }
      } catch {}

      store.resetSessionState();
      await this.scanAll();

      // Asignar roles, alturas Y, formas y grupos virtuales a las pistas recién creadas
      const createdTracks = store.tracks.filter((t) => !existingIds.has(t.id));
      const vGroupByName = new Map();
      const targetPool = createdTracks.length === template.tracks.length ? createdTracks : store.tracks;

      for (let i = 0; i < template.tracks.length; i++) {
        const tp = template.tracks[i];
        const liveItem = targetPool[i];
        if (!liveItem) continue;

        const role = ROLES[tp.role] ? tp.role : "other";
        const roleCfg = ROLES[role];
        liveItem.role = role;
        liveItem.shape = tp.shape || roleCfg.shape || "sphere";
        liveItem.y = typeof tp.y === "number" ? tp.y : roleCfg.defaultY;
        liveItem.isReference = false;

        if (tp.vGroupName) {
          const key = tp.vGroupName.trim().toLowerCase();
          if (!vGroupByName.has(key)) {
            vGroupByName.set(key, store.createVirtualGroup(tp.vGroupName.trim()).id);
          }
          liveItem.vGroupId = vGroupByName.get(key);
        }
      }

      if (template.lufsTarget) {
        store.updateSettings({ lufsTarget: template.lufsTarget });
      }
      if (template.reverb && store.reverbInfo.connected) {
        this.setReverbDecay(template.reverb.decay ?? 0.45, true);
        this.setReverbPredelay(template.reverb.predelay ?? 0.2, true);
      }

      store.saveBank("A");
      store.saveSessionNow();

      let unhidEmpty = false;
      if (store.settings.hideEmptyTracks) {
        store.updateSettings({ hideEmptyTracks: false });
        unhidEmpty = true;
      }
      store.emit("groups");
      store.emit("snapshot-applied");
      store.emit("banks-changed");

      const limitations = [
        "AbletonJS (Live Object Model) no permite insertar plugins nativos ni VST automáticamente: agregá EQ Eight / Pro-Q 3 en las pistas que quieras ecualizar desde 3D y una Reverb en Return A.",
      ];
      if (unhidEmpty) {
        limitations.push('Se desactivó "Ocultar pistas vacías" para que veas las pistas nuevas en el 3D antes de grabar clips.');
      }

      if (!state.capabilities.canDeleteTrack && state.defaultEmptyIndices.length > 0) {
        limitations.push("Eliminá manualmente las pistas vacías iniciales si quedaron en el Live Set.");
      }

      return {
        ok: true,
        mode: "ableton",
        createdCount,
        deletedDefaultCount,
        hasReturnA,
        warnings,
        limitations,
      };
    } finally {
      this._batchQuiet = false;
      this._bankBusy = false;
      this._setBusy(false, "");
    }
  }

  // =========================================================================
  // EQ EIGHT / EQ ADAPTER (Carga y suscripción On-Demand paralela por pista)
  // =========================================================================
  async ensureEqBound(item, { silent = false } = {}) {
    if (!item || !item._ableton?.track) return false;
    if (item.eq.bound) return true;
    if (item._eqBindPromise) return item._eqBindPromise;

    item.eq.loading = true;
    item._eqBindPromise = (async () => {
      try {
        if (!item._ableton.eqDevice) {
          const eqMeta = await findTrackEqDevice(item._ableton.track);
          if (!eqMeta) {
            item.eq.hasDevice = false;
            return false;
          }
          item._ableton.eqDevice = eqMeta.device;
          item._ableton.eqAdapter = eqMeta.adapter;
          item.eq.hasDevice = true;
          item.eq.deviceName = eqMeta.deviceName;
          item.eq.adapterName = eqMeta.adapter.label;
        }

        const binding = await bindEqDevice(item._ableton.eqDevice, item._ableton.eqAdapter);
        if (!binding) return false;

        if (binding.controllableCount === 0) {
          item.eq.bound = false;
          item.eq.needsConfigure = true;
          store.emit("eq-changed", item);
          return false;
        }
        item.eq.needsConfigure = false;

        item._ableton.eqBinding = binding;
        item._ableton.eqBandSetters = new Array(binding.bands.length);

        const safeSet = async (param, val) => {
          try { await param.set("value", val); } catch (e) { console.warn("EQ set error:", e); }
        };

        // Leer todas las bandas del adapter en paralelo
        const rawBands = await Promise.all(
          binding.bands.map((bp, i) => {
            const bandState = item.eq.bands[i];
            const defaults = binding.adapter.getBandDefaults?.(i);
            if (defaults) {
              bandState.type = defaults.type;
              bandState.freqHz = defaults.freqHz;
            }
            return Promise.all([
              bp.onParam ? bp.onParam.get("value") : 0,
              bp.enabledParam ? bp.enabledParam.get("value") : 1,
              bp.typeParam ? bp.typeParam.get("value") : null,
              bp.freqParam ? bp.freqParam.get("value") : null,
              bp.gainParam ? bp.gainParam.get("value") : 0,
              bp.qParam ? bp.qParam.get("value") : 0.38,
            ]);
          })
        );

        const attachJobs = [];
        for (let i = 0; i < binding.bands.length; i++) {
          const bp = binding.bands[i];
          const bandState = item.eq.bands[i];
          const [rawOn, rawEnabled, rawType, rawFreq, rawGain, rawQ] = rawBands[i];

          const rawToGainDb = (val) =>
            typeof binding.adapter.gainParamToDb === "function"
              ? binding.adapter.gainParamToDb(bp.gainParam, val)
              : Number(val) || 0;
          const dbToRawGain = (dbVal) =>
            typeof binding.adapter.dbToGainParam === "function"
              ? binding.adapter.dbToGainParam(bp.gainParam, dbVal)
              : clamp(dbVal, bp.gainParam?._bounds?.min ?? -15, bp.gainParam?._bounds?.max ?? 15);
          const rawToEqType = (val) =>
            typeof binding.adapter.typeParamToEqType === "function"
              ? binding.adapter.typeParamToEqType(bp.typeParam, val)
              : Math.round(Number(val) ?? bandState.type);

          bandState._rawOn = Boolean(rawOn >= 0.5);
          bandState._rawEnabled = !bp.enabledParam || Boolean(rawEnabled >= 0.5);
          bandState.on = bandState._rawOn && bandState._rawEnabled;
          if (bp.typeParam && rawType !== null) bandState.type = rawToEqType(rawType);
          if (bp.freqParam && rawFreq !== null) {
            bandState.freqHz = binding.adapter.normToFreq(paramToNorm(bp.freqParam, rawFreq));
          }
          bandState.gainDb = bp.gainParam ? rawToGainDb(rawGain) : 0;
          bandState.q = bp.qParam ? paramToNorm(bp.qParam, rawQ) : 0.38;

          item._ableton.eqBandSetters[i] = {
            setFreq: bp.freqParam
              ? createThrottledSetter((hz) => {
                  const n = binding.adapter.freqToNorm(hz);
                  safeSet(bp.freqParam, normToParam(bp.freqParam, n));
                })
              : null,
            setGain: bp.gainParam
              ? createThrottledSetter((db) => safeSet(bp.gainParam, dbToRawGain(db)))
              : null,
            setQ: bp.qParam
              ? createThrottledSetter((q01) => safeSet(bp.qParam, normToParam(bp.qParam, q01)))
              : null,
          };

          const queueAttach = (param, onVal) => {
            if (!param) return;
            attachJobs.push(
              param
                .addListener("value", (v) => {
                  if (this._batchQuiet || performance.now() < bandState._localWriteUntil) return;
                  onVal(v);
                  this.syncEqToTrackY(item);
                  store.emit("eq-changed", item);
                })
                .then((u) => item._ableton.eqUnsubs.push(u))
                .catch(() => {})
            );
          };

          queueAttach(bp.onParam, (v) => {
            bandState._rawOn = Boolean(v >= 0.5);
            bandState.on = bandState._rawOn && bandState._rawEnabled;
          });
          if (bp.enabledParam) {
            queueAttach(bp.enabledParam, (v) => {
              bandState._rawEnabled = Boolean(v >= 0.5);
              bandState.on = bandState._rawOn && bandState._rawEnabled;
            });
          }
          queueAttach(bp.typeParam, (v) => { bandState.type = rawToEqType(v); });
          queueAttach(bp.freqParam, (v) => {
            bandState.freqHz = binding.adapter.normToFreq(paramToNorm(bp.freqParam, v));
          });
          queueAttach(bp.gainParam, (v) => { bandState.gainDb = rawToGainDb(v); });
          queueAttach(bp.qParam, (v) => { bandState.q = paramToNorm(bp.qParam, v); });
        }

        // En carga silenciosa (import JSON / DRY / presets) no saturamos AbletonJS con cientos de listeners de EQ
        if (!silent && attachJobs.length > 0) {
          await Promise.all(attachJobs);
          item.eq._listenersAttached = true;
        }

        item.eq.bound = true;
        store.backfillBankEq(item);
        if (!silent) {
          this.syncEqToTrackY(item);
          store.emit("eq-changed", item);
        } else {
          const baseY = getTrackBaseY(item);
          item._eqLowCutScale = computeEqLowCutScale(item.eq.bands, { baseY });
          item.eqCuts = item.eq.bands
            .filter((b) => b.on && b.gainDb < -0.5 && b.type >= 2 && b.type <= 5)
            .map((b) => ({ freqHz: b.freqHz, gainDb: b.gainDb }));
          item._lastEqYShift = computeEqYShift(item.eq.bands, {
            excludeBandIndex: item._airEqManaged ? 7 : -1,
            baseY,
          });
        }
        return true;
      } catch (err) {
        console.warn("No se pudo bindear EQ en", item.name, err);
        return false;
      } finally {
        item.eq.loading = false;
        item._eqBindPromise = null;
      }
    })();

    return item._eqBindPromise;
  }

  async setEqBand(item, bandIndex, patch, { immediate = false, recordHistory = false, force = false } = {}) {
    if (!item || (item.locked && !force)) return;
    if (!item.eq.bound) {
      const ok = await this.ensureEqBound(item);
      if (!ok) return;
    }

    const adapter = item._ableton.eqBinding?.adapter;
    const bp = item._ableton.eqBinding?.bands?.[bandIndex];
    const setters = item._ableton.eqBandSetters?.[bandIndex];
    const band = item.eq.bands?.[bandIndex];
    if (!bp || !band) return;

    if (recordHistory) store.pushHistory(store.captureSnapshot());

    band._localWriteUntil = performance.now() + (force ? 950 : 380);

    const writes = [];
    if (typeof patch.on === "boolean") {
      band.on = patch.on;
      if (patch.on) {
        band._rawOn = true;
        band._rawEnabled = true;
        if (bp.onParam) writes.push(bp.onParam.set("value", 1).catch(() => {}));
        if (bp.enabledParam) writes.push(bp.enabledParam.set("value", 1).catch(() => {}));
      } else if (bp.enabledParam) {
        band._rawEnabled = false;
        writes.push(bp.enabledParam.set("value", 0).catch(() => {}));
      } else {
        band._rawOn = false;
        if (bp.onParam) writes.push(bp.onParam.set("value", 0).catch(() => {}));
      }
    }
    if (typeof patch.type === "number") {
      band.type = Math.round(clamp(patch.type, 0, 7));
      if (bp.typeParam) {
        const targetType = typeof adapter?.eqTypeToTypeParam === "function"
          ? adapter.eqTypeToTypeParam(bp.typeParam, band.type)
          : band.type;
        writes.push(bp.typeParam.set("value", targetType).catch(() => {}));
      }
    }
    if (typeof patch.freqHz === "number") {
      const maxHz = adapter?.maxFreq || 22000;
      band.freqHz = clamp(patch.freqHz, 10, maxHz);
      if (immediate && bp.freqParam) {
        const n = adapter.freqToNorm(band.freqHz);
        writes.push(bp.freqParam.set("value", normToParam(bp.freqParam, n)).catch(() => {}));
      } else {
        setters?.setFreq?.(band.freqHz, false);
      }
    }
    if (typeof patch.gainDb === "number") {
      band.gainDb = clamp(patch.gainDb, -18, 18);
      if (immediate && bp.gainParam) {
        const targetVal = typeof adapter?.dbToGainParam === "function"
          ? adapter.dbToGainParam(bp.gainParam, band.gainDb)
          : clamp(band.gainDb, bp.gainParam._bounds?.min ?? -15, bp.gainParam._bounds?.max ?? 15);
        writes.push(bp.gainParam.set("value", targetVal).catch(() => {}));
      } else {
        setters?.setGain?.(band.gainDb, false);
      }
    }
    if (typeof patch.q === "number") {
      band.q = clamp(patch.q, 0, 1);
      if (immediate && bp.qParam) {
        writes.push(bp.qParam.set("value", normToParam(bp.qParam, band.q)).catch(() => {}));
      } else {
        setters?.setQ?.(band.q, false);
      }
    }

    if (writes.length > 0) await Promise.all(writes);

    if (!force) {
      this.syncEqToTrackY(item);
      store.emit("eq-changed", item);
    }
  }

  async applyEqPreset(item, bandConfigs, recordHistory = true) {
    if (!item || item.locked || !Array.isArray(bandConfigs)) return false;
    const ok = await this.ensureEqBound(item);
    if (!ok) return false;

    if (recordHistory) store.pushHistory(store.captureSnapshot());
    item._airEqManaged = false;

    await Promise.all(
      bandConfigs.map((cfg) => {
        const idx = (cfg.bandNum ?? 1) - 1;
        if (idx < 0 || idx >= 8) return Promise.resolve();
        return this.setEqBand(item, idx, cfg, { immediate: true, recordHistory: false, force: true });
      })
    );
    this.syncEqToTrackY(item);
    store.emit("eq-changed", item);
    return true;
  }

  async carveCollision(winner, loser, collision, strategy = "auto") {
    if (!winner || !loser) return { ok: false, summary: "Pistas inválidas" };
    if (loser.locked) {
      return { ok: false, summary: `${loser.name} está bloqueada` };
    }

    const plan = computeCarvePlan(winner, loser, collision);
    const fmtPan = (p) => {
      const pct = Math.round(Math.abs(p) * 50);
      if (pct <= 1) return "C";
      return `${pct}${p < 0 ? "L" : "R"}`;
    };

    // Estrategia explícita: Ducking / Compressor
    if (strategy === "duck") {
      return await this.applyDynamicsDuck(loser, winner, collision);
    }

    // Estrategia explícita: Separación estéreo (Pan / BMLD)
    if (strategy === "pan") {
      store.pushHistory(store.captureSnapshot());
      const prevPan = loser.pan ?? 0;
      let dir = Math.sign(prevPan - (winner.pan ?? 0));
      if (dir === 0) {
        if (Math.abs(prevPan) > 0.1) dir = Math.sign(prevPan);
        else dir = loser.index % 2 === 0 ? -1 : 1;
      }
      const nextPan = clamp(prevPan + dir * 0.28, -1, 1);
      if (Math.abs(nextPan - prevPan) < 0.02) {
        return {
          ok: false,
          summary: `${loser.name} ya está en el borde estéreo (${fmtPan(prevPan)})`,
        };
      }
      loser.pan = nextPan;
      loser._mixWriteUntil = performance.now() + 450;
      await loser._ableton.panParam.set("value", loser.pan).catch(() => {});
      const result = {
        ok: true,
        strategy: "pan",
        winnerId: winner.id,
        loserId: loser.id,
        summary: `Pan ${loser.name}: ${fmtPan(prevPan)} → ${fmtPan(nextPan)}`,
        hint: "Separación estéreo (BMLD) aplicada para abrir espacio.",
      };
      loser._lastCarve = { at: performance.now(), ...result };
      store.emit("track-changed", loser);
      store.emit("carve-applied", result);
      return result;
    }

    // Estrategia principal ("auto" o "eq"): recorte quirúrgico calibrado por ERB
    if (loser.eq?.hasDevice) {
      const ok = await this.ensureEqBound(loser);
      if (ok) {
        const adapterId = loser._ableton.eqAdapter?.id;
        const eqLabel = loser.eq.adapterName || "EQ";

        if (adapterId === "ableton_eq_three") {
          const bandIdx = plan.freqHz < 250 ? 0 : plan.freqHz < 2500 ? 1 : 2;
          const bandLabel = ["Low", "Mid", "High"][bandIdx];
          const cur = loser.eq.bands[bandIdx];
          const nextGain = cur?.on && cur.gainDb < -0.5
            ? clamp(cur.gainDb - 1.5, -6.5, -1.5)
            : clamp(plan.gainDb, -6.5, -1.5);

          await this.setEqBand(
            loser,
            bandIdx,
            { on: true, gainDb: nextGain },
            { immediate: true, recordHistory: true }
          );

          const result = {
            ok: true,
            strategy: "eq",
            winnerId: winner.id,
            loserId: loser.id,
            freqHz: plan.freqHz,
            gainDb: nextGain,
            summary: `${eqLabel} ${bandLabel}: ${nextGain.toFixed(1)} dB en ${loser.name}`,
            hint: nextGain <= -6.2 ? "Tope recomendado (-6.5 dB). Probá ↔ Pan o ⬇ Duck." : "",
          };
          loser._lastCarve = { at: performance.now(), ...result };
          store.emit("carve-applied", result);
          return result;
        }

        const bandIdx = pickCarveBandSlot(loser.eq.bands, plan.freqHz);
        const cur = loser.eq.bands[bandIdx];
        const sameZone = cur?.on && cur.gainDb < -0.5 && Math.abs(Math.log2(cur.freqHz / plan.freqHz)) < 0.45;
        const alreadyCapped = sameZone && cur.gainDb <= -6.2;
        const nextGain = sameZone
          ? clamp(Number((cur.gainDb - 1.5).toFixed(1)), -6.5, -1.5)
          : plan.gainDb;

        await this.setEqBand(
          loser,
          bandIdx,
          {
            on: true,
            type: EQ_FILTER_TYPES.BELL,
            freqHz: plan.freqHz,
            gainDb: nextGain,
            q: plan.q,
          },
          { immediate: true, recordHistory: true }
        );

        const result = {
          ok: true,
          strategy: "eq",
          capped: alreadyCapped,
          winnerId: winner.id,
          loserId: loser.id,
          bandNum: bandIdx + 1,
          freqHz: plan.freqHz,
          gainDb: nextGain,
          summary: `${eqLabel} B${bandIdx + 1}: ${nextGain.toFixed(1)} dB @ ${formatFreq(plan.freqHz)} en ${loser.name}`,
          hint: nextGain <= -6.2
            ? "Recorte EQ en tope seguro (-6.5 dB). Probá ↔ Separar Pan o ⬇ Duck."
            : `Espacio abierto para ${winner.name}.`,
        };
        loser._lastCarve = { at: performance.now(), ...result };
        store.emit("carve-applied", result);
        return result;
      }
    }

    // Fallback inteligente si la pista perdedora NO tiene EQ:
    // En graves (<160 Hz) NO paneamos (evita riesgo mono): usamos Compressor o volumen suave.
    if (plan.freqHz < 160) {
      if (loser.dynamics?.canDuck) {
        return await this.applyDynamicsDuck(loser, winner, collision);
      }
      store.pushHistory(store.captureSnapshot());
      const prevDb = abletonVolToDb(loser.vol);
      const nextDb = Number.isFinite(prevDb) ? prevDb - 1.5 : -18;
      loser.vol = dbToAbletonVol(nextDb);
      loser._mixWriteUntil = performance.now() + 450;
      await loser._ableton.volParam.set("value", loser.vol).catch(() => {});
      const result = {
        ok: true,
        strategy: "vol",
        winnerId: winner.id,
        loserId: loser.id,
        summary: `Sin EQ (<160 Hz) → ${loser.name}: -1.5 dB de nivel`,
        hint: "Se ajustó nivel en vez de Pan para cuidar compatibilidad mono en graves.",
      };
      loser._lastCarve = { at: performance.now(), ...result };
      store.emit("track-changed", loser);
      store.emit("carve-applied", result);
      return result;
    }

    // Si es >= 160 Hz y no tiene EQ, separamos en Pan
    return await this.carveCollision(winner, loser, collision, "pan");
  }

  async applyDynamicsDuck(loser, winner, _collision) {
    if (!loser || loser.locked) return { ok: false, summary: "Pista bloqueada" };
    if (!loser.dynamics?.hasDevice || !loser.dynamics?.canDuck) {
      return { ok: false, summary: `${loser.name} no tiene Compressor controlable` };
    }

    // Modo Demo: simula ajuste real de Threshold
    if (this.mode === "demo") {
      loser.dynamics.duckSteps = clamp((loser.dynamics.duckSteps || 0) + 1, 1, 4);
      const scNote = loser.dynamics.hasSidechain
        ? "Sidechain activo: ducking más profundo"
        : "Compresión aplicada (en Live activá Sidechain externo desde el ganador)";
      const result = {
        ok: true,
        strategy: "duck",
        winnerId: winner.id,
        loserId: loser.id,
        summary: `${loser.dynamics.adapterName} (Demo) en ${loser.name}: Threshold -3 dB (paso ${loser.dynamics.duckSteps})`,
        hint: scNote,
      };
      loser._lastCarve = { at: performance.now(), ...result };
      store.emit("track-changed", loser);
      store.emit("carve-applied", result);
      return result;
    }

    // Ableton Live real: binding on-demand del compresor
    if (!loser._ableton.dynBinding) {
      loser._ableton.dynBinding = await bindDynamicsDevice(
        loser._ableton.dynDevice,
        loser._ableton.dynAdapter
      );
    }
    const dbind = loser._ableton.dynBinding;
    if (!dbind?.thresholdParam) {
      return { ok: false, summary: `No se encontró Threshold en ${loser.dynamics.deviceName}` };
    }

    const thParam = dbind.thresholdParam;
    const min = thParam._bounds?.min ?? 0;
    const max = thParam._bounds?.max ?? 1;
    const span = max - min;
    const curVal = Number(await thParam.get("value").catch(() => min));

    // Si expone dB directos (ej. Glue Compressor: -40..0), baja 3 dB; si es 0..1 (Compressor), baja 0.08
    const step = span > 5 ? 3.0 : 0.08;
    const nextVal = clamp(curVal - step, min, max);
    await thParam.set("value", nextVal).catch(() => {});

    // Chequear estado actual de Sidechain si el adapter lo expone
    if (dbind.sidechainParam) {
      try {
        const scVal = await dbind.sidechainParam.get("value");
        loser.dynamics.hasSidechain = Boolean(scVal >= 0.5);
      } catch {}
    }

    loser.dynamics.duckSteps = clamp((loser.dynamics.duckSteps || 0) + 1, 1, 4);
    const deltaLabel = span > 5 ? `-3.0 dB` : `-${Math.round((curVal - nextVal) * 100)}%`;
    const scHint = loser.dynamics.hasSidechain
      ? `Sidechain activo en ${loser.name}: ducking profundizado.`
      : `Activá Sidechain desde "${winner.name}" en el ${loser.dynamics.adapterName} de Live para ducking dinámico.`;

    const result = {
      ok: true,
      strategy: "duck",
      winnerId: winner.id,
      loserId: loser.id,
      summary: `${loser.dynamics.adapterName} en ${loser.name}: Threshold ${deltaLabel}`,
      hint: scHint,
    };
    loser._lastCarve = { at: performance.now(), ...result };
    store.emit("track-changed", loser);
    store.emit("carve-applied", result);
    return result;
  }

  syncEqToTrackY(item) {
    if (!item?.eq?.bound) return;
    const baseY = getTrackBaseY(item);
    item._eqLowCutScale = computeEqLowCutScale(item.eq.bands, { baseY });
    item.eqCuts = item.eq.bands
      .filter((b) => b.on && b.gainDb < -0.5 && b.type >= 2 && b.type <= 5)
      .map((b) => ({ freqHz: b.freqHz, gainDb: b.gainDb }));

    const nextShift = computeEqYShift(item.eq.bands, {
      excludeBandIndex: item._airEqManaged ? 7 : -1,
      baseY,
    });
    const prevShift = item._lastEqYShift || 0;

    if (item.isDragging || performance.now() < (item._yTiltLockUntil || 0)) {
      item._lastEqYShift = nextShift;
      return;
    }

    if (Math.abs(nextShift - prevShift) > 0.005) {
      item.y = clamp(item.y - prevShift + nextShift, -HALF_H + 0.3, HALF_H - 0.3);
      item._lastEqYShift = nextShift;
    }
    store.emit("track-changed", item);
  }

  // Eje Y -> Tilt EQ tonal real en Ableton (EQ Eight/Pro-Q Bandas 6+7, o EQ Three Low+High)
  async applyYAxisTiltEq(item, { immediate = false } = {}) {
    if (!item || item.locked || !item.eq?.hasDevice) return false;
    item._yTiltLockUntil = performance.now() + (immediate ? 850 : 500);

    if (!item.eq.bound) {
      const ok = await this.ensureEqBound(item);
      if (!ok) return false;
    }

    const baseY = getTrackBaseY(item);
    const deltaY = item.y - baseY;
    let tiltDb = Math.round(clamp(deltaY * 3.0, -7.5, 7.5) * 10) / 10;
    if (Math.abs(tiltDb) < 0.25) tiltDb = 0;

    // Soporte nativo para Ableton EQ Three (Banda 0 = Low, Banda 2 = High)
    if (item._ableton.eqAdapter?.id === "ableton_eq_three") {
      const clampedEq3 = clamp(tiltDb, -6, 6);
      await Promise.all([
        this.setEqBand(item, 0, { on: true, gainDb: -clampedEq3 }, { immediate, recordHistory: false }),
        this.setEqBand(item, 2, { on: true, gainDb: clampedEq3 }, { immediate, recordHistory: false }),
      ]);
      return true;
    }

    const bLow = item.eq.bands[5];
    const bHigh = item.eq.bands[6];
    if (!bLow || !bHigh) return false;

    const lowPatch = { gainDb: -tiltDb };
    if (!bLow.on) lowPatch.on = true;
    if (bLow.type !== EQ_FILTER_TYPES.LOW_SHELF) lowPatch.type = EQ_FILTER_TYPES.LOW_SHELF;
    if (Math.abs((bLow.freqHz || 0) - 220) > 12) lowPatch.freqHz = 220;
    if (Math.abs((bLow.q || 0) - 0.38) > 0.05) lowPatch.q = 0.38;

    const highPatch = { gainDb: tiltDb };
    if (!bHigh.on) highPatch.on = true;
    if (bHigh.type !== EQ_FILTER_TYPES.HIGH_SHELF) highPatch.type = EQ_FILTER_TYPES.HIGH_SHELF;
    if (Math.abs((bHigh.freqHz || 0) - 3500) > 80) highPatch.freqHz = 3500;
    if (Math.abs((bHigh.q || 0) - 0.38) > 0.05) highPatch.q = 0.38;

    await Promise.all([
      this.setEqBand(item, 5, lowPatch, { immediate, recordHistory: false }),
      this.setEqBand(item, 6, highPatch, { immediate, recordHistory: false }),
    ]);
    return true;
  }

  // =========================================================================
  // MASTER METER & RETURN A REVERB
  // =========================================================================
  async bindMasterMeter() {
    try {
      const master = await this.ableton.song.get("master_track");
      if (!master) return;
      this.masterTracker.reset();
      store.masterStats.connected = true;

      const [uL, uR] = await Promise.all([
        master.addListener("output_meter_left", (v) => {
          if (this._batchQuiet) return;
          this.masterLeft = v || 0;
          this._masterMeterDirty = true;
        }),
        master.addListener("output_meter_right", (v) => {
          if (this._batchQuiet) return;
          this.masterRight = v || 0;
          this._masterMeterDirty = true;
        }),
      ]);
      this.unsubs.push(uL, uR);
    } catch (err) {
      store.masterStats.connected = false;
      console.warn("No se pudo suscribir al Master Meter:", err);
    }
  }

  async scanReturnAReverb() {
    return await this.scanReturnReverbs();
  }

  async scanReturnReverbs() {
    try {
      const returns = await this.ableton.song.get("return_tracks");
      const list = Array.isArray(returns) ? returns : [];
      const scanned = [];

      for (let idx = 0; idx < list.length; idx++) {
        const retTrack = list[idx];
        const letter = String.fromCharCode(65 + idx);
        const retName = (retTrack.raw?.name || "").trim() || `Return ${letter}`;
        const bound = await bindReturnReverb(retTrack);

        if (!bound) {
          scanned.push({
            index: idx,
            letter,
            name: retName,
            connected: false,
            deviceName: `Sin Reverb en ${letter}`,
            adapterName: null,
            decay: 0.45,
            predelay: 0.2,
            decayParam: null,
            predelayParam: null,
          });
          continue;
        }

        const [rawDecay, rawPre] = await Promise.all([
          bound.decayParam ? bound.decayParam.get("value") : 0.45,
          bound.predelayParam ? bound.predelayParam.get("value") : 0.2,
        ]);

        const entry = {
          index: idx,
          letter,
          name: retName,
          connected: true,
          deviceName: bound.deviceName,
          adapterName: bound.adapterName,
          decay: bound.decayParam ? paramToNorm(bound.decayParam, rawDecay) : 0.45,
          predelay: bound.predelayParam ? paramToNorm(bound.predelayParam, rawPre) : 0.2,
          decayParam: bound.decayParam,
          predelayParam: bound.predelayParam,
        };
        scanned.push(entry);

        if (bound.decayParam) {
          const uD = await bound.decayParam.addListener("value", (v) => {
            if (this._batchQuiet) return;
            entry.decay = paramToNorm(bound.decayParam, v);
            if (store.selectedReverbIndex === idx) {
              store.reverbInfo.decay = entry.decay;
              store.emit("reverb-changed");
            }
          });
          this.unsubs.push(uD);
        }
        if (bound.predelayParam) {
          const uP = await bound.predelayParam.addListener("value", (v) => {
            if (this._batchQuiet) return;
            entry.predelay = paramToNorm(bound.predelayParam, v);
            if (store.selectedReverbIndex === idx) {
              store.reverbInfo.predelay = entry.predelay;
              store.emit("reverb-changed");
            }
          });
          this.unsubs.push(uP);
        }
      }

      store.reverbReturns = scanned;
      let targetIdx = store.selectedReverbIndex || 0;
      if (!scanned[targetIdx] || (!scanned[targetIdx].connected && scanned.some((r) => r.connected))) {
        const firstConn = scanned.findIndex((r) => r.connected);
        targetIdx = firstConn >= 0 ? firstConn : 0;
      }
      this.selectReverbReturn(targetIdx);
    } catch (err) {
      console.warn("No se pudieron leer Return Tracks:", err);
    }
  }

  selectReverbReturn(idx = 0) {
    const list = store.reverbReturns || [];
    const entry = list[idx] || list[0];
    if (!entry) {
      store.selectedReverbIndex = 0;
      store.reverbInfo = {
        connected: false,
        returnIndex: 0,
        returnLetter: "A",
        returnName: "Return A",
        deviceName: "Sin Returns",
        adapterName: null,
        decay: 0.45,
        predelay: 0.2,
        decayParam: null,
        predelayParam: null,
      };
      this.reverbSetDecayLive = null;
      this.reverbSetPredelayLive = null;
      store.emit("reverb-changed");
      return;
    }

    store.selectedReverbIndex = entry.index;
    store.reverbInfo = {
      connected: entry.connected,
      returnIndex: entry.index,
      returnLetter: entry.letter,
      returnName: entry.name,
      deviceName: entry.deviceName,
      adapterName: entry.adapterName,
      decay: entry.decay,
      predelay: entry.predelay,
      decayParam: entry.decayParam,
      predelayParam: entry.predelayParam,
    };

    if (this.mode === "demo") {
      this.reverbSetDecayLive = (n) => { entry.decay = n; };
      this.reverbSetPredelayLive = (n) => { entry.predelay = n; };
    } else {
      this.reverbSetDecayLive = entry.decayParam
        ? createThrottledSetter((n) => {
            entry.decay = n;
            entry.decayParam.set("value", normToParam(entry.decayParam, n));
          })
        : null;
      this.reverbSetPredelayLive = entry.predelayParam
        ? createThrottledSetter((n) => {
            entry.predelay = n;
            entry.predelayParam.set("value", normToParam(entry.predelayParam, n));
          })
        : null;
    }

    store.emit("reverb-changed");
  }

  setReverbDecay(norm01, immediate = false) {
    const val = clamp(norm01, 0, 1);
    store.reverbInfo.decay = val;
    const cur = store.reverbReturns?.[store.selectedReverbIndex];
    if (cur) cur.decay = val;
    if (this.reverbSetDecayLive) this.reverbSetDecayLive(val, immediate);
    store.emit("reverb-changed");
  }

  setReverbPredelay(norm01, immediate = false) {
    const val = clamp(norm01, 0, 1);
    store.reverbInfo.predelay = val;
    const cur = store.reverbReturns?.[store.selectedReverbIndex];
    if (cur) cur.predelay = val;
    if (this.reverbSetPredelayLive) this.reverbSetPredelayLive(val, immediate);
    store.emit("reverb-changed");
  }


  async togglePlay(continueMode = false) {
    if (this.mode === "demo") {
      demoService.togglePlay();
      return;
    }
    if (!this.ableton?.song) return;
    try {
      const livePlaying = Boolean(await this.ableton.song.get("is_playing").catch(() => store.isPlaying));
      if (livePlaying) {
        await this.ableton.song.stopPlaying();
        store.isPlaying = false;
      } else if (continueMode && typeof this.ableton.song.continuePlaying === "function") {
        await this.ableton.song.continuePlaying();
        store.isPlaying = true;
      } else {
        await this.ableton.song.startPlaying();
        store.isPlaying = true;
      }
      store.emit("playstate", store.isPlaying);
    } catch (err) {
      console.error("Error en Play/Pause:", err);
    }
  }

  async renameTrack(item, newName) {
    const clean = (newName || "").trim();
    if (!clean || clean === item.name) return;
    const before = store.captureSnapshot();
    item.name = clean;
    store.pushHistory(before);
    store.emit("track-renamed", item);
    try {
      await item._ableton.track.set("name", clean);
    } catch (err) {
      console.error("No se pudo renombrar en Ableton:", err);
    }
  }

  async setTrackColor(item, hexColor, recordHistory = true) {
    const rawClean = normalizeAbletonColor(hexColor);
    const isDemo = this.mode === "demo";
    const nearest = isDemo ? { index: null, hex: rawClean } : findNearestAbletonColor(rawClean);
    const finalHex = nearest.hex.toLowerCase();

    if (finalHex === item.colorHex.toLowerCase()) return;
    if (recordHistory) store.pushHistory(store.captureSnapshot());

    item._colorWriteUntil = performance.now() + 1000;
    item.colorHex = finalHex;
    store.emit("track-color-changed", item);

    if (isDemo) return;

    try {
      await item._ableton.track.set("color_index", nearest.index);
    } catch {
      try {
        await item._ableton.track.set("color", parseInt(finalHex.slice(1), 16));
      } catch (err) {
        console.error("No se pudo cambiar color en Ableton:", err);
      }
    }
  }

  async applyColorTemplate(colorMap, { includeBuses = false } = {}) {
    if (!colorMap || this.isBusy()) return 0;
    const targets = store.tracks.filter(
      (t) => !t.locked && (includeBuses || !t.isGroup) && colorMap[t.role]
    );
    if (targets.length === 0) return 0;

    store.pushHistory(store.captureSnapshot());
    const isDemo = this.mode === "demo";
    const guardUntil = performance.now() + 1400;

    await runPool(targets, 4, async (item) => {
      const targetHex = normalizeAbletonColor(colorMap[item.role]);
      const nearest = isDemo ? { index: null, hex: targetHex } : findNearestAbletonColor(targetHex);
      const finalHex = nearest.hex.toLowerCase();
      if (finalHex === item.colorHex.toLowerCase()) return;

      item._colorWriteUntil = guardUntil;
      item.colorHex = finalHex;

      if (!isDemo) {
        try {
          await item._ableton.track.set("color_index", nearest.index);
        } catch {
          await item._ableton.track.set("color", parseInt(finalHex.slice(1), 16)).catch(() => {});
        }
      }
      store.emit("track-color-changed", item);
    });

    store.emit("snapshot-applied");
    return targets.length;
  }

  async setMute(item, val, recordHistory = true) {
    if (recordHistory) store.pushHistory(store.captureSnapshot());
    item.mute = Boolean(val);
    store.emit("mute-solo");
    await item._ableton.track.set("mute", item.mute);
  }

  async setSolo(item, val, recordHistory = true) {
    if (recordHistory) store.pushHistory(store.captureSnapshot());
    item.solo = Boolean(val);
    store.emit("mute-solo");
    await item._ableton.track.set("solo", item.solo);
  }

  // =========================================================================
  // SNAPSHOT / BANCOS / DRY / PRESETS (Concurrencia paralela + Diff mínimo)
  // =========================================================================
  async applySnapshot(snapshot, { label = "Sincronizando mezcla...", allowAudioPause = true, preserveMeta = false } = {}) {
    if (!snapshot || !Array.isArray(snapshot.tracks)) return { matched: 0, total: 0 };
    if (Array.isArray(snapshot.virtualGroups)) {
      store.virtualGroups = snapshot.virtualGroups.map((g) => ({ ...g }));
    }

    const pairs = [];
    const usedIds = new Set();
    const normName = (n) => String(n || "").trim().toLowerCase();

    const pickTrackForEntry = (s) => {
      const byId = store.getTrackById(s.id);
      if (byId && !usedIds.has(byId.id)) return byId;

      if (s.name) {
        const targetName = normName(s.name);
        const nameCandidates = store.tracks.filter(
          (t) => !usedIds.has(t.id) && normName(t.name) === targetName
        );
        if (nameCandidates.length > 0) {
          if (typeof s.index === "number") {
            nameCandidates.sort((a, b) => Math.abs(a.index - s.index) - Math.abs(b.index - s.index));
          }
          return nameCandidates[0];
        }
      }

      if (typeof s.index === "number") {
        const byIdx = store.tracks.find((t) => !usedIds.has(t.id) && t.index === s.index);
        if (byIdx) return byIdx;
      }
      return null;
    };

    let estimatedOps = 0;
    for (const s of snapshot.tracks) {
      const item = pickTrackForEntry(s);
      if (!item) continue;
      usedIds.add(item.id);
      pairs.push({ item, s });
      if (Array.isArray(s.eqBands) && item.eq?.hasDevice && !item.eq.bound) estimatedOps += 8;
      if (Math.abs((s.pan ?? item.pan) - item.pan) > 0.002) estimatedOps++;
      if (Math.abs((s.vol ?? item.vol) - item.vol) > 0.002) estimatedOps++;
      if (Math.abs((s.sendA ?? item.sendA) - item.sendA) > 0.002) estimatedOps++;
    }

    const shouldPause = allowAudioPause && estimatedOps >= 18;
    const touched = [];
    const lockUntil = performance.now() + 1200;
    const isDemo = this.mode === "demo";

    await this._withBatchAudioGuard(shouldPause, label, async () => {
      try {
        await runPool(pairs, 4, async ({ item, s }) => {
          item.isDragging = true;
          item._mixWriteUntil = lockUntil;
          item._yTiltLockUntil = lockUntil;
          touched.push(item);

          const nextPan = clamp(s.pan ?? item.pan, -1, 1);
          const nextVol = clamp(s.vol ?? item.vol, 0, 1);
          const nextSend = clamp(s.sendA ?? item.sendA, 0, 1);
          const nextMute = Boolean(s.mute ?? item.mute);
          const nextSolo = Boolean(s.solo ?? item.solo);

          // En cambios de Banco A/B/C/D o Escenas (preserveMeta = true), nunca pisar colores ni nombres
          const nameChanged = !preserveMeta && Boolean(s.name && s.name !== item.name);
          const rawNextColor = s.colorHex ? normalizeAbletonColor(s.colorHex) : item.colorHex;
          const nearestColor = isDemo ? { index: null, hex: rawNextColor } : findNearestAbletonColor(rawNextColor);
          const nextColor = nearestColor.hex.toLowerCase();
          const colorChanged = !preserveMeta && nextColor !== item.colorHex.toLowerCase();

          const panChanged = Math.abs(nextPan - item.pan) > 0.002;
          const volChanged = Math.abs(nextVol - item.vol) > 0.002;
          const sendChanged = Math.abs(nextSend - item.sendA) > 0.002;
          const muteChanged = nextMute !== item.mute;
          const soloChanged = nextSolo !== item.solo;

          item.pan = nextPan;
          item.vol = nextVol;
          item.sendA = nextSend;
          item.y = s.y ?? item.y;
          item.mute = nextMute;
          item.solo = nextSolo;
          item.role = s.role ?? item.role;
          item.shape = s.shape ?? item.shape;
          item.sizeScale = s.sizeScale ?? item.sizeScale ?? 1.0;
          item.hidden = s.hidden ?? item.hidden;
          item.locked = s.locked ?? item.locked;
          item.isReference = s.isReference ?? item.isReference;
          item.vGroupId = s.vGroupId ?? null;
          if (s.measuredProfile !== undefined) {
            item.measuredProfile = s.measuredProfile ? { ...s.measuredProfile } : null;
          }
          if (nameChanged) item.name = s.name;
          if (colorChanged) {
            item._colorWriteUntil = lockUntil;
            item.colorHex = nextColor;
          }

          const mixerWrites = [];
          if (panChanged) mixerWrites.push(item._ableton.panParam.set("value", item.pan).catch(() => {}));
          if (volChanged) mixerWrites.push(item._ableton.volParam.set("value", item.vol).catch(() => {}));
          if (sendChanged && item._ableton.sendAParam) {
            mixerWrites.push(item._ableton.sendAParam.set("value", item.sendA).catch(() => {}));
          }
          if (muteChanged) mixerWrites.push(item._ableton.track.set("mute", item.mute).catch(() => {}));
          if (soloChanged) mixerWrites.push(item._ableton.track.set("solo", item.solo).catch(() => {}));
          if (nameChanged) mixerWrites.push(item._ableton.track.set("name", item.name).catch(() => {}));
          if (colorChanged && !isDemo) {
            mixerWrites.push(
              item._ableton.track.set("color_index", nearestColor.index).catch(() =>
                item._ableton.track.set("color", parseInt(item.colorHex.slice(1), 16)).catch(() => {})
              )
            );
          }

          if (mixerWrites.length > 0) await Promise.all(mixerWrites);

          if (Array.isArray(s.eqBands) && item.eq?.hasDevice) {
            if (!item.eq.bound) await this.ensureEqBound(item, { silent: true });
            if (item.eq.bound) {
              const eqJobs = [];
              for (const cfg of s.eqBands) {
                const idx = (cfg.bandNum ?? 1) - 1;
                const cur = item.eq.bands[idx];
                if (!cur) continue;

                const wasOn = Boolean(cur.on);
                const nextOn = Boolean(cfg.on);

                if (!nextOn) {
                  if (wasOn) {
                    eqJobs.push(this.setEqBand(item, idx, { on: false }, { immediate: true, recordHistory: false, force: true }));
                  }
                } else {
                  const patch = {};
                  if (!wasOn) patch.on = true;
                  if (typeof cfg.type === "number" && cur.type !== cfg.type) patch.type = cfg.type;
                  if (typeof cfg.freqHz === "number" && Math.abs(cur.freqHz - cfg.freqHz) > 1) patch.freqHz = cfg.freqHz;
                  if (typeof cfg.gainDb === "number" && Math.abs(cur.gainDb - cfg.gainDb) > 0.05) patch.gainDb = cfg.gainDb;
                  if (typeof cfg.q === "number" && Math.abs(cur.q - cfg.q) > 0.01) patch.q = cfg.q;
                  if (Object.keys(patch).length > 0) {
                    eqJobs.push(this.setEqBand(item, idx, patch, { immediate: true, recordHistory: false, force: true }));
                  }
                }
              }

              if (eqJobs.length > 0) await Promise.all(eqJobs);
              const baseY = getTrackBaseY(item);
              item._lastEqYShift = computeEqYShift(item.eq.bands, {
                excludeBandIndex: item._airEqManaged ? 7 : -1,
                baseY,
              });
              item._eqLowCutScale = computeEqLowCutScale(item.eq.bands, { baseY });
              item.eqCuts = item.eq.bands
                .filter((b) => b.on && b.gainDb < -0.5 && b.type >= 2 && b.type <= 5)
                .map((b) => ({ freqHz: b.freqHz, gainDb: b.gainDb }));
              item.y = s.y ?? item.y;
            }
          }
        });

        if (snapshot.reverb && store.reverbInfo.connected) {
          if (typeof snapshot.reverb.decay === "number" && Math.abs(snapshot.reverb.decay - store.reverbInfo.decay) > 0.005) {
            this.setReverbDecay(snapshot.reverb.decay, true);
          }
          if (typeof snapshot.reverb.predelay === "number" && Math.abs(snapshot.reverb.predelay - store.reverbInfo.predelay) > 0.005) {
            this.setReverbPredelay(snapshot.reverb.predelay, true);
          }
        }
      } finally {
        const postGuard = performance.now() + 900;
        for (const item of touched) {
          item._mixWriteUntil = postGuard;
          item._yTiltLockUntil = postGuard;
          item.isDragging = false;
        }
      }
    });

    store.emit("snapshot-applied");
    store.emit("eq-changed");
    return { matched: pairs.length, total: snapshot.tracks.length };
  }

  async applyPreset(preset, { relativeVolume = false } = {}) {
    if (!preset || this._bankBusy) return false;
    this._bankBusy = true;

    try {
      if (preset.isDefaultDry) {
        const unbound = store.tracks.filter((t) => !t.locked && !t.isGroup && t.eq?.hasDevice && !t.eq.bound);
        if (unbound.length > 0) {
          let done = 0;
          await this._withBatchAudioGuard(true, `Preparando EQ (0/${unbound.length})...`, async () => {
            await runPool(unbound, 4, async (t) => {
              await this.ensureEqBound(t, { silent: true });
              done++;
              this._setBusy(true, `Preparando EQ (${done}/${unbound.length})...`);
            });
          });
        }

        const before = store.captureSnapshot();
        store.pushHistory(before);
        const drySnap = store.buildDrySnapshot(before);
        const mergedSnap = {
          ...drySnap,
          tracks: drySnap.tracks.map((t, idx) => {
            const orig = before.tracks[idx];
            const liveTrack = store.getTrackById(t.id);
            return liveTrack && (liveTrack.locked || liveTrack.isGroup) ? orig : t;
          }),
        };
        await this.applySnapshot(mergedSnap, { label: "Aplicando Default Dry..." });
        return true;
      }

      store.pushHistory(store.captureSnapshot());

     const targets = store.tracks.filter(
        (item) => !item.locked && !item.isGroup && !item.isReference && preset.roles?.[item.role]
      );
      const relInfo = relativeVolume
        ? computePresetRelativeOffsetDb(preset, targets)
        : { offsetDb: 0 };
      const offsetDb = relInfo.offsetDb;
      const lockUntil = performance.now() + 1000;
      const modeTag = relativeVolume ? " (relativo)" : "";

      await this._withBatchAudioGuard(targets.length >= 10, `Aplicando ${preset.name}${modeTag}...`, async () => {
        try {
          await runPool(targets, 4, async (item) => {
            const target = preset.roles[item.role];
            const nextVol = relativeVolume
              ? resolvePresetTrackVol(target.vol, offsetDb)
              : target.vol;

            item.isDragging = true;
            item._mixWriteUntil = lockUntil;

            const panChanged = Math.abs(target.pan - item.pan) > 0.002;
            const volChanged = Math.abs(nextVol - item.vol) > 0.002;
            const sendChanged = Math.abs(target.sendA - item.sendA) > 0.002;

            item.pan = target.pan;
            item.vol = nextVol;
            item.sendA = target.sendA;
            item.y = target.y;
            if (target.shape) item.shape = target.shape;

            const writes = [];
            if (panChanged) writes.push(item._ableton.panParam.set("value", item.pan).catch(() => {}));
            if (volChanged) writes.push(item._ableton.volParam.set("value", item.vol).catch(() => {}));
            if (sendChanged && item._ableton.sendAParam) {
              writes.push(item._ableton.sendAParam.set("value", item.sendA).catch(() => {}));
            }
            if (writes.length > 0) await Promise.all(writes);
          });

          if (preset.reverb && store.reverbInfo.connected) {
            this.setReverbDecay(preset.reverb.decay, true);
            this.setReverbPredelay(preset.reverb.predelay, true);
          }
        } finally {
          const postGuard = performance.now() + 800;
          for (const item of targets) {
            item._mixWriteUntil = postGuard;
            item.isDragging = false;
          }
        }
      });

      store.emit("snapshot-applied");
      return true;
    } finally {
      this._bankBusy = false;
    }
  }

  async handleBankAction(slot, forceSave = false) {
    if (!["A", "B", "C", "D"].includes(slot)) return;
    if (this._bankBusy) return;
    this._bankBusy = true;

    try {
      if (store.isDryBypass) {
        store.isDryBypass = false;
        store.dryReturnSnapshot = null;
      }

      if (forceSave || store.activeBank === slot) {
        store.saveBank(slot);
        store.emit("bank-saved-flash", slot);
        return;
      }

      // Banco vacío: guarda esta nueva versión SIN pisar el banco anterior
      if (!store.banks[slot]) {
        store.saveBank(slot);
        store.emit("bank-saved-flash", slot);
        return;
      }

      // Al alternar entre dos bancos ya cargados, conserva el último ajuste del banco actual
      if (store.activeBank && store.activeBank !== slot) {
        store.banks[store.activeBank] = store.captureSnapshot();
      }

      store.pushHistory(store.captureSnapshot());
      store.activeBank = slot;
      store.lastSceneRuleId = null;
      await this.applySnapshot(store.banks[slot], {
        label: `Cargando Banco ${slot}...`,
        preserveMeta: true,
      });
      store.emit("banks-changed");
    } finally {
      this._bankBusy = false;
    }
  }

  async toggleDryBypass() {
    if (this._bankBusy) return;
    this._bankBusy = true;
    try {
      if (store.isDryBypass) {
        const backSnap = store.dryReturnSnapshot;
        store.isDryBypass = false;
        store.dryReturnSnapshot = null;
        if (backSnap) await this.applySnapshot(backSnap, { label: "Restaurando mezcla..." });
        store.emit("banks-changed");
        return;
      }

      // Bindeo paralelo de pistas con EQ Eight antes del primer DRY (con progreso visible)
      const unbound = store.tracks.filter((t) => t.eq?.hasDevice && !t.eq.bound);
      if (unbound.length > 0) {
        let done = 0;
        await this._withBatchAudioGuard(true, `Leyendo EQ (0/${unbound.length})...`, async () => {
          await runPool(unbound, 4, async (t) => {
            await this.ensureEqBound(t, { silent: true });
            done++;
            this._setBusy(true, `Leyendo EQ (${done}/${unbound.length})...`);
          });
        });
      }

      const baseSnap = store.captureSnapshot();
      store.dryReturnSnapshot = baseSnap;
      store.isDryBypass = true;
      await this.applySnapshot(store.buildDrySnapshot(baseSnap), { label: "Activando DRY..." });
      store.emit("banks-changed");
    } finally {
      this._bankBusy = false;
    }
  }

  // Cambio limpio por Timeline (no ensucia Ctrl+Z ni corta la reproducción)
  // Cambio limpio por Timeline (no ensucia Ctrl+Z, no corta reproducción y nunca pisa colores/nombres)
  async applySceneBank(slot) {
    if (this._bankBusy || !store.banks[slot]) return;
    this._bankBusy = true;
    try {
      store.activeBank = slot;
      await this.applySnapshot(store.banks[slot], {
        label: `Escena → Banco ${slot}...`,
        allowAudioPause: false,
        preserveMeta: true,
      });
      store.emit("banks-changed");
    } finally {
      this._bankBusy = false;
    }
  }

  async _toggleLiveCueAtBeat(beat) {
    if (!this.ableton || this.mode === "demo") return false;
    const song = this.ableton.song;
    const prevTime = Number(await song.get("current_song_time").catch(() => 0)) || 0;
    try {
      await song.set("current_song_time", Math.max(0, beat));
      if (typeof song.setOrDeleteCue === "function") await song.setOrDeleteCue();
      else if (typeof song.sendCommand === "function") await song.sendCommand("set_or_delete_cue");
      return true;
    } catch (err) {
      console.warn("setOrDeleteCue no disponible:", err);
      return false;
    } finally {
      if (!store.isPlaying) {
        await song.set("current_song_time", prevTime).catch(() => {});
      }
    }
  }

  async jumpToBeat(beat) {
    const targetBeat = Math.max(0, Number(beat) || 0);
    store.lastSceneRuleId = null;
    if (this.mode === "demo") {
      demoService.jumpToBeat(targetBeat);
      return;
    }
    try {
      await this.ableton?.song?.set("current_song_time", targetBeat);
    } catch {}
  }

  async setSyncLocators(enabled) {
    store.syncLocators = Boolean(enabled);
    store.emit("scenes-changed");
    if (store.syncLocators && this.mode !== "demo") {
      await this.refreshLocatorsFromLive();
    }
  }

  async refreshLocatorsFromLive() {
    if (this.mode === "demo" || !this.ableton) return 0;
    this._cueSyncBusy = true;
    try {
      const cues = await this.ableton.song.get("cue_points");
      if (!Array.isArray(cues)) return 0;
      const prevScenes = [...(store.scenes || [])];
      const bankOrder = ["A", "B", "C", "D"];
      const sorted = [...cues].sort((a, b) => (a.raw?.time ?? 0) - (b.raw?.time ?? 0));

      store.scenes = [];
      sorted.forEach((c, idx) => {
        const beat = Number(c.raw?.time) || 0;
        const name = (c.raw?.name || "").trim() || `Sección ${idx + 1}`;
        const existing = prevScenes.find((s) => Math.abs((s.beat ?? 0) - beat) < 0.35);
        const bank = existing?.bank || bankOrder[idx % bankOrder.length];
        store.addSceneRule(beat, bank, name);
      });
      return sorted.length;
    } catch (err) {
      console.warn("No se pudieron sincronizar Locators:", err);
      return 0;
    } finally {
      this._cueSyncBusy = false;
    }
  }

  async syncSceneAddToLive(rule) {
    if (!store.syncLocators || this.mode === "demo" || !this.ableton || !rule) return;
    this._cueSyncBusy = true;
    try {
      const cues = await this.ableton.song.get("cue_points").catch(() => []);
      const existing = (cues || []).find((c) => Math.abs((c.raw?.time ?? -999) - rule.beat) < 0.3);
      if (!existing) {
        const ok = await this._toggleLiveCueAtBeat(rule.beat);
        if (!ok) return;
        const updatedCues = await this.ableton.song.get("cue_points").catch(() => []);
        const created = (updatedCues || []).find((c) => Math.abs((c.raw?.time ?? -999) - rule.beat) < 0.5);
        if (created && rule.label) await created.set("name", rule.label).catch(() => {});
      } else if (rule.label) {
        await existing.set("name", rule.label).catch(() => {});
      }
    } finally {
      this._cueSyncBusy = false;
    }
  }

  async syncSceneRenameToLive(rule) {
    if (!store.syncLocators || this.mode === "demo" || !this.ableton || !rule) return;
    this._cueSyncBusy = true;
    try {
      const cues = await this.ableton.song.get("cue_points").catch(() => []);
      const hit = (cues || []).find((c) => Math.abs((c.raw?.time ?? -999) - rule.beat) < 0.5);
      if (hit) await hit.set("name", rule.label).catch(() => {});
    } finally {
      this._cueSyncBusy = false;
    }
  }

  async syncSceneMoveToLive(oldBeat, rule) {
    if (!store.syncLocators || this.mode === "demo" || !this.ableton || !rule) return;
    if (store.isPlaying) return;
    this._cueSyncBusy = true;
    try {
      const cues = await this.ableton.song.get("cue_points").catch(() => []);
      const oldCue = (cues || []).find((c) => Math.abs((c.raw?.time ?? -999) - oldBeat) < 0.5);
      if (oldCue) await this._toggleLiveCueAtBeat(Number(oldCue.raw?.time ?? oldBeat));
      await this.syncSceneAddToLive(rule);
    } finally {
      this._cueSyncBusy = false;
    }
  }

  async syncSceneDeleteFromLive(rule) {
    if (!store.syncLocators || this.mode === "demo" || !this.ableton || !rule) return;
    if (store.isPlaying) return;
    this._cueSyncBusy = true;
    try {
      const cues = await this.ableton.song.get("cue_points").catch(() => []);
      const hit = (cues || []).find((c) => Math.abs((c.raw?.time ?? -999) - rule.beat) < 0.5);
      if (hit) await this._toggleLiveCueAtBeat(Number(hit.raw?.time ?? rule.beat));
    } finally {
      this._cueSyncBusy = false;
    }
  }

  async importCueLocators() {
    if (this.mode === "demo") {
      return demoService.importCueLocators();
    }
    return await this.refreshLocatorsFromLive();
  }

  // Modo True Depth: ajusta aire en High-Shelf (Banda 8) según profundidad Z real (Vol + Reverb/DRR)
  // Modo True Depth: ajusta aire en High-Shelf (Banda 8) según profundidad Z real (Vol + Reverb/DRR)
  async applyTrueDepthAir(item) {
    if (!item || item.locked || !item.eq?.hasDevice) return;
    const ok = await this.ensureEqBound(item);
    if (!ok) return;

    if (item._ableton.eqAdapter?.id === "ableton_eq_three") return;

    const b8 = item.eq.bands[7];
    if (!b8 || (b8.on && b8.type !== EQ_FILTER_TYPES.HIGH_SHELF)) return;

    const depthZ = computeTrueDepthZ(item.vol, item.sendA, store.reverbInfo.decay);
    const zNorm01 = clamp((depthZ + HALF_D) / (HALF_D * 2), 0, 1);
    const airDb = Math.round((-3.0 + zNorm01 * 5.0) * 10) / 10; // -3.0 dB fondo -> +2.0 dB frente

    item._airEqManaged = true;
    await this.setEqBand(
      item,
      7,
      {
        on: true,
        type: EQ_FILTER_TYPES.HIGH_SHELF,
        freqHz: b8.on ? b8.freqHz : 8500,
        gainDb: clamp(airDb, -3.5, 2.5),
        q: 0.38,
      },
      { immediate: true, recordHistory: false }
    );
  }
// =========================================================================
  // AUTO-SCAN ESPECTRAL INTELIGENTE (Anti-silencio, Pendientes y Modo Loop)
  // =========================================================================
  isSpectralScanBusy() {
    return Boolean(this._scanBusy);
  }

  cancelSpectralScan() {
    if (this._scanAbort) {
      this._scanAbort.abort();
      return true;
    }
    return false;
  }

  getAutoScanTargets() {
    const isEligible = (t) => {
      if (!t || t.isReference || t.mute || t.hidden) return false;
      if (store.settings.hideEmptyTracks && t.isEmpty) return false;
      if (t.isEmpty && !t.isGroup) return false;
      // Si la pista hija pertenece a un Bus muteado, no sonará aunque se solee
      if (!t.isGroup) {
        const busId = store.getTrackAbletonBusId(t);
        if (busId) {
          const bus = store.getTrackById(busId);
          if (bus && bus.mute) return false;
        }
      }
      return true;
    };

    if (store.viewMode === "macro") {
      if (store.expandedMacroId) {
        const node = store.getMacroNodeById(store.expandedMacroId);
        return (node?.childTracks || []).filter((t) => !t.isGroup && isEligible(t));
      }
      const { nodes, looseTracks } = store.getMacroNodes();
      const targets = [];
      for (const n of nodes) {
        if (n.kind === "bus" && n.busTrack && isEligible(n.busTrack)) {
          targets.push(n.busTrack);
        } else if (n.kind === "vgroup") {
          for (const ch of n.childTracks || []) {
            if (!ch.isGroup && isEligible(ch)) targets.push(ch);
          }
        }
      }
      for (const t of looseTracks || []) {
        if (!t.isGroup && isEligible(t)) targets.push(t);
      }
      return targets;
    }

    return store.tracks.filter((t) => !t.isGroup && isEligible(t));
  }

  getPendingAutoScanTargets() {
    return this.getAutoScanTargets().filter(
      (t) => !t.measuredProfile || t._lastScanStatus === "silent"
    );
  }

  async scanTrackSpectral(item, options = {}) {
    if (!item) return { ok: false, reason: "Seleccioná una pista para escanear." };
    if (item.isReference) {
      return { ok: false, reason: "Las pistas REF se capturan con 📸 Capturar REF, no con Auto-Scan." };
    }
    if (item.mute) {
      return { ok: false, reason: `"${item.name}" está muteada. Desmuteala para escanear su audio.` };
    }
    return await this.scanTracksSpectral([item], options);
  }

  async _simulateDemoSpectralProfile(item, { durationMs = 320, signal = null, onProgress = null } = {}) {
    const t0 = performance.now();
    while (performance.now() - t0 < durationMs) {
      if (signal?.aborted) throw new DOMException("Abortado", "AbortError");
      if (onProgress) onProgress(clamp((performance.now() - t0) / durationMs, 0, 1));
      await new Promise((r) => setTimeout(r, 40));
    }
    if (onProgress) onProgress(1);

    const roleCfg = ROLES[item.role] || ROLES.other;
    const baseHz = 20 * Math.pow(10, clamp((roleCfg.defaultY + HALF_H) / (HALF_H * 2), 0, 1) * 3);
    let hash = 0;
    const s = String(item.name || item.id);
    for (let i = 0; i < s.length; i++) hash = ((hash << 5) - hash + s.charCodeAt(i)) | 0;
    const jitter = ((Math.abs(hash) % 100) / 100 - 0.5) * 0.28;
    const centroidHz = clamp(baseHz * Math.pow(2, jitter), 38, 14000);

    const isWideRole = ["synth_pad", "overhead", "rhythm_gtr_l", "rhythm_gtr_r", "backing_vox", "piano_keys"].includes(item.role) || item.shape === "oblong";
    const isPercRole = ["kick", "snare", "hihat", "tom", "floor_tom", "drums"].includes(item.role);
    const stereoWidth = isWideRole ? 0.58 + (Math.abs(hash) % 25) / 100 : 0.08 + (Math.abs(hash) % 16) / 100;
    const spreadOctaves = isWideRole ? 1.85 : isPercRole ? 1.35 : 0.95;
    const crestDb = isPercRole ? 15.5 : isWideRole ? 7.8 : 11.2;

    const bands = GIBSON_BANDS.map((b) => {
      const center = Math.sqrt(b.minHz * b.maxHz);
      const octDist = Math.abs(Math.log2(center / centroidHz));
      const db = clamp(-16 - octDist * 9.5, -72, -10);
      return {
        key: b.key,
        label: b.label,
        shortLabel: b.shortLabel,
        minHz: b.minHz,
        maxHz: b.maxHz,
        db,
        rmsDb: db,
        peakHz: Math.round(center),
        width: b.maxHz <= 250 ? stereoWidth * 0.25 : stereoWidth,
      };
    });

    return {
      ok: true,
      silent: false,
      capturedAt: Date.now(),
      centroidHz,
      spreadOctaves,
      stereoWidth: clamp(stereoWidth, 0, 1.3),
      correlation: clamp(1 - stereoWidth * 0.65, -0.2, 1),
      crestDb,
      rmsDb: -22,
      peakDb: -22 + crestDb,
      avgLufs: -18,
      bands,
      dominantBands: extractDominantBands(bands),
    };
  }

  async scanTracksSpectral(
    targetTracks,
    {
      autoStartPlay = true,
      settleMs = 170,
      captureMs = 950,
      silenceThresholdDb = -26,
      frameGateDb = -32,
      minActiveFrames = 3,
      loopUntilComplete = false,
      maxLoopPasses = 8,
      onProgress = null,
    } = {}
  ) {
    if (this.isBusy()) {
      return { ok: false, reason: "Hay otra operación en curso. Esperá a que termine." };
    }
    if (store.isAbRefActive) {
      return { ok: false, reason: "Salí de ⇄ A/B Ref antes de ejecutar el Auto-Scan." };
    }

    const targets = (Array.isArray(targetTracks) ? targetTracks : []).filter(
      (t) => t && !t.isReference && !t.mute
    );
    if (targets.length === 0) {
      return { ok: false, reason: "No hay pistas activas elegibles para escanear." };
    }

    const useSimulatedDemo = this.mode === "demo" && !store.isAudioRealConnected();
    if (!useSimulatedDemo && !store.isAudioRealConnected()) {
      return {
        ok: false,
        needAudioReal: true,
        reason: "Conectá Audio Real (Loopback) en Opciones (⚙) antes de escanear pistas.",
      };
    }

    const abortCtrl = new AbortController();
    this._scanBusy = true;
    this._scanAbort = abortCtrl;
    const signal = abortCtrl.signal;

    const savedSolosMutes = store.tracks.map((t) => ({
      track: t,
      solo: Boolean(t.solo),
      mute: Boolean(t.mute),
    }));

    const maxPasses = loopUntilComplete ? Math.max(1, maxLoopPasses) : 1;
    const accByTrackId = new Map();
    if (!useSimulatedDemo) {
      for (const t of targets) {
        accByTrackId.set(
          t.id,
          audioAnalyzerService.createCaptureAccumulator({
            silenceThresholdDb,
            frameGateDb,
            minActiveFrames,
          })
        );
      }
    }

    let startedPlaybackByScan = false;
    let scannedCount = 0;
    let silentCount = 0;
    let passesRun = 0;
    let aborted = false;
    const resultsById = new Map();

    const emitProg = (passIdx, queueIdx, queueTotal, track, trackProgress = 0) => {
      const overall = queueTotal > 0 ? clamp((queueIdx + trackProgress) / queueTotal, 0, 1) : 1;
      const payload = {
        active: true,
        loopMode: Boolean(loopUntilComplete),
        pass: passIdx,
        maxPasses,
        index: queueIdx,
        total: queueTotal,
        totalTargets: targets.length,
        currentTrackId: track?.id || null,
        currentTrackName: track?.name || "",
        progress: overall,
        trackProgress,
        scannedCount,
        silentCount,
      };
      store.setAutoScanState(payload);
      onProgress?.(payload);
    };

    const waitSafe = (ms) =>
      new Promise((resolve, reject) => {
        if (signal.aborted) return reject(new DOMException("Abortado", "AbortError"));
        const id = setTimeout(() => {
          signal.removeEventListener("abort", onAb);
          resolve();
        }, ms);
        const onAb = () => {
          clearTimeout(id);
          reject(new DOMException("Abortado", "AbortError"));
        };
        signal.addEventListener("abort", onAb, { once: true });
      });

    try {
      this._setBusy(true, `Auto-Scan espectral (0/${targets.length})...`);
      emitProg(1, 0, targets.length, targets[0], 0);

      if (!store.isPlaying) {
        if (!autoStartPlay) {
          return { ok: false, reason: "Ableton no está reproduciendo. Dale Play e intentá de nuevo." };
        }
        startedPlaybackByScan = true;
        if (this.mode === "demo") {
          demoService.togglePlay();
        } else if (typeof this.ableton?.song?.continuePlaying === "function") {
          await this.ableton.song.continuePlaying().catch(() => this.ableton?.song?.startPlaying?.());
        } else {
          await this.ableton?.song?.startPlaying?.().catch(() => {});
        }
        await waitSafe(220);
      }

      for (const entry of savedSolosMutes) {
        if (entry.track.solo) {
          await this.setSolo(entry.track, false, false);
        }
      }

      let pendingQueue = [...targets];
      let prevSoloed = null;

      for (let pass = 1; pass <= maxPasses && pendingQueue.length > 0; pass++) {
        passesRun = pass;
        const nextPending = [];

        for (let i = 0; i < pendingQueue.length; i++) {
          if (signal.aborted) throw new DOMException("Abortado", "AbortError");
          const track = pendingQueue[i];

          const passPrefix = loopUntilComplete ? `🔁 P${pass} · ` : "🎙 ";
          this._setBusy(true, `${passPrefix}${i + 1}/${pendingQueue.length}: ${track.name}`);
          emitProg(pass, i, pendingQueue.length, track, 0);

          if (prevSoloed && prevSoloed !== track) {
            await this.setSolo(prevSoloed, false, false);
          }
          if (prevSoloed !== track) {
            await this.setSolo(track, true, false);
            prevSoloed = track;
          }

          const acc = accByTrackId.get(track.id) || null;
          const profile = useSimulatedDemo
            ? await this._simulateDemoSpectralProfile(track, {
                durationMs: 320,
                signal,
                onProgress: (p) => emitProg(pass, i, pendingQueue.length, track, p),
              })
            : await audioAnalyzerService.captureAverageProfile({
                settleMs,
                durationMs: captureMs,
                silenceThresholdDb,
                frameGateDb,
                minActiveFrames,
                accumulator: acc,
                signal,
                onProgress: (p) => emitProg(pass, i, pendingQueue.length, track, p),
              });

          if (profile.ok && !profile.silent) {
            store.setTrackMeasuredProfile(track.id, profile, { applyY: true });
            scannedCount += 1;
            resultsById.set(track.id, {
              trackId: track.id,
              name: track.name,
              status: "measured",
              centroidHz: Math.round(profile.centroidHz),
            });
          } else {
            // Nunca pisa una medición previa válida
            track._lastScanStatus = track.measuredProfile ? "silent-kept" : "silent";
            store.emit("track-measured", track);
            nextPending.push(track);
            resultsById.set(track.id, {
              trackId: track.id,
              name: track.name,
              status: track._lastScanStatus,
              peakDb: profile.peakDb,
              sampleCount: profile.sampleCount || 0,
            });
          }
        }

        pendingQueue = nextPending;
        silentCount = pendingQueue.length;

        // Breve respiro sin solo entre pasadas de Loop mientras avanza la canción
        if (loopUntilComplete && pendingQueue.length > 0 && pass < maxPasses) {
          if (prevSoloed) {
            await this.setSolo(prevSoloed, false, false);
            prevSoloed = null;
          }
          await waitSafe(350);
        }
      }

      return {
        ok: true,
        aborted: false,
        simulated: useSimulatedDemo,
        loopMode: Boolean(loopUntilComplete),
        passesRun,
        total: targets.length,
        scannedCount,
        silentCount,
        results: Array.from(resultsById.values()),
      };
    } catch (err) {
      if (err?.name === "AbortError") {
        aborted = true;
        return {
          ok: false,
          aborted: true,
          loopMode: Boolean(loopUntilComplete),
          passesRun,
          total: targets.length,
          scannedCount,
          silentCount,
          results: Array.from(resultsById.values()),
          reason: "Auto-Scan cancelado por el usuario.",
        };
      }
      console.error("Error durante Auto-Scan espectral:", err);
      return {
        ok: false,
        aborted: false,
        total: targets.length,
        scannedCount,
        silentCount,
        reason: err?.message || "Error inesperado durante el Auto-Scan.",
      };
    } finally {
      for (const entry of savedSolosMutes) {
        const t = entry.track;
        if (Boolean(t.solo) !== entry.solo) {
          await this.setSolo(t, entry.solo, false).catch(() => {});
        }
        if (Boolean(t.mute) !== entry.mute) {
          await this.setMute(t, entry.mute, false).catch(() => {});
        }
      }

      if (startedPlaybackByScan && store.isPlaying) {
        if (this.mode === "demo") {
          demoService.togglePlay();
        } else {
          await this.ableton?.song?.stopPlaying?.().catch(() => {});
        }
      }

      this._scanBusy = false;
      this._scanAbort = null;
      this._setBusy(false, "");
      store.setAutoScanState({
        active: false,
        loopMode: Boolean(loopUntilComplete),
        pass: passesRun,
        maxPasses,
        index: targets.length,
        total: targets.length,
        currentTrackId: null,
        currentTrackName: "",
        progress: aborted ? 0 : 1,
        scannedCount,
        silentCount,
      });
      if (scannedCount > 0) store.scheduleSessionSave(300);
      store.emit("mute-solo");
      store.emit("request-mix-analysis");
    }
  }
}

export const abletonService = new AbletonService();