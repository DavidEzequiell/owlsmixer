import { SKINS } from "../data/skins.js";
import { ROLES } from "../data/roles.js";
import { COLOR_TEMPLATES, resolveColorTemplateMap } from "../data/colorTemplates.js";
import { store, APP_VERSION } from "../store.js";
import { GRAPHICS_QUALITY_PRESETS } from "../scene/Stage3D.js";
import { abletonService } from "../services/abletonService.js";
import { audioAnalyzerService } from "../services/audioAnalyzerService.js";

export class SettingsModalUI {
  constructor() {
    this.backdrop = document.getElementById("settings-modal");
    this.btnClose = document.getElementById("btn-close-settings");
    this.tabs = document.querySelectorAll("#settings-modal .tab-btn");
    this.tabPanels = {
      prefs: document.getElementById("tab-prefs"),
      manual: document.getElementById("tab-manual"),
      guide: document.getElementById("tab-guide"),
      about: document.getElementById("tab-about"),
    };

    // Controles de Preferencias
    this.optSkin = document.getElementById("opt-skin");
    this.optGraphicsQuality = document.getElementById("opt-graphics-quality");
    this.optVolUnit = document.getElementById("opt-vol-unit");
    this.optZMode = document.getElementById("opt-z-mode");
    this.optReverbCubes = document.getElementById("opt-show-reverb-cubes");
    this.optVolLevels = document.getElementById("opt-show-vol-levels");
    this.optFreqBands = document.getElementById("opt-show-freq-bands");
    this.optFloorShadows = document.getElementById("opt-show-floor-shadows");
    this.optDropLines = document.getElementById("opt-show-drop-lines");
    this.optTrackIcons = document.getElementById("opt-show-track-icons");
    this.optTrackNames = document.getElementById("opt-show-track-names");
    this.optEqTips = document.getElementById("opt-show-eq-tips");
    this.optFreqSizing = document.getElementById("opt-freq-sizing");
    this.optAutoSize = document.getElementById("opt-auto-size");
    this.optHideEmptyTracks = document.getElementById("opt-hide-empty-tracks");
    this.optAutoFadeSilent = document.getElementById("opt-auto-fade-silent");
    this.optPresetRelativeVol = document.getElementById("opt-preset-relative-vol");

    // Templates de colores
    this.selColorTemplate = document.getElementById("opt-color-template");
    this.colorTemplateDesc = document.getElementById("opt-color-tpl-desc");
    this.colorRolesGrid = document.getElementById("opt-color-roles-grid");
    this.btnApplyColorTemplate = document.getElementById("btn-apply-color-template");
    this.btnResetCustomColors = document.getElementById("btn-reset-custom-colors");
    this.colorStatusEl = document.getElementById("opt-color-status");

    // Perfiles de sesión
    this.sessionsListEl = document.getElementById("opt-sessions-list");
    this.btnClearSession = document.getElementById("btn-clear-current-session");
    this.btnClearAllSessions = document.getElementById("btn-clear-all-sessions");
    this.sessionStatusEl = document.getElementById("opt-session-status");

    // Despeja el Dock inferior manteniendo Auto-Size en Opciones
    document.getElementById("btn-auto-size")?.classList.add("hidden");

    // Acerca de + Easter Egg David Gibson VHS
    this.aboutVersionPill = document.getElementById("about-version-pill");
    this.btnAboutEasterEgg = document.getElementById("btn-about-easter-egg");
    this.versionBtn = document.getElementById("app-version-egg");
    this.eggPanel = document.getElementById("easter-egg-panel");
    this.btnEggSkin97 = document.getElementById("btn-egg-skin97");
    this.eggClicks = 0;
    this.eggTimer = null;

    if (this.versionBtn) this.versionBtn.textContent = `v${APP_VERSION}`;
    if (this.aboutVersionPill) this.aboutVersionPill.textContent = `v${APP_VERSION}`;

    this.populateSkins();
    this.populateGraphicsQuality();
    this.populateColorTemplates();

    this.btnClose.addEventListener("click", () => this.close());
    this.backdrop.addEventListener("click", (e) => {
      if (e.target === this.backdrop) this.close();
    });

    this.tabs.forEach((btn) => {
      btn.addEventListener("click", () => this.setActiveTab(btn.dataset.tab));
    });

    this.optSkin.addEventListener("change", () => {
      this.optSkin.blur();
      store.updateSettings({ skin: this.optSkin.value });
    });
    this.optGraphicsQuality?.addEventListener("change", () => {
      this.optGraphicsQuality.blur();
      store.updateSettings({ graphicsQuality: this.optGraphicsQuality.value });
    });
    this.optVolUnit.addEventListener("change", () => store.updateSettings({ volUnit: this.optVolUnit.value }));
    this.optZMode.addEventListener("change", () => store.updateSettings({ zMode: this.optZMode.value }));
    this.optReverbCubes.addEventListener("change", () => store.updateSettings({ showReverbCubes: this.optReverbCubes.checked }));
    this.optVolLevels.addEventListener("change", () => store.updateSettings({ showVolLevels: this.optVolLevels.checked }));
    this.optFreqBands.addEventListener("change", () => store.updateSettings({ showFreqBands: this.optFreqBands.checked }));
    this.optFloorShadows.addEventListener("change", () => store.updateSettings({ showFloorShadows: this.optFloorShadows.checked }));
    this.optDropLines.addEventListener("change", () => store.updateSettings({ showDropLines: this.optDropLines.checked }));
    this.optTrackIcons?.addEventListener("change", () => store.updateSettings({ showTrackIcons: this.optTrackIcons.checked }));
    this.optTrackNames?.addEventListener("change", () => store.updateSettings({ showTrackNames: this.optTrackNames.checked }));
    this.optEqTips.addEventListener("change", () => store.updateSettings({ showEqTips: this.optEqTips.checked }));
    this.optFreqSizing.addEventListener("change", () => store.updateSettings({ freqSizing: this.optFreqSizing.checked }));
    this.optAutoSize?.addEventListener("change", () => store.updateSettings({ autoSize: this.optAutoSize.checked }));
    this.optHideEmptyTracks?.addEventListener("change", () => store.updateSettings({ hideEmptyTracks: this.optHideEmptyTracks.checked }));
    this.optAutoFadeSilent?.addEventListener("change", () => store.updateSettings({ autoFadeSilent: this.optAutoFadeSilent.checked }));
    this.optPresetRelativeVol?.addEventListener("change", () => store.updateSettings({ presetRelativeVol: this.optPresetRelativeVol.checked }));

    this.selColorTemplate?.addEventListener("change", () => {
      this.selColorTemplate.blur();
      store.updateSettings({ colorTemplate: this.selColorTemplate.value });
      this.renderColorTemplatePreview();
    });

    this.btnApplyColorTemplate?.addEventListener("click", async () => {
      this.btnApplyColorTemplate.blur();
      const tplKey = store.settings.colorTemplate || "art_of_mixing";
      const map = resolveColorTemplateMap(tplKey, store.settings.customRoleColors);
      this.btnApplyColorTemplate.disabled = true;
      try {
        const count = await abletonService.applyColorTemplate(map, { includeBuses: false });
        if (this.colorStatusEl) {
          this.colorStatusEl.textContent = count > 0
            ? `✓ Colores aplicados a ${count} pistas (Ctrl+Z para deshacer).`
            : "Sin pistas desbloqueadas para recolorear.";
        }
      } finally {
        this.btnApplyColorTemplate.disabled = false;
      }
    });

    this.btnResetCustomColors?.addEventListener("click", () => {
      this.btnResetCustomColors.blur();
      store.updateSettings({ customRoleColors: {} });
      this.renderColorTemplatePreview();
      if (this.colorStatusEl) this.colorStatusEl.textContent = "Colores personalizados restablecidos a Gibson.";
    });

    this.btnClearSession?.addEventListener("click", () => {
      this.btnClearSession.blur();
      if (!confirm("¿Borrar el perfil autoguardado del proyecto actual? (No toca nada en Ableton Live.)")) return;
      store.clearCurrentSavedSession();
      this.syncSessionControls("✓ Perfil actual eliminado.");
    });

    this.btnClearAllSessions?.addEventListener("click", () => {
      this.btnClearAllSessions.blur();
      if (!confirm("¿Borrar TODOS los perfiles autoguardados del navegador?")) return;
      store.clearAllSavedSessions();
      this.syncSessionControls("✓ Todos los perfiles guardados fueron eliminados.");
    });

    store.on("settings", () => {
      if (this.isOpen()) this.syncFromStore();
    });
    store.on("session-autosaved", () => { if (this.isOpen()) this.syncSessionControls(); });
    store.on("session-cleared", () => { if (this.isOpen()) this.syncSessionControls(); });

    store.on("audio-real-state", () => this.syncAudioRealUI());
    store.on("audio-real-devices", () => this.populateAudioDevices());
    store.on("audio-real-frame", (metrics) => {
      if (this.isOpen()) this.updateAudioRealMeter(metrics);
    });

    this.initAudioRealSection();
    this.initEasterEgg();
    this.syncFromStore();
  }

