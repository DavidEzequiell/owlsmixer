import { store } from "./store.js";
import { abletonService } from "./services/abletonService.js";
import { audioAnalyzerService } from "./services/audioAnalyzerService.js";
import { Stage3D } from "./scene/Stage3D.js";
import { Interaction3D } from "./scene/Interaction3D.js";
import { HudUI } from "./ui/HudUI.js";
import { SidebarUI } from "./ui/SidebarUI.js";
import { PresetsModalUI } from "./ui/PresetsModalUI.js";
import { SettingsModalUI } from "./ui/SettingsModalUI.js";
import { ErrorHandlerUI } from "./ui/ErrorHandlerUI.js";
import { analyzeMixSpace } from "./engine/psychoacoustics.js";
import { PsychoPanelUI } from "./ui/PsychoPanelUI.js";
import { WindowManager } from "./ui/WindowManager.js";
import { StartScreenUI } from "./ui/StartScreenUI.js";
import { NewProjectModalUI } from "./ui/NewProjectModalUI.js";
import { RemapModalUI } from "./ui/RemapModalUI.js";

const viewportEl = document.getElementById("viewport");
const sidebarEl = document.getElementById("sidebar");
const resizerEl = document.getElementById("sidebar-resizer");
const loadingOverlay = document.getElementById("loading-overlay");
const loadingText = document.getElementById("loading-text");
const errorHandler = new ErrorHandlerUI();

function showLoading(msg = "Cargando...") {
  loadingText.textContent = msg;
  loadingOverlay.classList.remove("hidden");
}
function hideLoading() {
  loadingOverlay.classList.add("hidden");
}
async function withLoading(msg, fn) {
  showLoading(msg);
  try {
    return await fn();
  } finally {
    hideLoading();
  }
}

let stage;
try {
  stage = new Stage3D(viewportEl);
} catch (err) {
  errorHandler.show({
    title: "Error iniciando el visor 3D (WebGL)",
    message: err.message,
    error: err,
    onRetry: () => window.location.reload(),
  });
  throw err;
}

stage.attachContextLossHandler((err) => {
  errorHandler.show({
    title: "Se perdió la aceleración 3D (WebGL)",
    message: err.message,
    error: err,
    onRetry: () => window.location.reload(),
  });
});

stage.onLiveMixTick = () => {
  runMixAnalysis();
  if (store.settings.autoSize && !sidebar.singleSliderBefore && store.getSelectedTracks().length === 1) {
    sidebar.updateInspector();
  }
};

const settingsModal = new SettingsModalUI();

const newProjectModal = new NewProjectModalUI({
  onCreated: () => {
    stage.rebuildOrbs();
    sidebar.renderGroupsBar();
    sidebar.renderTrackList();
    sidebar.updateReverbUI();
    sidebar.updateInspector();
    runMixAnalysis(true);
  },
  onOpenRemap: () => {
    openRemapAssistant();
  },
});

const remapModal = new RemapModalUI({
  onApplied: () => {
    stage.updateAllOrbs();
    sidebar.renderGroupsBar();
    sidebar.renderTrackList();
    sidebar.updateInspector();
    runMixAnalysis(true);
  },
});

function openRemapAssistant() {
  remapModal.open();
}

let historyBusy = false;

async function performUndo() {
  if (historyBusy || abletonService.isBusy()) return;
  const snap = store.popUndo();
  if (!snap) return;
  historyBusy = true;
  try {
    if (store.isDryBypass) {
      store.isDryBypass = false;
      store.dryReturnSnapshot = null;
      store.emit("banks-changed");
    }
    await abletonService.applySnapshot(snap, { label: "Deshaciendo cambios..." });
  } finally {
    historyBusy = false;
  }
}

async function performRedo() {
  if (historyBusy || abletonService.isBusy()) return;
  const snap = store.popRedo();
  if (!snap) return;
  historyBusy = true;
  try {
    if (store.isDryBypass) {
      store.isDryBypass = false;
      store.dryReturnSnapshot = null;
      store.emit("banks-changed");
    }
    await abletonService.applySnapshot(snap, { label: "Rehaciendo cambios..." });
  } finally {
    historyBusy = false;
  }
}

