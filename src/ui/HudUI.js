import { store } from "../store.js";
import { abletonService } from "../services/abletonService.js";

function dbToMeterPct(db) {
  if (!Number.isFinite(db) || db <= -54) return 0;
  return Math.max(0, Math.min(100, ((db + 54) / 54) * 100));
}

function rawToMeterPct(raw) {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0.001) return 0;
  return Math.max(0, Math.min(100, raw * 100));
}

export class HudUI {
  constructor({
    windowManager,
    onRescan,
    onUndo,
    onRedo,
    onCamera,
    onOpenSettings,
    onOpenStartScreen,
    onOpenNewProject,
    onOpenRemap,
    onTogglePresets,
    onImportMix,
    onToggleAbRef,
  }){
    this.windowManager = windowManager;
    this.onOpenSettings = onOpenSettings;
    this.onOpenStartScreen = onOpenStartScreen;
    this.onToggleAbRef = onToggleAbRef;

    this.statusDot = document.getElementById("status-dot");
    this.statusText = document.getElementById("status-text");
    this.btnPlay = document.getElementById("btn-play");
    this.btnRescan = document.getElementById("btn-rescan");
    this.btnUndo = document.getElementById("btn-undo");
    this.btnRedo = document.getElementById("btn-redo");
    this.btnPresets = document.getElementById("btn-open-presets");
    this.btnZMode = document.getElementById("btn-zmode");

    // Menú Archivo
    this.fileDropdown = document.getElementById("file-dropdown");
    this.btnFileMenu = document.getElementById("btn-file-menu");
    this.filePopover = document.getElementById("file-popover");
    this.recentProfilesList = document.getElementById("recent-profiles-list");
    this.btnMenuRescan = document.getElementById("btn-menu-rescan");
    this.btnMenuStartscreen = document.getElementById("btn-menu-startscreen");
    this.btnMenuNewTemplate = document.getElementById("btn-menu-new-template");
    this.btnMenuRemap = document.getElementById("btn-menu-remap");

    // Menú Edición
    this.editDropdown = document.getElementById("edit-dropdown");
    this.btnEditMenu = document.getElementById("btn-edit-menu");
    this.editPopover = document.getElementById("edit-popover");
    this.btnMenuUndo = document.getElementById("btn-menu-undo");
    this.btnMenuRedo = document.getElementById("btn-menu-redo");
    this.btnMenuDeselect = document.getElementById("btn-menu-deselect");

    // Menú Ventanas
    this.windowsDropdown = document.getElementById("windows-dropdown");
    this.btnWindowsMenu = document.getElementById("btn-windows-menu");
    this.windowsPopover = document.getElementById("windows-popover");
    this.winToggleInputs = document.querySelectorAll("#windows-popover input[data-win-toggle]");
    this.panelToggleInputs = document.querySelectorAll("#windows-popover input[data-panel-toggle]");
    this.btnResetWindows = document.getElementById("btn-reset-windows");

    // Menú Ayuda
    this.helpDropdown = document.getElementById("help-dropdown");
    this.btnHelpMenu = document.getElementById("btn-help-menu");
    this.helpPopover = document.getElementById("help-popover");
    this.btnHelpShortcuts = document.getElementById("btn-help-shortcuts");
    this.btnHelpManual = document.getElementById("btn-help-manual");
    this.btnHelpGuide = document.getElementById("btn-help-guide");
    this.btnHelpAbout = document.getElementById("btn-help-about");

    // Atajos rápidos
    this.shortcutsDropdown = document.getElementById("shortcuts-dropdown");
    this.btnShortcutsQuick = document.getElementById("btn-shortcuts-quick");
    this.shortcutsPopover = document.getElementById("shortcuts-popover");
    this.btnShortcutsMore = document.getElementById("btn-shortcuts-more");

    // Master Meter L/R
    this.btnMasterMeter = document.getElementById("btn-master-meter");
    this.hudMeterL = document.getElementById("hud-meter-l");
    this.hudMeterR = document.getElementById("hud-meter-r");
    this.hudMasterDb = document.getElementById("hud-master-db");
    this.hudMasterClip = document.getElementById("hud-master-clip");
    this.hudLiveBadge = document.getElementById("hud-audio-live-badge");
    if (!this.hudLiveBadge && this.btnMasterMeter) {
      this.hudLiveBadge = document.createElement("span");
      this.hudLiveBadge.id = "hud-audio-live-badge";
      this.hudLiveBadge.className = "audio-live-badge hidden";
      this.hudLiveBadge.textContent = "🎙 LIVE";
      this.btnMasterMeter.prepend(this.hudLiveBadge);
    }

    this.btnMasterMono = document.getElementById("btn-master-mono");
    if (!this.btnMasterMono && this.btnMasterMeter?.parentElement) {
      this.btnMasterMono = document.createElement("button");
      this.btnMasterMono.type = "button";
      this.btnMasterMono.id = "btn-master-mono";
      this.btnMasterMono.className = "mini-btn mono-check-btn";
      this.btnMasterMono.textContent = "MONO";
      this.btnMasterMono.title = "Alternar escucha en Mono (requiere Utility nativo en el Master de Live)";
      this.btnMasterMeter.parentElement.insertBefore(this.btnMasterMono, this.btnMasterMeter.nextSibling);
    }

    this.btnMasterMono?.addEventListener("click", async () => {
      this.btnMasterMono.blur();
      const res = await abletonService.toggleMasterMono();
      if (res && !res.ok && res.summary) {
        this._showMonoToast(res.summary);
      }
    });
    // Menú Capas + Freeze
    this.layersDropdown = document.getElementById("layers-dropdown");
    this.btnLayersMenu = document.getElementById("btn-layers-menu");
    this.layersPopover = document.getElementById("layers-popover");
    this.chkFlashFreeze = document.getElementById("chk-flash-freeze");
    this._ensureExtraLayerControls();
    this.layerInputs = document.querySelectorAll("#layers-popover input[data-layer-setting]");

    this.btnSaveMix = document.getElementById("btn-save-mix");
    this.btnLoadMix = document.getElementById("btn-load-mix");
    this.fileLoadMix = document.getElementById("file-load-mix");
    this.btnSettings = document.getElementById("btn-settings");

    this.eqBanner = document.getElementById("eq-banner");
    this.macroBreadcrumb = document.getElementById("macro-breadcrumb");
    this.btnMacroBack = document.getElementById("btn-macro-back");
    this.macroBreadcrumbTrail = document.getElementById("macro-breadcrumb-trail");
    this.btnMacroGhosts = document.getElementById("btn-macro-ghosts");
    this.btnAbRef = document.getElementById("btn-ab-ref");

    this.viewModeBtns = document.querySelectorAll("#view-mode-switch button[data-view]");
    this.viewModeBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        btn.blur();
        store.setViewMode(btn.dataset.view);
      });
    });

    this.btnMacroBack?.addEventListener("click", () => {
      this.btnMacroBack.blur();
      store.exitMacroDrillDown();
    });

    this.btnMacroGhosts?.addEventListener("click", () => {
      this.btnMacroGhosts.blur();
      store.updateSettings({ macroContextGhosts: !(store.settings.macroContextGhosts !== false) });
    });

    this.btnAbRef?.addEventListener("click", () => {
      this.btnAbRef.blur();
      if (this.onToggleAbRef) this.onToggleAbRef();
      else store.emit("request-ab-ref-toggle");
    });

    this.btnAutoSize = document.getElementById("btn-auto-size");
    this.btnAutoSize.addEventListener("click", () => {
      this.btnAutoSize.blur();
      store.updateSettings({ autoSize: !store.settings.autoSize });
    });

    this.chkFlashFreeze?.addEventListener("change", () => {
      store.toggleFlashFreeze();
    });

    // Helper para toggles de menús superiores
    const bindDropdown = (btn, popover, onBeforeOpen = null) => {
      btn?.addEventListener("click", (e) => {
        e.stopPropagation();
        btn.blur();
        const willOpen = popover?.classList.contains("hidden");
        this.closePopovers();
        if (willOpen && popover) {
          onBeforeOpen?.();
          popover.classList.remove("hidden");
          btn.classList.add("active");
        }
      });
    };

    bindDropdown(this.btnFileMenu, this.filePopover, () => this.syncRecentProfilesUI());
    bindDropdown(this.btnEditMenu, this.editPopover, () => this.syncHistoryUI());
    bindDropdown(this.btnWindowsMenu, this.windowsPopover, () => this.syncWindowsMenuUI());
    bindDropdown(this.btnHelpMenu, this.helpPopover);
    bindDropdown(this.btnShortcutsQuick, this.shortcutsPopover);
    bindDropdown(this.btnLayersMenu, this.layersPopover);

    // Acciones Archivo
    this.btnMenuRescan?.addEventListener("click", () => {
      this.closePopovers();
      onRescan();
    });
    this.btnMenuStartscreen?.addEventListener("click", () => {
      this.closePopovers();
      this.onOpenStartScreen?.();
    });

    this.btnMenuNewTemplate?.addEventListener("click", () => {
      this.closePopovers();
      onOpenNewProject?.();
    });
    this.btnMenuRemap?.addEventListener("click", () => {
      this.closePopovers();
      onOpenRemap?.();
    });

    // Acciones Edición
    this.btnMenuUndo?.addEventListener("click", () => {
      this.closePopovers();
      onUndo();
    });
    this.btnMenuRedo?.addEventListener("click", () => {
      this.closePopovers();
      onRedo();
    });
    this.btnMenuDeselect?.addEventListener("click", () => {
      this.closePopovers();
      store.setSelection([]);
    });

    // Acciones Ventanas
    this.winToggleInputs.forEach((inp) => {
      inp.addEventListener("change", () => {
        this.windowManager?.setWindowOpen(inp.dataset.winToggle, inp.checked);
      });
    });

    this.panelToggleInputs.forEach((inp) => {
      inp.addEventListener("change", () => {
        this.windowManager?.setSidebarPanelVisible(inp.dataset.panelToggle, inp.checked);
      });
    });

    this.btnResetWindows?.addEventListener("click", () => {
      this.btnResetWindows.blur();
      this.windowManager?.resetPositions();
    });

    // Acciones Ayuda & Atajos
    this.btnHelpShortcuts?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.closePopovers();
      this.shortcutsPopover?.classList.remove("hidden");
      this.btnShortcutsQuick?.classList.add("active");
    });
    this.btnHelpManual?.addEventListener("click", () => {
      this.closePopovers();
      this.onOpenSettings?.("manual");
    });
    this.btnHelpGuide?.addEventListener("click", () => {
      this.closePopovers();
      this.onOpenSettings?.("guide");
    });
    this.btnHelpAbout?.addEventListener("click", () => {
      this.closePopovers();
      this.onOpenSettings?.("about");
    });
    this.btnShortcutsMore?.addEventListener("click", () => {
      this.closePopovers();
      this.onOpenSettings?.("manual");
    });

    // Master Meter -> abrir Espacio & LUFS
    const openPsychoFromMeter = () => {
      if (!this.windowManager) return;
      const isOpen = this.windowManager.isWindowOpen("psycho");
      this.windowManager.setWindowOpen("psycho", !isOpen);
      this.syncWindowsMenuUI();
    };
    this.btnMasterMeter?.addEventListener("click", openPsychoFromMeter);
    this.btnMasterMeter?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openPsychoFromMeter();
      }
    });

    // Capas 3D
    this.layerInputs.forEach((inp) => {
      inp.addEventListener("change", () => {
        const key = inp.dataset.layerSetting;
        if (key) store.updateSettings({ [key]: inp.checked });
      });
    });

    document.addEventListener("pointerdown", (e) => {
      if (!e.target.closest?.(".top-dropdown, .dock-dropdown")) {
        this.closePopovers();
      }
    });

    this.btnPlay.addEventListener("click", () => { this.btnPlay.blur(); abletonService.togglePlay(false); });
    this.btnRescan.addEventListener("click", () => { this.btnRescan.blur(); onRescan(); });
    this.btnUndo.addEventListener("click", () => { this.btnUndo.blur(); onUndo(); });
    this.btnRedo.addEventListener("click", () => { this.btnRedo.blur(); onRedo(); });
    this.btnPresets.addEventListener("click", () => { this.btnPresets.blur(); onTogglePresets(); });

    this.bankBtns = document.querySelectorAll("#mix-banks-group .bank-btn");
    this.btnDryBypass = document.getElementById("btn-dry-bypass");

    this.bankBtns.forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        btn.blur();
        await abletonService.handleBankAction(btn.dataset.bank, e.shiftKey);
      });
      btn.addEventListener("contextmenu", async (e) => {
        e.preventDefault();
        btn.blur();
        await abletonService.handleBankAction(btn.dataset.bank, true);
      });
    });

    this.btnDryBypass.addEventListener("click", async () => {
      this.btnDryBypass.blur();
      await abletonService.toggleDryBypass();
    });

    document.querySelectorAll("[data-cam]").forEach((btn) => {
      btn.addEventListener("click", () => { btn.blur(); onCamera(btn.dataset.cam); });
    });

    this.btnZMode.addEventListener("click", () => {
      this.btnZMode.blur();
      const order = ["gibson", "depth", "spatial"];
      const next = order[(order.indexOf(store.settings.zMode) + 1) % order.length];
      store.updateSettings({ zMode: next });
    });

    this.btnToggleSidebar = document.getElementById("btn-toggle-sidebar");
    this.btnFullscreen = document.getElementById("btn-fullscreen");

    this.btnToggleSidebar.addEventListener("click", () => {
      this.btnToggleSidebar.blur();
      this.toggleSidebar();
    });

    this.btnFullscreen.addEventListener("click", async () => {
      this.btnFullscreen.blur();
      try {
        if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
        else await document.exitFullscreen();
      } catch (err) {
        console.warn("Fullscreen no disponible:", err);
      }
    });

    document.addEventListener("fullscreenchange", () => {
      this.btnFullscreen.classList.toggle("active", Boolean(document.fullscreenElement));
      window.dispatchEvent(new Event("resize"));
    });

    this.btnSaveMix.addEventListener("click", () => {
      this.btnSaveMix.blur();
      this.closePopovers();
      const payload = store.buildExportPayload();
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "Mix_by_OwlsMixer3D.json";
      a.click();
      URL.revokeObjectURL(url);
    });

    this.btnLoadMix.addEventListener("click", () => {
      this.btnLoadMix.blur();
      this.closePopovers();
      this.fileLoadMix.value = "";
      this.fileLoadMix.click();
    });

    this.fileLoadMix.addEventListener("change", async () => {
      const file = this.fileLoadMix.files?.[0];
      if (!file) return;
      try {
        const data = JSON.parse(await file.text());
        await onImportMix(data);
      } catch (err) {
        alert("No se pudo leer el archivo JSON del mix: " + err.message);
      }
    });

    this.btnSettings.addEventListener("click", () => {
      this.btnSettings.blur();
      this.closePopovers();
      this.onOpenSettings?.("prefs");
    });

    this._initBusySpinner();
    if (typeof store.on === "function") {
      store.on("audio-real-state", () => this.updateMasterMeter());
      this._lastHudAudioAt = 0;
      store.on("audio-real-frame", () => {
        const now = performance.now();
        if (now - this._lastHudAudioAt < 66) return;
        this._lastHudAudioAt = now;
        this.updateMasterMeter();
      });
      store.on("master-mono-changed", () => this.syncMasterMonoUI());
      store.on("busy-state", (info) => this.setBusyState(info?.busy, info?.label));
      store.on("view-mode", () => this.syncViewModeUI());
      store.on("macro-changed", () => this.syncMacroBreadcrumbUI());
      store.on("ab-ref-changed", () => this.syncAbRefUI());
      store.on("tracks-loaded", () => {
        this.syncMacroBreadcrumbUI();
        this.syncAbRefUI();
      });
      store.on("groups", () => {
        this.syncMacroBreadcrumbUI();
        this.syncAbRefUI();
      });
      store.on("track-changed", () => this.syncAbRefUI());
      store.on("settings", () => this.syncMacroBreadcrumbUI());
    }

    this.syncSettingsUI();
    this.syncHistoryUI();
    this.syncViewModeUI();
    this.syncAbRefUI();
    this.syncBanksUI();
    this.syncFlashUI();
    this.syncWindowsMenuUI();
    this.updateMasterMeter();
    this.syncMasterMonoUI();
  }
  _ensureExtraLayerControls() {
    if (!this.layersPopover) return;
    const sampleLabel = this.layersPopover.querySelector("label.layer-toggle-item");
    const labelClass = sampleLabel?.className || "layer-toggle-item";
    const freezeItem = this.chkFlashFreeze?.closest("label");
    const sepBeforeFreeze = freezeItem?.previousElementSibling;

    const extras = [
      { key: "showTrackIcons", label: "Iconos de instrumentos" },
      { key: "showTrackNames", label: "Nombres de pista" },
      { key: "autoFadeSilent", label: "Ocultar sin audio (Play)" },
    ];
    for (const item of extras) {
      if (this.layersPopover.querySelector(`input[data-layer-setting="${item.key}"]`)) continue;
      const lbl = document.createElement("label");
      lbl.className = labelClass;
      const inp = document.createElement("input");
      inp.type = "checkbox";
      inp.dataset.layerSetting = item.key;
      const span = document.createElement("span");
      span.textContent = item.label;
      lbl.append(inp, span);
      if (sepBeforeFreeze) this.layersPopover.insertBefore(lbl, sepBeforeFreeze);
      else this.layersPopover.appendChild(lbl);
    }
  }

  _initBusySpinner() {
    if (!document.getElementById("owls-busy-spinner-style")) {
      const st = document.createElement("style");
      st.id = "owls-busy-spinner-style";
      st.textContent = `
        @keyframes owls-spin { to { transform: rotate(360deg); } }
        #owls-busy-pill {
          position: fixed; top: 54px; left: 50%; transform: translateX(-50%);
          z-index: 9500; display: flex; align-items: center; gap: 8px;
          padding: 6px 12px; border-radius: 6px;
          background: rgba(18, 22, 34, 0.92); color: #eef2ff;
          border: 1px solid rgba(130, 160, 255, 0.45);
          box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
          font-size: 12px; font-weight: 600; pointer-events: none;
        }
        #owls-busy-pill.hidden { display: none; }
        #owls-busy-pill .owls-spinner {
          width: 13px; height: 13px; border-radius: 50%;
          border: 2px solid rgba(255, 255, 255, 0.28);
          border-top-color: #7dd3fc;
          animation: owls-spin 0.65s linear infinite;
          flex-shrink: 0;
        }
      `;
      document.head.appendChild(st);
    }

    let pill = document.getElementById("owls-busy-pill");
    if (!pill) {
      pill = document.createElement("div");
      pill.id = "owls-busy-pill";
      pill.className = "hidden";
      pill.innerHTML = `<span class="owls-spinner"></span><span class="owls-busy-label">Sincronizando...</span>`;
      document.body.appendChild(pill);
    }
    this.busyPill = pill;
    this.busyLabel = pill.querySelector(".owls-busy-label");
  }

  setBusyState(busy, label = "") {
    const isBusy = Boolean(busy);
    if (this.busyPill) {
      this.busyPill.classList.toggle("hidden", !isBusy);
      if (isBusy && this.busyLabel) {
        this.busyLabel.textContent = label || "Sincronizando con Ableton...";
      }
    }
    this.bankBtns?.forEach((btn) => { btn.disabled = isBusy; });
    if (this.btnDryBypass) this.btnDryBypass.disabled = isBusy;
  }

  syncRecentProfilesUI() {
    if (!this.recentProfilesList) return;
    this.recentProfilesList.innerHTML = "";
    const sessions = store.listSavedSessions().slice(0, 5);
    if (sessions.length === 0) {
      const empty = document.createElement("div");
      empty.className = "recent-profile-empty";
      empty.textContent = "Sin perfiles guardados aún";
      this.recentProfilesList.appendChild(empty);
      return;
    }

    sessions.forEach((sess) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "menu-item-btn recent-profile-item";
      btn.disabled = store.tracks.length === 0;
      btn.title = sess.previewNames || `${sess.trackCount} pistas`;

      const left = document.createElement("span");
      left.className = "recent-profile-name";
      left.textContent = `${sess.isCurrent ? "● " : ""}${sess.trackCount}p · ${sess.previewNames || "Sesión"}`;

      const right = document.createElement("span");
      right.className = "recent-profile-meta";
      right.textContent = sess.isCurrent
        ? "Actual"
        : sess.updatedAt
          ? new Date(sess.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
          : "";

      btn.append(left, right);
      btn.addEventListener("click", () => {
        this.closePopovers();
        store.loadSavedSessionByKey(sess.key);
      });
      this.recentProfilesList.appendChild(btn);
    });
  }

  updateMasterMeter() {
    if (!this.hudMeterL || !this.hudMeterR || !this.hudMasterDb) return;

    const realConnected = store.isAudioRealConnected();
    if (this.hudLiveBadge) {
      this.hudLiveBadge.classList.toggle("hidden", !realConnected);
      const isSilent = store.audioReal.status === "silent";
      this.hudLiveBadge.classList.toggle("is-silent", isSilent);
      this.hudLiveBadge.textContent = isSilent ? "🎙 SIL" : "🎙 LIVE";
    }
    this.btnMasterMeter?.classList.toggle("is-audio-live", realConnected);

    if (realConnected) {
      const rm = store.audioReal.metrics || {};
      const pctL = dbToMeterPct(rm.peakLDb);
      const pctR = dbToMeterPct(rm.peakRDb);

      this.hudMeterL.style.width = `${pctL.toFixed(1)}%`;
      this.hudMeterR.style.width = `${pctR.toFixed(1)}%`;

      if (!Number.isFinite(rm.peakDb) || rm.peakDb <= -59) {
        this.hudMasterDb.textContent = "-∞ dB";
      } else {
        this.hudMasterDb.textContent = `${rm.peakDb.toFixed(1)} dB`;
      }

      const isClip =
        (Number.isFinite(rm.truePeakDb) && rm.truePeakDb >= -0.1) ||
        (Number.isFinite(rm.peakDb) && rm.peakDb >= -0.1);
      this.hudMasterClip?.classList.toggle("hidden", !isClip);

      if (this.btnMasterMeter) {
        const stLufs = Number.isFinite(rm.shortTermLufs) ? `${rm.shortTermLufs.toFixed(1)} LUFS` : "-- LUFS";
        const momLufs = Number.isFinite(rm.momentaryLufs) ? `${rm.momentaryLufs.toFixed(1)} LUFS` : "--";
        const crest = rm.crestDb > 0.1 ? `${rm.crestDb.toFixed(1)} dB` : "--";
        const corr = Number.isFinite(rm.correlation)
          ? `${rm.correlation >= 0 ? "+" : ""}${rm.correlation.toFixed(2)}`
          : "--";
        const widthPct = Math.round(Math.min(150, (rm.stereoWidth || 0) * 100));
        this.btnMasterMeter.title =
          `🎙 LIVE · ${store.audioReal.deviceLabel || "Audio Real"}\n` +
          `Peak: ${this.hudMasterDb.textContent} · ST: ${stLufs} (Mom: ${momLufs})\n` +
          `Crest: ${crest} · Corr: ${corr} · Ancho M/S: ${widthPct}%\n` +
          `Clic para abrir Espacio & LUFS`;
      }
      return;
    }

    const m = store.masterStats || {};

    if (!m.connected) {
      this.hudMeterL.style.width = "0%";
      this.hudMeterR.style.width = "0%";
      this.hudMasterDb.textContent = "-- dB";
      this.hudMasterClip?.classList.add("hidden");
      return;
    }

    const fallbackPct = Number.isFinite(m.peakDb)
      ? dbToMeterPct(m.peakDb)
      : rawToMeterPct(m.rawMeterMax);

    const pctL = typeof m.rawLeft === "number"
      ? rawToMeterPct(m.rawLeft)
      : Number.isFinite(m.peakDbL)
        ? dbToMeterPct(m.peakDbL)
        : fallbackPct;

    const pctR = typeof m.rawRight === "number"
      ? rawToMeterPct(m.rawRight)
      : Number.isFinite(m.peakDbR)
        ? dbToMeterPct(m.peakDbR)
        : fallbackPct;

    this.hudMeterL.style.width = `${pctL.toFixed(1)}%`;
    this.hudMeterR.style.width = `${pctR.toFixed(1)}%`;

    if (!Number.isFinite(m.peakDb) || m.peakDb <= -59) {
      this.hudMasterDb.textContent = "-∞ dB";
    } else {
      this.hudMasterDb.textContent = `${m.peakDb.toFixed(1)} dB`;
    }

    this.hudMasterClip?.classList.toggle("hidden", !m.clipping);
    if (this.btnMasterMeter) {
      const lufsTxt = Number.isFinite(m.shortTermLufs) && m.shortTermLufs >= -55
        ? `~${m.shortTermLufs.toFixed(1)} LUFS`
        : "-- LUFS";
      this.btnMasterMeter.title = `Master: ${this.hudMasterDb.textContent} (${lufsTxt}) · Clic para abrir Espacio & LUFS`;
    }
  }

  syncViewModeUI() {
    this.viewModeBtns.forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.view === store.viewMode);
    });

    if (store.viewMode !== "eq") {
      this.eqBanner.classList.add("hidden");
    } else {
      const topEl = document.querySelector(".hud-top");
      if (topEl) {
        this.eqBanner.style.top = `${topEl.offsetTop + topEl.offsetHeight + 8}px`;
      }

      this.eqBanner.classList.remove("hidden");
      const item = store.getSelectedTracks()[0];
      if (!item) {
        this.eqBanner.className = "eq-banner warn";
        this.eqBanner.textContent = "🎛️ EQ Window — Seleccioná una pista de la lista para ver/editar su EQ Eight";
      } else if (!item.eq?.hasDevice) {
        this.eqBanner.className = "eq-banner warn";
        this.eqBanner.textContent = `⚠️ "${item.name}" no tiene EQ Eight en Ableton (agregalo y tocá ↻ o reseleccioná)`;
      } else {
        this.eqBanner.className = "eq-banner";
        this.eqBanner.textContent = `🎛️ EQ Window: ${item.name} — Arrastrá X: Cut/Boost · Shift+Drag: Hz · Rueda: Q · Clic Der: On/Off`;
      }
    }

    this.syncMacroBreadcrumbUI();
  }

  syncMacroBreadcrumbUI() {
    if (!this.macroBreadcrumb) return;
    const isMacroDrill = store.viewMode === "macro" && Boolean(store.expandedMacroId);
    const node = isMacroDrill ? store.getMacroNodeById(store.expandedMacroId) : null;

    if (!node) {
      this.macroBreadcrumb.classList.add("hidden");
      return;
    }

    const topEl = document.querySelector(".hud-top");
    if (topEl) {
      this.macroBreadcrumb.style.top = `${topEl.offsetTop + topEl.offsetHeight + 8}px`;
    }
    this.macroBreadcrumb.style.display = "flex";
    this.macroBreadcrumb.style.alignItems = "center";
    this.macroBreadcrumb.style.gap = "10px";
    this.macroBreadcrumb.classList.remove("hidden");

    const kindLabel = node.kind === "bus" ? "Bus" : "Grupo Virtual";
    if (this.macroBreadcrumbTrail) {
      this.macroBreadcrumbTrail.textContent = `Macro › ${node.name} (${node.activeChildCount}p · ${kindLabel}) · Esc para volver`;
    }
    if (this.btnMacroGhosts) {
      const ghostsOn = store.settings.macroContextGhosts !== false;
      this.btnMacroGhosts.classList.toggle("active", ghostsOn);
      this.btnMacroGhosts.textContent = ghostsOn ? "👻 Contexto: ON" : "👻 Contexto: OFF";
    }
  }

  syncAbRefUI() {
    if (!this.btnAbRef) return;
    const hasRef = store.hasReferenceTracks();
    const visible = hasRef || store.isAbRefActive;
    this.btnAbRef.classList.toggle("hidden", !visible);
    this.btnAbRef.classList.toggle("active", store.isAbRefActive);
    this.btnAbRef.classList.toggle("dry-on", store.isAbRefActive);
    this.btnAbRef.textContent = store.isAbRefActive ? "⇄ En Ref (volver)" : "⇄ A/B Ref";
    this.btnAbRef.title = store.isAbRefActive
      ? "Volver a tu mezcla restaurando los Solos y Mutes anteriores"
      : "Escuchar pista de Referencia en Solo sin desarmar tus Solos/Mutes actuales";
  }

  setStatus(state, text) {
    this.statusDot.className = "dot" + (state === "ok" ? " ok" : state === "err" ? " err" : "");
    this.statusText.textContent = text;
  }

  syncPlayUI() {
    this.btnPlay.textContent = store.isPlaying ? "⏸ Pause" : "▶ Play";
    this.btnPlay.classList.toggle("playing", store.isPlaying);
  }

  syncHistoryUI() {
    const noUndo = !store.canUndo();
    const noRedo = !store.canRedo();
    this.btnUndo.disabled = noUndo;
    this.btnRedo.disabled = noRedo;
    if (this.btnMenuUndo) this.btnMenuUndo.disabled = noUndo;
    if (this.btnMenuRedo) this.btnMenuRedo.disabled = noRedo;
  }

  hasOpenPopover() {
    const popovers = [
      this.filePopover,
      this.editPopover,
      this.windowsPopover,
      this.helpPopover,
      this.shortcutsPopover,
      this.layersPopover,
    ];
    return popovers.some((p) => Boolean(p && !p.classList.contains("hidden")));
  }

  closePopovers() {
    [
      this.filePopover,
      this.editPopover,
      this.windowsPopover,
      this.helpPopover,
      this.shortcutsPopover,
      this.layersPopover,
    ].forEach((p) => p?.classList.add("hidden"));

    [
      this.btnFileMenu,
      this.btnEditMenu,
      this.btnWindowsMenu,
      this.btnHelpMenu,
      this.btnShortcutsQuick,
      this.btnLayersMenu,
    ].forEach((b) => b?.classList.remove("active"));
  }

  syncWindowsMenuUI() {
    if (!this.windowManager) return;
    this.winToggleInputs.forEach((inp) => {
      inp.checked = this.windowManager.isWindowOpen(inp.dataset.winToggle);
    });
    this.panelToggleInputs.forEach((inp) => {
      inp.checked = this.windowManager.isSidebarPanelVisible(inp.dataset.panelToggle);
    });
  }

  syncSettingsUI() {
    const zMode = store.settings.zMode;
    this.btnZMode.textContent =
      zMode === "depth" ? "Eje Z: True Depth" : zMode === "spatial" ? "Eje Z: Reverb" : "Eje Z: Volumen";
    this.btnZMode.classList.toggle("active-toggle", zMode === "depth");
    this.btnAutoSize.classList.toggle("active", store.settings.autoSize);

    this.layerInputs.forEach((inp) => {
      const key = inp.dataset.layerSetting;
      if (!key) return;
      if (key === "autoFadeSilent") inp.checked = Boolean(store.settings[key]);
      else inp.checked = store.settings[key] !== false;
    });
  }

  syncBanksUI() {
    this.bankBtns.forEach((btn) => {
      const slot = btn.dataset.bank;
      const hasData = Boolean(store.banks[slot]);
      const isActive = store.activeBank === slot && !store.isDryBypass;
      btn.classList.toggle("has-data", hasData);
      btn.classList.toggle("active", isActive);
      btn.title = isActive
        ? `Banco ${slot} (activo) — Tus cambios se guardan en ${slot} al pasar a otro banco`
        : hasData
          ? `Banco ${slot} (guardado) — Clic: cambiar a ${slot} · Shift+Clic / Der: copiar mezcla actual a ${slot}`
          : `Banco ${slot} (vacío) — Clic para crear ${slot} desde la mezcla actual`;
    });
    this.btnDryBypass.classList.toggle("active", store.isDryBypass);
    this.btnDryBypass.classList.toggle("dry-on", store.isDryBypass);
  }

  syncFlashUI() {
    if (this.chkFlashFreeze) this.chkFlashFreeze.checked = Boolean(store.flashFreeze);
    if (this.btnLayersMenu) {
      this.btnLayersMenu.textContent = store.flashFreeze ? "👁 Capas ❄ ▾" : "👁 Capas ▾";
    }
    if (this.btnAutoSize) {
      this.btnAutoSize.textContent = store.flashFreeze ? "Auto-Size ❄" : "Auto-Size";
    }
  }

  toggleSidebar() {
    const hidden = document.body.classList.toggle("sidebar-hidden");
    this.btnToggleSidebar.classList.toggle("active", hidden);
    window.dispatchEvent(new Event("resize"));
  }

  syncMasterMonoUI() {
    if (!this.btnMasterMono) return;
    const mm = store.masterMono || {};
    const connected = Boolean(mm.connected);
    const active = Boolean(mm.active);

    this.btnMasterMono.classList.toggle("mono-on", active);
    this.btnMasterMono.classList.toggle("mono-unlinked", !connected);
    this.btnMasterMono.textContent = active ? "MONO ON" : "MONO";
    this.btnMasterMono.title = connected
      ? active
        ? `Escucha en MONO activa (${mm.deviceName || "Utility"} en Master) · Clic para volver a Estéreo`
        : `MONO Check (${mm.deviceName || "Utility"} en Master) · Clic para escuchar en Mono`
      : "MONO Check: agregá un Utility nativo en el Master de Ableton y tocá ↻";
  }

  _showMonoToast(msg) {
    if (this.busyPill && this.busyLabel) {
      clearTimeout(this._monoToastTimer);
      this.busyLabel.textContent = msg;
      const sp = this.busyPill.querySelector(".owls-spinner");
      if (sp) sp.style.display = "none";
      this.busyPill.classList.remove("hidden");
      this._monoToastTimer = setTimeout(() => {
        this.busyPill?.classList.add("hidden");
        if (sp) sp.style.display = "";
      }, 4200);
    }
  }
};