  setActiveTab(key = "prefs") {
    const valid = this.tabPanels[key] ? key : "prefs";
    this.tabs.forEach((b) => b.classList.toggle("active", b.dataset.tab === valid));
    Object.entries(this.tabPanels).forEach(([k, panel]) => {
      panel?.classList.toggle("hidden", k !== valid);
    });
  }

  populateColorTemplates() {
    if (!this.selColorTemplate) return;
    this.selColorTemplate.innerHTML = "";
    const cur = store.settings.colorTemplate || "art_of_mixing";
    Object.entries(COLOR_TEMPLATES).forEach(([key, tpl]) => {
      const opt = document.createElement("option");
      opt.value = key;
      opt.textContent = tpl.name;
      if (key === cur) opt.selected = true;
      this.selColorTemplate.appendChild(opt);
    });
    this.renderColorTemplatePreview();
  }

  renderColorTemplatePreview() {
    if (!this.colorRolesGrid) return;
    const tplKey = store.settings.colorTemplate || "art_of_mixing";
    const tpl = COLOR_TEMPLATES[tplKey] || COLOR_TEMPLATES.art_of_mixing;
    const map = resolveColorTemplateMap(tplKey, store.settings.customRoleColors);
    const isCustom = tplKey === "custom";

    if (this.colorTemplateDesc) this.colorTemplateDesc.textContent = tpl.desc || "";
    this.btnResetCustomColors?.classList.toggle("hidden", !isCustom);

    this.colorRolesGrid.innerHTML = "";
    const editableRoles = Object.entries(ROLES).filter(([k]) => k !== "bus");

    for (const [roleKey, roleCfg] of editableRoles) {
      const hex = map[roleKey] || "#3b82f6";
      const cell = document.createElement("label");
      cell.style.cssText =
        "display:flex;align-items:center;gap:6px;padding:3px 6px;border-radius:4px;" +
        "border:1px solid var(--border, rgba(148,163,184,0.22));font-size:10.5px;" +
        (isCustom ? "cursor:pointer;" : "opacity:0.92;");

      const inp = document.createElement("input");
      inp.type = "color";
      inp.value = hex;
      inp.style.cssText = "width:18px;height:18px;padding:0;border:none;background:transparent;cursor:pointer;";
      inp.title = isCustom
        ? `Elegir color para ${roleCfg.label}`
        : `Cambiar color (pasa automáticamente a Personalizado)`;

      inp.addEventListener("change", () => {
        const nextCustom = {
          ...resolveColorTemplateMap(tplKey, store.settings.customRoleColors),
          [roleKey]: inp.value,
        };
        store.updateSettings({ colorTemplate: "custom", customRoleColors: nextCustom });
        if (this.selColorTemplate) this.selColorTemplate.value = "custom";
        this.renderColorTemplatePreview();
      });

      const span = document.createElement("span");
      span.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
      span.textContent = roleCfg.label;

      cell.append(inp, span);
      this.colorRolesGrid.appendChild(cell);
    }
  }