async function handleImportMix(data) {
  const hasSnapshot = Boolean(data?.snapshot && Array.isArray(data.snapshot.tracks) && data.snapshot.tracks.length > 0);
  const hasBanks = Boolean(data?.banks && ["A", "B", "C", "D"].some((s) => Array.isArray(data.banks[s]?.tracks)));
  if (!data || (!hasSnapshot && !hasBanks)) {
    throw new Error("El archivo JSON no contiene un snapshot ni bancos válidos.");
  }
  if (historyBusy || abletonService.isBusy()) return;

  historyBusy = true;
  try {
    await withLoading("Cargando Mix Snapshot...", async () => {
      if (store.isDryBypass) {
        store.isDryBypass = false;
        store.dryReturnSnapshot = null;
      }
      if (store.isAbRefActive) {
        store.clearAbRefState();
      }
      if (store.expandedMacroId) {
        store.exitMacroDrillDown();
      }
      store.setSelection([]);

      store.pushHistory(store.captureSnapshot());

      if (data.settings && typeof data.settings === "object") {
        store.updateSettings(data.settings);
      }

      if (Array.isArray(data.collapsedGroups)) {
        store.collapsedGroups = new Set(data.collapsedGroups.map(String));
      } else {
        store.collapsedGroups.clear();
      }

      if (Array.isArray(data.ignoredCollisions)) {
        store.ignoredCollisions = new Set(data.ignoredCollisions.map(String));
      }

      if (data.refProfile && Array.isArray(data.refProfile.bands)) {
        store.setRefProfile(data.refProfile);
      } else if (data.refProfile === null) {
        store.clearRefProfile();
      }

      // Restaurar los 4 bancos A/B/C/D + activeBank de forma limpia
      store.banks = { A: null, B: null, C: null, D: null };
      store.activeBank = null;

      if (hasBanks) {
        for (const slot of ["A", "B", "C", "D"]) {
          if (Array.isArray(data.banks[slot]?.tracks)) {
            store.banks[slot] = store.cloneSnapshot(data.banks[slot]);
          }
        }
        if (data.activeBank && store.banks[data.activeBank]) {
          store.activeBank = data.activeBank;
        } else {
          store.activeBank = ["A", "B", "C", "D"].find((s) => Boolean(store.banks[s])) || null;
        }
      } else if (hasSnapshot) {
        store.banks.A = store.cloneSnapshot(data.snapshot);
        store.activeBank = "A";
      }

      // Determinar el snapshot principal a aplicar en Live y en el Stage 3D
      const targetSnapshot = hasSnapshot
        ? store.cloneSnapshot(data.snapshot)
        : store.activeBank && store.banks[store.activeBank]
          ? store.cloneSnapshot(store.banks[store.activeBank])
          : null;

      if (Array.isArray(data.scenes)) {
        store.scenesAutoEnabled = Boolean(data.scenesAutoEnabled);
        store.syncLocators = Boolean(data.syncLocators);
        store.setScenes(data.scenes);
      } else {
        store.scenesAutoEnabled = false;
        store.setScenes([]);
      }

      let res = null;
      if (targetSnapshot) {
        res = await abletonService.applySnapshot(targetSnapshot, {
          label: "Aplicando mix importado...",
          preserveMeta: false,
        });
      }

      if (data.reverb && store.reverbInfo.connected) {
        if (typeof data.reverb.decay === "number") abletonService.setReverbDecay(data.reverb.decay, true);
        if (typeof data.reverb.predelay === "number") abletonService.setReverbPredelay(data.reverb.predelay, true);
      }

      // Refresco total de escena 3D y UI para evitar cualquier resto visual
      store.pruneInvalidSelection();
      stage.applyStageSettings();
      stage.rebuildOrbs();
      sidebar.renderGroupsBar();
      sidebar.renderTrackList();
      sidebar.updateReverbUI();
      sidebar.updateInspector();
      sidebar.syncMuteSoloBadges();
      sidebar.syncScenesUI();
      hud.syncBanksUI();
      hud.syncSettingsUI();
      hud.syncViewModeUI();
      hud.syncAbRefUI();
      runMixAnalysis(true);

      store.emit("banks-changed");
      store.saveSessionNow();

      if (res && res.total > 0 && res.matched < res.total) {
        console.info(`Mix importado: ${res.matched}/${res.total} pistas coincidieron con la sesión actual.`);
      }
    });
  } finally {
    historyBusy = false;
  }
}

const windowManager = new WindowManager();

const presetsModal = new PresetsModalUI({
  windowManager,
  onPresetApplied: () => {
    stage.updateAllOrbs();
    sidebar.updateInspector();
    runMixAnalysis();
  },
});

windowManager.registerWindow("presets", {
  el: document.getElementById("presets-window"),
  handleEl: document.getElementById("presets-drag-handle"),
  closeBtn: document.getElementById("btn-close-presets"),
  defaultPos: { left: 16, top: 64 },
  onOpen: () => presetsModal.refreshMeta(),
});

windowManager.registerWindow("psycho", {
  el: document.getElementById("psycho-window"),
  handleEl: document.getElementById("psycho-drag-handle"),
  closeBtn: document.getElementById("btn-close-psycho"),
  defaultPos: { left: 16, top: 64 },
  onOpen: () => runMixAnalysis(),
});

windowManager.registerWindow("reverb", {
  el: document.getElementById("reverb-window"),
  handleEl: document.getElementById("reverb-drag-handle"),
  closeBtn: document.getElementById("btn-close-reverb"),
  defaultPos: { left: 372, top: 64 },
});

windowManager.registerWindow("scenes", {
  el: document.getElementById("scenes-window"),
  handleEl: document.getElementById("scenes-drag-handle"),
  closeBtn: document.getElementById("btn-close-scenes"),
  defaultPos: { left: 16, top: 340 },
});

windowManager.registerSidebarPanel("groups", document.getElementById("section-groups"));
windowManager.registerSidebarPanel("inspector", document.getElementById("inspector"));

async function performToggleAbRef() {
  if (historyBusy || abletonService.isBusy()) return;
  const prevMap = new Map(
    store.tracks.map((t) => [t.id, { solo: Boolean(t.solo), mute: Boolean(t.mute) }])
  );
  const { changes } = store.toggleAbRefState();
  for (const ch of changes) {
    const track = store.getTrackById(ch.trackId);
    if (!track) continue;
    const prev = prevMap.get(track.id);
    if (prev) {
      track.solo = prev.solo;
      track.mute = prev.mute;
    }
    if (Boolean(track.mute) !== Boolean(ch.mute)) {
      await abletonService.setMute(track, ch.mute, false);
    }
    if (Boolean(track.solo) !== Boolean(ch.solo)) {
      await abletonService.setSolo(track, ch.solo, false);
    }
  }
  sidebar.syncMuteSoloBadges();
  stage.updateAllOrbs();
  hud.syncAbRefUI();
  runMixAnalysis();
}

const hud = new HudUI({
  windowManager,
  onRescan: () => rescanAll(),
  onUndo: performUndo,
  onRedo: performRedo,
  onCamera: (cam) => stage.setCameraView(cam),
  onOpenSettings: (tab = "prefs") => settingsModal.open(tab),
  onOpenStartScreen: async () => {
    const choice = await startScreen.openStartScreen({ preferDemo: shouldStartInDemo() });
    if (choice === "demo") startDemoMode();
    else if (choice === "template") {
      if (shouldStartInDemo()) startDemoMode();
      else await bootAbletonLive();
      if (store.tracks.length > 0 || abletonService.isDemoMode()) newProjectModal.open();
    } else await bootAbletonLive();
  },
  onOpenNewProject: () => newProjectModal.open(),
  onOpenRemap: () => openRemapAssistant(),
  onTogglePresets: () => presetsModal.toggle(),
  onImportMix: handleImportMix,
  onToggleAbRef: performToggleAbRef,
});