  syncSessionControls(customMsg = "") {
    const sessions = store.listSavedSessions();
    const count = sessions.length;

    if (this.btnClearAllSessions) {
      this.btnClearAllSessions.textContent = `Borrar todos (${count})`;
      this.btnClearAllSessions.disabled = count === 0;
    }
    if (this.btnClearSession) {
      const hasCurrent = sessions.some((s) => s.isCurrent);
      this.btnClearSession.disabled = !hasCurrent;
    }
    if (this.sessionStatusEl) {
      if (customMsg) {
        this.sessionStatusEl.textContent = customMsg;
      } else {
        const lastStr = store.lastAutosaveAt
          ? `Último guardado: ${new Date(store.lastAutosaveAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
          : "Sin autoguardado activo en el proyecto actual";
        this.sessionStatusEl.textContent = `${lastStr} · ${count} perfil(es) en este navegador.`;
      }
    }

    if (!this.sessionsListEl) return;
    this.sessionsListEl.innerHTML = "";
    if (count === 0) return;

    for (const s of sessions) {
      const itemRow = document.createElement("div");
      itemRow.style.cssText =
        "display:flex;align-items:center;gap:6px;padding:4px 6px;border-radius:5px;" +
        "border:1px solid var(--border, rgba(148,163,184,0.22));font-size:11px;";

      const dt = s.updatedAt ? new Date(s.updatedAt) : null;
      const dateStr = dt
        ? `${dt.toLocaleDateString([], { day: "2-digit", month: "2-digit" })} ${dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
        : "";

      const info = document.createElement("div");
      info.style.cssText = "flex:1;min-width:0;overflow:hidden;";
      const topLine = document.createElement("div");
      topLine.style.cssText = "font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
      topLine.textContent = `${s.isCurrent ? "● Actual · " : ""}${s.trackCount} pistas · ${dateStr}`;
      const subLine = document.createElement("div");
      subLine.style.cssText = "font-size:10px;opacity:0.72;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
      subLine.textContent = s.previewNames || "(sin nombres)";
      info.append(topLine, subLine);
      itemRow.appendChild(info);

      if (!s.isCurrent && store.tracks.length > 0) {
        const btnApply = document.createElement("button");
        btnApply.type = "button";
        btnApply.className = "mini-btn";
        btnApply.textContent = "Aplicar";
        btnApply.title = "Recuperar roles 3D, bancos y escenas de este perfil sobre el proyecto abierto";
        btnApply.addEventListener("click", () => {
          btnApply.blur();
          if (store.loadSavedSessionByKey(s.key)) {
            this.syncSessionControls("✓ Perfil aplicado al proyecto actual.");
          }
        });
        itemRow.appendChild(btnApply);
      }

      const btnDel = document.createElement("button");
      btnDel.type = "button";
      btnDel.className = "icon-btn";
      btnDel.textContent = "×";
      btnDel.title = "Eliminar este perfil guardado";
      btnDel.addEventListener("click", () => {
        btnDel.blur();
        store.deleteSavedSession(s.key);
        this.syncSessionControls();
      });
      itemRow.appendChild(btnDel);

      this.sessionsListEl.appendChild(itemRow);
    }
  }

  populateGraphicsQuality() {
    if (!this.optGraphicsQuality) return;
    this.optGraphicsQuality.innerHTML = "";
    const cur = store.settings.graphicsQuality || "balanced";
    Object.entries(GRAPHICS_QUALITY_PRESETS).forEach(([key, cfg]) => {
      const opt = document.createElement("option");
      opt.value = key;
      opt.textContent = cfg.label;
      if (key === cur) opt.selected = true;
      this.optGraphicsQuality.appendChild(opt);
    });
  }

  toggleEasterEggPanel(forceOpen = null) {
    if (!this.eggPanel) return;
    const willOpen = forceOpen !== null ? forceOpen : this.eggPanel.classList.contains("hidden");
    this.eggPanel.classList.toggle("hidden", !willOpen);
    if (this.versionBtn) {
      this.versionBtn.textContent = willOpen ? "📼 VHS '97" : `v${APP_VERSION}`;
    }
    if (willOpen) {
      this.eggPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }

  initEasterEgg() {
    this.btnAboutEasterEgg?.addEventListener("click", () => {
      this.btnAboutEasterEgg.blur();
      this.toggleEasterEggPanel();
    });

    this.versionBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.versionBtn.blur();
      clearTimeout(this.eggTimer);
      this.eggClicks += 1;

      if (this.eggClicks >= 5) {
        this.eggClicks = 0;
        this.toggleEasterEggPanel();
        return;
      }

      if (this.eggClicks >= 2) {
        this.versionBtn.textContent = `📼 ${this.eggClicks}/5`;
      }

      this.eggTimer = setTimeout(() => {
        this.eggClicks = 0;
        if (this.eggPanel?.classList.contains("hidden")) {
          this.versionBtn.textContent = `v${APP_VERSION}`;
        }
      }, 2600);
    });

    this.btnEggSkin97?.addEventListener("click", () => {
      this.btnEggSkin97.blur();
      store.updateSettings({ skin: "gibson_90s" });
    });
  }

  populateSkins() {
    this.optSkin.innerHTML = "";
    Object.entries(SKINS).forEach(([key, sk]) => {
      const opt = document.createElement("option");
      opt.value = key;
      opt.textContent = sk.name;
      if (key === store.settings.skin) opt.selected = true;
      this.optSkin.appendChild(opt);
    });
  }

  isOpen() {
    return !this.backdrop.classList.contains("hidden");
  }

  open(tab = "prefs") {
    this.syncFromStore();
    this.syncAudioRealUI();
    audioAnalyzerService.listInputDevices().catch(() => {});
    this.setActiveTab(tab);
    this.backdrop.classList.remove("hidden");
  }

  close() {
    this.backdrop.classList.add("hidden");
  }

  syncFromStore() {
    const s = store.settings;
    this.optSkin.value = s.skin;
    if (this.optGraphicsQuality) this.optGraphicsQuality.value = s.graphicsQuality || "balanced";
    this.optVolUnit.value = s.volUnit;
    this.optZMode.value = s.zMode;
    this.optReverbCubes.checked = s.showReverbCubes;
    this.optVolLevels.checked = s.showVolLevels;
    this.optFreqBands.checked = s.showFreqBands;
    this.optFloorShadows.checked = s.showFloorShadows !== false;
    this.optDropLines.checked = s.showDropLines !== false;
    if (this.optTrackIcons) this.optTrackIcons.checked = s.showTrackIcons !== false;
    if (this.optTrackNames) this.optTrackNames.checked = s.showTrackNames !== false;
    this.optEqTips.checked = s.showEqTips;
    this.optFreqSizing.checked = s.freqSizing;
    if (this.optAutoSize) this.optAutoSize.checked = s.autoSize !== false;
    if (this.optHideEmptyTracks) this.optHideEmptyTracks.checked = s.hideEmptyTracks !== false;
    if (this.optAutoFadeSilent) this.optAutoFadeSilent.checked = Boolean(s.autoFadeSilent);
    if (this.optPresetRelativeVol) this.optPresetRelativeVol.checked = Boolean(s.presetRelativeVol);
    if (this.selColorTemplate) this.selColorTemplate.value = s.colorTemplate || "art_of_mixing";
    this.renderColorTemplatePreview();
    this.syncSessionControls();
  }
  initAudioRealSection() {
    const prefsPanel = this.tabPanels.prefs;
    if (!prefsPanel || document.getElementById("opt-audio-real-section")) return;

    const section = document.createElement("div");
    section.id = "opt-audio-real-section";
    section.style.cssText =
      "margin-bottom:14px;padding:10px 12px;border-radius:8px;" +
      "border:1px solid var(--border, rgba(148,163,184,0.24));" +
      "background:rgba(15,23,42,0.28);display:flex;flex-direction:column;gap:8px;";

    section.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <div style="font-size:12px;font-weight:700;letter-spacing:0.2px;">
          Audio Real (Web Audio / Loopback)
        </div>
        <span id="opt-audio-status-badge" style="font-size:10.5px;font-weight:600;padding:2px 8px;border-radius:999px;border:1px solid rgba(148,163,184,0.3);color:#94a3b8;">
          ● Desconectado
        </span>
      </div>

      <div style="font-size:10.5px;opacity:0.78;line-height:1.35;">
        Elegí el Loopback de tu interfaz, Stereo Mix o cable virtual donde entra el Master de Ableton (sin cancelación de eco, ruido ni AGC).
      </div>

      <div style="display:flex;align-items:center;gap:6px;">
        <select id="opt-audio-device" style="flex:1;min-width:0;height:28px;font-size:11.5px;border-radius:5px;padding:0 6px;"></select>
        <button type="button" id="btn-audio-refresh" class="icon-btn" title="Actualizar lista de entradas de audio">↻</button>
        <button type="button" id="btn-audio-toggle" class="mini-btn" style="min-width:92px;font-weight:600;">Conectar</button>
      </div>

      <div id="opt-audio-meter-box" style="display:flex;flex-direction:column;gap:4px;padding:6px 8px;border-radius:6px;background:rgba(2,6,23,0.38);border:1px solid rgba(148,163,184,0.14);">
        <div style="display:flex;align-items:center;gap:6px;font-size:10px;">
          <span style="width:12px;opacity:0.75;font-weight:700;">L</span>
          <div style="flex:1;height:7px;border-radius:4px;background:rgba(148,163,184,0.15);overflow:hidden;">
            <div id="opt-audio-meter-l" style="width:0%;height:100%;background:linear-gradient(90deg,#22c55e 0%,#eab308 78%,#ef4444 96%);transition:width 45ms linear;"></div>
          </div>
          <span id="opt-audio-peak-l" style="width:46px;text-align:right;font-variant-numeric:tabular-nums;opacity:0.8;">-∞ dB</span>
        </div>
        <div style="display:flex;align-items:center;gap:6px;font-size:10px;">
          <span style="width:12px;opacity:0.75;font-weight:700;">R</span>
          <div style="flex:1;height:7px;border-radius:4px;background:rgba(148,163,184,0.15);overflow:hidden;">
            <div id="opt-audio-meter-r" style="width:0%;height:100%;background:linear-gradient(90deg,#22c55e 0%,#eab308 78%,#ef4444 96%);transition:width 45ms linear;"></div>
          </div>
          <span id="opt-audio-peak-r" style="width:46px;text-align:right;font-variant-numeric:tabular-nums;opacity:0.8;">-∞ dB</span>
        </div>
        <div id="opt-audio-quick-readout" style="display:flex;justify-content:space-between;gap:8px;font-size:10px;opacity:0.78;padding-top:2px;font-variant-numeric:tabular-nums;">
          <span>LUFS: --</span>
          <span>Crest: --</span>
          <span>Corr: --</span>
          <span>Ancho M/S: --</span>
        </div>
      </div>

      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding-top:2px;border-top:1px solid rgba(148,163,184,0.14);">
        <input type="file" id="opt-audio-file-input" accept="audio/*" class="hidden" />
        <button type="button" id="btn-audio-load-file" class="mini-btn" title="Analizar un WAV/MP3 local (útil para Modo Demo o prueba rápida)">
          Probar audio local
        </button>
        <button type="button" id="btn-audio-file-play" class="mini-btn hidden">⏸ Pausa</button>
        <label id="opt-audio-file-monitor-wrap" class="hidden" style="display:inline-flex;align-items:center;gap:4px;font-size:10.5px;cursor:pointer;">
          <input type="checkbox" id="opt-audio-file-monitor" />
          <span>Escuchar</span>
        </label>
        <span id="opt-audio-source-info" style="flex:1;min-width:110px;font-size:10px;opacity:0.75;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:right;"></span>
      </div>

      <div id="opt-audio-error" class="hidden" style="font-size:10.5px;color:#f87171;"></div>
    `;

    prefsPanel.prepend(section);

    this.audioStatusBadge = section.querySelector("#opt-audio-status-badge");
    this.selAudioDevice = section.querySelector("#opt-audio-device");
    this.btnAudioRefresh = section.querySelector("#btn-audio-refresh");
    this.btnAudioToggle = section.querySelector("#btn-audio-toggle");
    this.audioMeterL = section.querySelector("#opt-audio-meter-l");
    this.audioMeterR = section.querySelector("#opt-audio-meter-r");
    this.audioPeakL = section.querySelector("#opt-audio-peak-l");
    this.audioPeakR = section.querySelector("#opt-audio-peak-r");
    this.audioQuickReadout = section.querySelector("#opt-audio-quick-readout");
    this.audioFileInput = section.querySelector("#opt-audio-file-input");
    this.btnAudioLoadFile = section.querySelector("#btn-audio-load-file");
    this.btnAudioFilePlay = section.querySelector("#btn-audio-file-play");
    this.audioFileMonitorWrap = section.querySelector("#opt-audio-file-monitor-wrap");
    this.chkAudioFileMonitor = section.querySelector("#opt-audio-file-monitor");
    this.audioSourceInfo = section.querySelector("#opt-audio-source-info");
    this.audioErrorEl = section.querySelector("#opt-audio-error");

    this.btnAudioRefresh.addEventListener("click", async () => {
      this.btnAudioRefresh.blur();
      await audioAnalyzerService.listInputDevices();
      this.populateAudioDevices();
    });

    this.selAudioDevice.addEventListener("change", async () => {
      this.selAudioDevice.blur();
      const id = this.selAudioDevice.value;
      store.updateSettings({ audioInputDeviceId: id });
      if (store.isAudioRealConnected() && store.audioReal.sourceType === "device") {
        await audioAnalyzerService.connectInputDevice(id);
      }
    });

    this.btnAudioToggle.addEventListener("click", async () => {
      this.btnAudioToggle.blur();
      if (store.isAudioRealConnected()) {
        audioAnalyzerService.disconnect();
        return;
      }
      this.btnAudioToggle.disabled = true;
      try {
        await audioAnalyzerService.connectInputDevice(this.selAudioDevice.value || "");
      } finally {
        this.btnAudioToggle.disabled = false;
        this.syncAudioRealUI();
      }
    });

    this.btnAudioLoadFile.addEventListener("click", () => {
      this.btnAudioLoadFile.blur();
      this.audioFileInput.value = "";
      this.audioFileInput.click();
    });

    this.audioFileInput.addEventListener("change", async () => {
      const file = this.audioFileInput.files?.[0];
      if (!file) return;
      await audioAnalyzerService.connectLocalFile(file);
      this.syncAudioRealUI();
    });

    this.btnAudioFilePlay.addEventListener("click", async () => {
      this.btnAudioFilePlay.blur();
      await audioAnalyzerService.toggleFilePlayback();
      this.syncAudioRealUI();
    });

    this.chkAudioFileMonitor.addEventListener("change", () => {
      audioAnalyzerService.setFileMonitorMuted(!this.chkAudioFileMonitor.checked);
    });

    this.populateAudioDevices();
    this.syncAudioRealUI();
  }

  populateAudioDevices() {
    if (!this.selAudioDevice) return;
    const devices = audioAnalyzerService.getCachedDevices();
    const preferred = store.audioReal.deviceId || store.settings.audioInputDeviceId || "";

    this.selAudioDevice.innerHTML = "";
    const defOpt = document.createElement("option");
    defOpt.value = "";
    defOpt.textContent = "Predeterminado del sistema";
    this.selAudioDevice.appendChild(defOpt);

    for (const d of devices) {
      const opt = document.createElement("option");
      opt.value = d.deviceId;
      opt.textContent = d.label;
      if (preferred && d.deviceId === preferred) opt.selected = true;
      this.selAudioDevice.appendChild(opt);
    }
  }

  syncAudioRealUI() {
    if (!this.audioStatusBadge) return;
    const st = store.audioReal;
    const connected = store.isAudioRealConnected();
    const isFile = connected && st.sourceType === "file";

    const badgeMap = {
      disconnected: { text: "● Desconectado", color: "#94a3b8", border: "rgba(148,163,184,0.3)" },
      connecting:   { text: "● Conectando...", color: "#38bdf8", border: "rgba(56,189,248,0.45)" },
      connected:    { text: "● Conectado", color: "#4ade80", border: "rgba(74,222,128,0.5)" },
      silent:       { text: "● Silencio", color: "#fbbf24", border: "rgba(251,191,36,0.5)" },
      error:        { text: "● Error", color: "#f87171", border: "rgba(248,113,113,0.5)" },
    };
    const b = badgeMap[st.status] || badgeMap.disconnected;
    this.audioStatusBadge.textContent = b.text;
    this.audioStatusBadge.style.color = b.color;
    this.audioStatusBadge.style.borderColor = b.border;

    this.btnAudioToggle.textContent = connected ? "Desconectar" : "Conectar";

    this.btnAudioFilePlay.classList.toggle("hidden", !isFile);
    this.audioFileMonitorWrap.classList.toggle("hidden", !isFile);
    if (isFile) {
      this.btnAudioFilePlay.textContent = st.filePlaying ? "⏸ Pausa" : "▶ Play";
      this.chkAudioFileMonitor.checked = !store.settings.audioFileMonitorMute;
    }

    if (connected) {
      const srKhz = st.sampleRate ? `${(st.sampleRate / 1000).toFixed(1)} kHz` : "";
      this.audioSourceInfo.textContent = isFile
        ? `${st.fileName} · ${srKhz}`
        : `${st.deviceLabel || "Entrada activa"} · ${srKhz}`;
    } else {
      this.audioSourceInfo.textContent = "";
      this.updateAudioRealMeter(null);
    }

    const hasErr = Boolean(st.errorMessage);
    this.audioErrorEl.classList.toggle("hidden", !hasErr);
    this.audioErrorEl.textContent = st.errorMessage || "";

    this.populateAudioDevices();
  }

  updateAudioRealMeter(metrics) {
    if (!this.audioMeterL || !this.audioMeterR) return;
    const toPct = (db) => {
      if (!Number.isFinite(db) || db <= -60) return 0;
      return Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
    };
    const fmtDb = (db) => (Number.isFinite(db) && db > -90 ? `${db.toFixed(1)} dB` : "-∞ dB");

    if (!metrics || !store.isAudioRealConnected()) {
      this.audioMeterL.style.width = "0%";
      this.audioMeterR.style.width = "0%";
      this.audioPeakL.textContent = "-∞ dB";
      this.audioPeakR.textContent = "-∞ dB";
      this.audioQuickReadout.innerHTML =
        "<span>LUFS: --</span><span>Crest: --</span><span>Corr: --</span><span>Ancho M/S: --</span>";
      return;
    }

    this.audioMeterL.style.width = `${toPct(metrics.peakLDb).toFixed(1)}%`;
    this.audioMeterR.style.width = `${toPct(metrics.peakRDb).toFixed(1)}%`;
    this.audioPeakL.textContent = fmtDb(metrics.peakLDb);
    this.audioPeakR.textContent = fmtDb(metrics.peakRDb);

    const lufsVal = Number.isFinite(metrics.shortTermLufs)
      ? `${metrics.shortTermLufs.toFixed(1)}`
      : Number.isFinite(metrics.momentaryLufs)
        ? `${metrics.momentaryLufs.toFixed(1)}`
        : "--";
    const crestVal = metrics.crestDb > 0.1 ? `${metrics.crestDb.toFixed(1)} dB` : "--";
    const corrVal = Number.isFinite(metrics.correlation)
      ? `${metrics.correlation >= 0 ? "+" : ""}${metrics.correlation.toFixed(2)}`
      : "--";
    const widthVal = `${Math.round(Math.min(150, (metrics.stereoWidth || 0) * 100))}%`;

    this.audioQuickReadout.innerHTML =
      `<span>LUFS: ${lufsVal}</span>` +
      `<span>Crest: ${crestVal}</span>` +
      `<span>Corr: ${corrVal}</span>` +
      `<span>Ancho M/S: ${widthVal}</span>`;
  }
}