// Botón compacto para alternar entre Modo Demo y Ableton Live desde la barra de estado
const statusCluster = document.getElementById("status-text")?.parentNode;
let btnModeSwitch = null;
if (statusCluster && !document.getElementById("btn-mode-switch")) {
  btnModeSwitch = document.createElement("button");
  btnModeSwitch.type = "button";
  btnModeSwitch.id = "btn-mode-switch";
  btnModeSwitch.className = "mini-btn";
  btnModeSwitch.style.marginLeft = "2px";
  btnModeSwitch.textContent = "Demo";
  btnModeSwitch.title = "Cambiar entre Ableton Live y Modo Demo / Sandbox";
  btnModeSwitch.addEventListener("click", async () => {
    btnModeSwitch.blur();
    if (abletonService.isDemoMode()) {
      await bootAbletonLive();
    } else {
      startDemoMode();
    }
  });
  statusCluster.appendChild(btnModeSwitch);
}

function syncModeButton() {
  if (!btnModeSwitch) return;
  const isDemo = abletonService.isDemoMode();
  btnModeSwitch.textContent = isDemo ? "Conectar Live" : "Demo";
  btnModeSwitch.title = isDemo
    ? "Intentar conectar con Ableton Live local"
    : "Probar proyecto Sandbox sin modificar tu proyecto de Ableton";
}

windowManager.onChange = () => hud.syncWindowsMenuUI();

const sidebar = new SidebarUI({
  onTrackVisualChanged: (item) => {
    if (item) stage.updateOrb(item);
    else stage.updateAllOrbs();
    scheduleMixAnalysis();
  },
  onOrbLabelChanged: (item) => stage.rebuildOrbLabel(item),
});
const psychoPanel = new PsychoPanelUI();

let _mixAnalysisTimer = null;
let _lastMixAnalysisAt = 0;
const MIX_ANALYSIS_THROTTLE_MS = 110; // ~9 Hz durante drag/cambios continuos

function runMixAnalysis(forceUI = false) {
  if (_mixAnalysisTimer !== null) {
    clearTimeout(_mixAnalysisTimer);
    _mixAnalysisTimer = null;
  }
  if (store.viewMode === "eq") return;
  stage.flushDirty();
  _lastMixAnalysisAt = performance.now();
  const isMacro = store.viewMode === "macro";
  const macroData = isMacro ? store.getMacroNodes() : null;
  store.mixAnalysis = analyzeMixSpace(
    store.tracks,
    stage.orbs,
    store.reverbInfo.decay,
    store.settings.lufsTarget,
    store.ignoredCollisions,
    {
      viewMode: store.viewMode,
      expandedMacroId: store.expandedMacroId,
      macroData,
      virtualOrbsMap: stage.virtualMacroOrbs,
      showContextGhosts: store.settings.macroContextGhosts !== false,
    }
  );
  stage.updateCollisions(store.mixAnalysis.collisions);
  psychoPanel.updateAnalysis(forceUI);
}

function scheduleMixAnalysis(forceUI = false) {
  if (store.viewMode === "eq") return;
  const now = performance.now();
  const elapsed = now - _lastMixAnalysisAt;
  if (elapsed >= MIX_ANALYSIS_THROTTLE_MS) {
    runMixAnalysis(forceUI);
    return;
  }
  if (_mixAnalysisTimer === null) {
    _mixAnalysisTimer = setTimeout(() => {
      _mixAnalysisTimer = null;
      runMixAnalysis(forceUI);
    }, MIX_ANALYSIS_THROTTLE_MS - elapsed);
  }
}

function bindCollidingRivalsEq(item) {
  if (!item) return;
  for (const c of store.mixAnalysis.collisions || []) {
    const rival = c.a.id === item.id ? c.b : c.b.id === item.id ? c.a : null;
    if (rival && !rival.eq?.bound) abletonService.ensureEqBound(rival);
  }
}

const startScreen = new StartScreenUI();

document.getElementById("btn-reopen-welcome")?.addEventListener("click", () => {
  settingsModal.close();
  startScreen.openWelcome(true);
});

document.getElementById("btn-reopen-start")?.addEventListener("click", async () => {
  settingsModal.close();
  const choice = await startScreen.openStartScreen({ preferDemo: shouldStartInDemo() });
  if (choice === "demo") startDemoMode();
  else await bootAbletonLive();
});

const interaction = new Interaction3D(stage, {
  onUndo: performUndo,
  onRedo: performRedo,
  onEscape: async () => {
    if (interaction.isContextMenuOpen()) interaction.closeContextMenu();
    else if (startScreen.isWelcomeOpen()) startScreen.closeWelcome();
    else if (sidebar.isColorPopoverOpen()) sidebar.closeColorPopover();
    else if (hud.hasOpenPopover()) hud.closePopovers();
    else if (presetsModal.isPdfOpen()) presetsModal.closePdf();
    else if (settingsModal.isOpen()) settingsModal.close();
    else if (presetsModal.isOpen()) presetsModal.close();
    else if (interaction.isFocusSoloActive()) await interaction.exitFocusSolo();
    else if (remapModal.isOpen()) remapModal.close();
    else if (newProjectModal.isOpen()) newProjectModal.close();
    else if (store.viewMode === "macro" && store.expandedMacroId) store.exitMacroDrillDown();
    else store.setSelection([]);
  },
});


// Resizer de Sidebar
const savedW = parseInt(localStorage.getItem("owls3d_sidebar_w") || "0", 10);
if (savedW >= 290 && savedW <= 680) {
  sidebarEl.style.width = `${savedW}px`;
  stage.resize();
}
let resizing = false;
resizerEl.addEventListener("pointerdown", (e) => {
  resizing = true;
  resizerEl.classList.add("resizing");
  resizerEl.setPointerCapture(e.pointerId);
});
window.addEventListener("pointermove", (e) => {
  if (!resizing) return;
  const w = Math.max(290, Math.min(680, window.innerWidth - e.clientX));
  sidebarEl.style.width = `${w}px`;
  stage.resize();
});
window.addEventListener("pointerup", () => {
  if (!resizing) return;
  resizing = false;
  resizerEl.classList.remove("resizing");
  localStorage.setItem("owls3d_sidebar_w", String(sidebarEl.offsetWidth));
});

// Portal de HelpTexts estilo Salesforce (?)
const tooltipEl = document.getElementById("sf-tooltip-portal");
if (tooltipEl && tooltipEl.parentElement !== document.body) {
  document.body.appendChild(tooltipEl);
}
document.addEventListener("mouseover", (e) => {
  const icon = e.target.closest?.(".help-icon[data-help]");
  if (!icon) return;
  tooltipEl.textContent = icon.dataset.help;
  tooltipEl.classList.remove("hidden");

  const r = icon.getBoundingClientRect();
  const tw = tooltipEl.offsetWidth;
  const th = tooltipEl.offsetHeight;
  let left = r.left + r.width / 2 - tw / 2;
  let top = r.top - th - 8;
  if (top < 8) top = r.bottom + 8;
  left = Math.max(8, Math.min(window.innerWidth - tw - 8, left));
  tooltipEl.style.left = `${left}px`;
  tooltipEl.style.top = `${top}px`;
});
document.addEventListener("mouseout", (e) => {
  if (e.target.closest?.(".help-icon[data-help]")) tooltipEl.classList.add("hidden");
});

// Suscripciones Store
store.on("playstate", () => hud.syncPlayUI());
store.on("history", () => hud.syncHistoryUI());
store.on("banks-changed", () => hud.syncBanksUI());
store.on("mode-changed", () => syncModeButton());
store.on("bank-saved-flash", (slot) => {
  const btn = document.querySelector(`#mix-banks-group .bank-btn[data-bank="${slot}"]`);
  if (!btn) return;
  btn.classList.remove("saved-flash");
  void btn.offsetWidth;
  btn.classList.add("saved-flash");
});
store.on("flash-changed", () => hud.syncFlashUI());

store.on("settings", (s) => {
  stage.applyQualityIfNeeded(s.graphicsQuality || "balanced");
  stage.applySkin(s.skin);
  stage.applyStageSettings();
  hud.syncSettingsUI();
  sidebar.updateReverbUI();
  sidebar.updateInspector();
  sidebar.renderGroupsBar();
  sidebar.renderTrackList();
  presetsModal.refreshMeta();
  settingsModal.syncFromStore();
  scheduleMixAnalysis();
});
store.on("tracks-loaded", () => {
  stage.rebuildOrbs();
  sidebar.renderGroupsBar();
  sidebar.renderTrackList();
  sidebar.updateReverbUI();
  sidebar.updateInspector();
  hud.syncViewModeUI();
  runMixAnalysis();
  const prefix = abletonService.isDemoMode() ? "Demo" : "Live";
  hud.setStatus(abletonService.isDemoMode() ? "warn" : "ok", `${prefix} · ${store.tracks.length} pistas`);
  syncModeButton();
});

store.on("track-changed", (item) => {
  if (item) stage.markDirty({ orbId: item.id, cluster: true });
  else stage.markDirty({ allOrbs: true });
  sidebar.updateInspector();
  scheduleMixAnalysis();
});

store.on("track-renamed", (item) => {
  stage.rebuildOrbLabel(item);
  sidebar.renderTrackList();
  sidebar.renderGroupsBar();
  sidebar.updateInspector();
  hud.syncViewModeUI();
});

store.on("track-lock-changed", (item) => {
  stage.rebuildOrbLabel(item);
  stage.updateOrb(item);
  sidebar.renderTrackList();
  sidebar.updateInspector();
});

store.on("track-color-changed", (item) => {
  stage.updateOrbColor(item);
  sidebar.renderTrackList();
  sidebar.renderGroupsBar();
  sidebar.updateInspector();
  if (store.viewMode === "eq") stage.eqWindow.sync();
});

store.on("mute-solo", () => {
  stage.updateAllOrbs();
  sidebar.syncMuteSoloBadges();
  runMixAnalysis();
});

store.on("selection", () => {
  stage.updateAllOrbs();
  sidebar.syncSelectionHighlights();
  sidebar.updateInspector();
  hud.syncViewModeUI();

  const sel = store.getSelectedTracks();
  for (const t of sel) {
    if (!t.eq?.bound) abletonService.ensureEqBound(t);
    if (t.dynamics?.hasDevice && (t.dynamics.controllable || abletonService.isDemoMode()) && !t.dynamics.bound) {
      abletonService.ensureDynamicsBound(t);
    }
  }
  if (store.viewMode === "eq") {
    bindCollidingRivalsEq(sel[0]);
    stage.eqWindow.sync();
  }
});

store.on("view-mode", (mode) => {
  stage.applyViewMode(mode);
  hud.syncViewModeUI();
  if (mode === "eq") {
    const item = store.getSelectedTracks()[0];
    if (item && !item.eq?.bound) abletonService.ensureEqBound(item);
    bindCollidingRivalsEq(item);
  } else {
    runMixAnalysis();
  }
});

let preDrillCam = null;

store.on("macro-changed", (expandedId) => {
  if (expandedId) {
    if (!preDrillCam) {
      preDrillCam = {
        pos: stage.camera.position.clone(),
        target: stage.controls.target.clone(),
      };
    }
    const node = store.getMacroNodeById(expandedId);
    stage.updateAllOrbs();
    if (node?.childTracks?.length) {
      stage.focusOnTracks(node.childTracks);
    }
  } else {
    stage.updateAllOrbs();
    if (preDrillCam) {
      stage.animateCameraTo(preDrillCam.pos, preDrillCam.target, 260);
      preDrillCam = null;
    }
  }
  sidebar.renderGroupsBar();
  sidebar.renderTrackList();
  sidebar.updateInspector();
  hud.syncMacroBreadcrumbUI();
  runMixAnalysis(true);
});

store.on("request-ab-ref-toggle", () => performToggleAbRef());

store.on("eq-changed", () => {
  stage.markDirty({ eq: true });
  hud.syncViewModeUI();
  if (store.viewMode !== "eq") scheduleMixAnalysis();
});

store.on("dynamics-changed", () => {
  sidebar.updateInspector();
});

store.on("request-mix-analysis", () => {
  runMixAnalysis(true);
});

store.on("groups", () => {
  stage.markDirty({ allOrbs: true, macro: true });
  sidebar.renderGroupsBar();
  sidebar.renderTrackList();
  sidebar.updateInspector();
});

store.on("reverb-changed", () => {
  sidebar.updateReverbUI();
  stage.updateAllOrbs();
  scheduleMixAnalysis();
});

store.on("snapshot-applied", () => {
  if (store.isAbRefActive) store.clearAbRefState();
  store.tracks.forEach((t) => {
    stage.rebuildOrbLabel(t);
    stage.updateOrbColor(t);
  });
  stage.updateAllOrbs();
  runMixAnalysis();
  sidebar.renderGroupsBar();
  sidebar.renderTrackList();
  sidebar.syncMuteSoloBadges();
  sidebar.updateInspector();
  hud.syncBanksUI();
  hud.syncViewModeUI();
  hud.syncAbRefUI();
});

store.on("master-meter", () => {
  psychoPanel.updateMasterMeter();
  hud.updateMasterMeter();
});
store.on("scenes-changed", () => sidebar.syncScenesUI());
store.on("song-time", (beats) => sidebar.updateSongBar(beats));

async function rescanAll() {
  if (historyBusy || abletonService.isBusy()) return;
  hud.setStatus("warn", abletonService.isDemoMode() ? "Reiniciando Demo..." : "Escaneando...");
  await withLoading(
    abletonService.isDemoMode()
      ? "Reiniciando sesión Demo..."
      : store.isDryBypass
        ? "Saliendo de DRY y escaneando Ableton..."
        : "Escaneando pistas y efectos de Ableton...",
    async () => {
      try {
        // Si estabas en DRY, restaura primero tu mezcla real para no leer los faders secos como mezcla
        if (store.isDryBypass && !abletonService.isDemoMode()) {
          await abletonService.toggleDryBypass();
        }
        await abletonService.scanAll();
      } catch (err) {
        hud.setStatus("err", "Error escaneando");
        console.error(err);
        errorHandler.show({
          title: "Error escaneando el proyecto de Ableton",
          message: err?.message || "No se pudieron leer las pistas o dispositivos.",
          error: err,
          onRetry: () => rescanAll(),
          onDemo: () => startDemoMode(),
        });
      }
    }
  );
}

function startDemoMode() {
  errorHandler.hide();
  hideLoading();
  abletonService.enterDemoMode();
}

async function bootAbletonLive() {
  await withLoading("Conectando a Ableton Live...", async () => {
    try {
      await abletonService.connect();
      loadingText.textContent = "Cargando pistas del proyecto...";
      await abletonService.scanAll();
    } catch (err) {
      hud.setStatus("err", "Sin conexión a Ableton");
      console.error(err);
      errorHandler.show({
        title: "No se pudo conectar con Ableton Live",
        message: err?.message || "Fallo al conectar o leer el proyecto actual.",
        error: err,
        onRetry: () => bootAbletonLive(),
        onDemo: () => startDemoMode(),
      });
    }
  });
}

function shouldStartInDemo() {
  const params = new URLSearchParams(window.location.search);
  if (params.get("demo") === "1") return true;
  if (params.get("live") === "1") return false;
  const host = window.location.hostname || "";
  const isLocal = host === "localhost" || host === "127.0.0.1" || host === "" || host.endsWith(".local");
  return !isLocal; // En GitHub Pages / web pública arranca directo en Modo Demo
}
window.addEventListener("beforeunload", () => {
  audioAnalyzerService.disconnect({ emit: false });
});

stage.applySkin(store.settings.skin);
stage.applyStageSettings();

const params = new URLSearchParams(window.location.search);
const forcedMode = params.get("demo") === "1" ? "demo" : params.get("live") === "1" ? "live" : null;
const preferDemo = shouldStartInDemo();

let selectedMode = forcedMode;
if (!selectedMode) {
  if (!startScreen.shouldSkipStart()) {
    hideLoading();
    selectedMode = await startScreen.openStartScreen({ preferDemo });
  } else {
    selectedMode = preferDemo ? "demo" : "live";
  }
}

if (selectedMode === "demo") {
  startDemoMode();
} else if (selectedMode === "template") {
  if (preferDemo) startDemoMode();
  else await bootAbletonLive();
  if (abletonService.isDemoMode() || abletonService.ableton) {
    await newProjectModal.open();
  }
} else {
  await bootAbletonLive();
}

if (!startScreen.hasSeenWelcome() && store.tracks.length > 0) {
  startScreen.openWelcome(false);
}