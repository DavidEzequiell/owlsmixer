import { LUFS_TARGETS, formatFreq, computeCarvePlan, diagnoseMixVsRef } from "../engine/psychoacoustics.js";
import { store, clamp, formatPan } from "../store.js";
import { abletonService } from "../services/abletonService.js";
import { audioAnalyzerService, GIBSON_BANDS } from "../services/audioAnalyzerService.js";

function previewNextPan(winner, loser) {
  const prevPan = loser.pan ?? 0;
  let dir = Math.sign(prevPan - (winner.pan ?? 0));
  if (dir === 0) {
    if (Math.abs(prevPan) > 0.1) dir = Math.sign(prevPan);
    else dir = (loser.index ?? 0) % 2 === 0 ? -1 : 1;
  }
  const nextPan = clamp(prevPan + dir * 0.28, -1, 1);
  return {
    prevPan,
    nextPan,
    canMove: Math.abs(nextPan - prevPan) >= 0.02,
  };
}

function fmtSigned(val, decimals = 1, unit = "") {
  if (!Number.isFinite(val)) return "--";
  const sign = val > 0.05 ? "+" : "";
  return `${sign}${val.toFixed(decimals)}${unit}`;
}

export class PsychoPanelUI {
  constructor() {
    this.windowEl = document.getElementById("psycho-window");
    this.selTarget = document.getElementById("sel-lufs-target");
    this.valMasterLufs = document.getElementById("val-master-lufs");
    this.badgeClip = document.getElementById("badge-clip");
    this.valSpacePct = document.getElementById("val-space-pct");
    this.badgeZone = document.getElementById("badge-density-zone");
    this.barSpaceFill = document.getElementById("bar-space-fill");
    this.valLowEnd = document.getElementById("val-lowend-pct");
    this.spectralRow = document.getElementById("spectral-balance-row");
    this.btnRestoreIgnored = document.getElementById("btn-restore-ignored-cols");
    this.btnRefresh = document.getElementById("btn-refresh-psycho");
    this.collisionList = document.getElementById("collision-list");

    this._forceRenderUntil = 0;
    this._feedbackTimer = null;
    this._customWinners = new Map(); // pairKey -> winnerId elegido por el usuario con ⇄
    this._recentlyWorked = new Map(); // pairKey -> { summary, at }

    // Estado Audio Real & Comparativa REF
    this._matchRefLevel = true;
    this._refDiagOpen = false;
    this._lastRefDiag = null;
    this._autoScanLoop = false;
    this._capturingRef = false;
    this._lastTextUpdateAt = 0;
    this._displayCurve = new Float32Array(48).fill(-90);
    this._refHintTimer = null;

    // Badge LIVE junto al medidor Master LUFS del panel
    this.psychoLiveBadge = null;
    const lufsBox = this.valMasterLufs?.parentElement;
    if (lufsBox && !document.getElementById("psycho-live-badge")) {
      this.psychoLiveBadge = document.createElement("span");
      this.psychoLiveBadge.id = "psycho-live-badge";
      this.psychoLiveBadge.className = "audio-live-badge hidden";
      this.psychoLiveBadge.textContent = "🎙 LIVE";
      lufsBox.prepend(this.psychoLiveBadge);
    }

    this.feedbackEl = document.createElement("div");
    this.feedbackEl.className = "carve-feedback hidden";
    if (this.collisionList?.parentElement) {
      this.collisionList.parentElement.insertBefore(this.feedbackEl, this.collisionList);
    }

    Object.entries(LUFS_TARGETS).forEach(([key, cfg]) => {
      const opt = document.createElement("option");
      opt.value = key;
      opt.textContent = cfg.label;
      if (key === store.settings.lufsTarget) opt.selected = true;
      this.selTarget.appendChild(opt);
    });

    this.selTarget.addEventListener("change", () => {
      this.selTarget.blur();
      store.updateSettings({ lufsTarget: this.selTarget.value });
    });

    this.btnRestoreIgnored?.addEventListener("click", () => {
      this.btnRestoreIgnored.blur();
      store.clearIgnoredCollisions();
      this._forceRenderUntil = performance.now() + 1200;
      this.updateAnalysis(true);
    });

    this.btnRefresh?.addEventListener("click", () => {
      this.btnRefresh.blur();
      this._recentlyWorked.clear();
      this._forceRenderUntil = performance.now() + 1200;
      store.emit("request-mix-analysis");
    });

    store.on("carve-applied", (res) => {
      this._forceRenderUntil = performance.now() + 2000;
      if (res?.winnerId && res?.loserId) {
        const key = store.collisionPairKey(res.winnerId, res.loserId);
        this._recentlyWorked.set(key, { summary: res.summary, at: performance.now() });
      }
      this.showCarveFeedback(res);
    });

    this._initLiveAndRefSection();

    store.on("audio-real-state", () => {
      this.updateMasterMeter();
      this._syncLiveSectionState();
      this._drawRtaCanvas();
    });
    store.on("audio-real-frame", (metrics) => {
      if (!this._isPanelVisible()) return;
      this._onAudioRealFrame(metrics);
    });
    store.on("ref-profile-changed", () => {
      this._syncLiveSectionState();
      this._drawRtaCanvas();
    });
    store.on("autoscan-state", (st) => this._syncAutoScanUI(st));
    store.on("track-measured", () => this._syncAutoScanUI());
    store.on("macro-changed", () => this._syncAutoScanUI());
    store.on("tracks-loaded", () => this._syncAutoScanUI());
    store.on("groups", () => this._syncAutoScanUI());
  }

  _isPanelVisible() {
    return Boolean(this.windowEl && !this.windowEl.classList.contains("hidden"));
  }

  _initLiveAndRefSection() {
    if (!this.windowEl || document.getElementById("psycho-live-section")) return;
    const firstSec = this.selTarget?.closest(".psycho-section");
    const container = firstSec?.parentElement || this.windowEl.querySelector(".psycho-body");
    if (!container) return;

    const sec = document.createElement("div");
    sec.id = "psycho-live-section";
    sec.className = "psycho-section psycho-live-section";
    sec.innerHTML = `
      <div class="psycho-live-header">
        <div class="psycho-live-title-wrap">
          <span class="psycho-col-title">Audio Real &amp; REF</span>
          <span id="psycho-audio-pill" class="audio-status-pill is-off">OFF</span>
        </div>
        <div class="psycho-live-actions">
          <button type="button" id="btn-capture-ref" class="mini-btn" title="Capturar huella espectral, LUFS y ancho estéreo de la pista REF">📸 Capturar REF</button>
          <button type="button" id="btn-clear-ref" class="icon-btn hidden" title="Borrar huella de Referencia guardada">✕</button>
          <button type="button" id="btn-open-audio-cfg" class="icon-btn" title="Configurar entrada de Audio Real (Loopback / Archivo)">⚙</button>
        </div>
      </div>

      <div id="psycho-ref-feedback" class="psycho-ref-feedback hidden"></div>

      <div id="psycho-live-stats" class="psycho-live-stats hidden">
        <div class="live-stat-chip"><span class="lsc-lbl">Mom</span><b id="stat-mom-lufs">--</b></div>
        <div class="live-stat-chip"><span class="lsc-lbl">Peak</span><b id="stat-true-peak">--</b></div>
        <div class="live-stat-chip"><span class="lsc-lbl">Crest</span><b id="stat-crest">--</b></div>
        <div class="live-stat-chip"><span class="lsc-lbl">Corr</span><b id="stat-corr">--</b></div>
        <div class="live-stat-chip"><span class="lsc-lbl">Ancho</span><b id="stat-width">--</b></div>
      </div>

      <div id="psycho-rta-wrap" class="psycho-rta-wrap hidden">
        <canvas id="psycho-rta-canvas" class="psycho-rta-canvas"></canvas>
        <div class="psycho-rta-legend">
          <span class="rta-leg-mix">● Mezcla</span>
          <span id="rta-leg-ref" class="rta-leg-ref hidden">--- REF</span>
          <button type="button" id="btn-ref-level-match" class="mini-btn rta-match-btn hidden" title="Alinea la curva REF al mismo nivel LUFS para comparar solo balance tonal">
            ≈ Igualar nivel
          </button>
        </div>
      </div>

      <div id="psycho-bands-grid" class="gibson-bands-grid hidden"></div>

      <div id="psycho-ref-summary" class="ref-summary-bar hidden"></div>

      <div id="psycho-autoscan-bar" class="autoscan-bar">
        <div id="psycho-autoscan-controls" style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;width:100%;">
          <button type="button" id="btn-autoscan-active" class="mini-btn primary-soft" style="flex:1 1 auto;" title="Solea una por una las pistas activas visibles (o el Stem expandido) para medir su espectro y ancho M/S reales (umbral > -26 dBFS)">
            🎙 Auto-Scan Activo
          </button>
          <button type="button" id="btn-autoscan-pending" class="mini-btn hidden" title="Escanea solo las pistas que quedaron en silencio o todavía no fueron medidas (ideal al pasar al estribillo)">
            🎙 Re-escanear pendientes
          </button>
          <button type="button" id="btn-autoscan-loop" class="mini-btn" title="Auto-Scan en Loop: repite automáticamente sobre pistas en silencio acumulando frames activos hasta completar">
            🔁 Loop
          </button>
        </div>
        <div id="psycho-autoscan-progress" class="autoscan-progress-wrap hidden">
          <div class="autoscan-progress-top">
            <span id="autoscan-progress-label" class="autoscan-progress-label">Escaneando...</span>
            <button type="button" id="btn-autoscan-cancel" class="mini-btn autoscan-cancel-btn">⏹ Cancelar</button>
          </div>
          <div class="autoscan-progress-track">
            <div id="autoscan-progress-fill" class="autoscan-progress-fill"></div>
          </div>
        </div>
      </div>

      <div id="psycho-live-off-note" class="psycho-live-off-note">
        Conectá Loopback o un audio local en <b>⚙</b> para ver LUFS, espectro real y comparar contra tu pista <b>REF</b>.
      </div>
    `;

    if (firstSec) container.insertBefore(sec, firstSec.nextSibling);
    else container.prepend(sec);

    this.audioPillEl = sec.querySelector("#psycho-audio-pill");
    this.btnCaptureRef = sec.querySelector("#btn-capture-ref");
    this.btnClearRef = sec.querySelector("#btn-clear-ref");
    this.btnOpenAudioCfg = sec.querySelector("#btn-open-audio-cfg");
    this.refFeedbackEl = sec.querySelector("#psycho-ref-feedback");
    this.liveStatsEl = sec.querySelector("#psycho-live-stats");
    this.statMomLufs = sec.querySelector("#stat-mom-lufs");
    this.statTruePeak = sec.querySelector("#stat-true-peak");
    this.statCrest = sec.querySelector("#stat-crest");
    this.statCorr = sec.querySelector("#stat-corr");
    this.statWidth = sec.querySelector("#stat-width");
    this.rtaWrapEl = sec.querySelector("#psycho-rta-wrap");
    this.rtaCanvas = sec.querySelector("#psycho-rta-canvas");
    this.rtaLegRef = sec.querySelector("#rta-leg-ref");
    this.btnRefLevelMatch = sec.querySelector("#btn-ref-level-match");
    this.bandsGridEl = sec.querySelector("#psycho-bands-grid");
    this.refSummaryEl = sec.querySelector("#psycho-ref-summary");
    this.liveOffNoteEl = sec.querySelector("#psycho-live-off-note");

    this.autoScanControlsEl = sec.querySelector("#psycho-autoscan-controls");
    this.btnAutoScanActive = sec.querySelector("#btn-autoscan-active");
    this.btnAutoScanPending = sec.querySelector("#btn-autoscan-pending");
    this.btnAutoScanLoop = sec.querySelector("#btn-autoscan-loop");
    this.autoScanProgressEl = sec.querySelector("#psycho-autoscan-progress");
    this.autoScanProgressLabel = sec.querySelector("#autoscan-progress-label");
    this.autoScanProgressFill = sec.querySelector("#autoscan-progress-fill");
    this.btnAutoScanCancel = sec.querySelector("#btn-autoscan-cancel");

    const runAutoScan = async (targets, modeLabel = "Auto-Scan") => {
      if (targets.length === 0) {
        this._showRefFeedback("No hay pistas activas pendientes para escanear.", true);
        return;
      }
      const res = await abletonService.scanTracksSpectral(targets, {
        loopUntilComplete: this._autoScanLoop,
      });
      if (res.aborted) {
        this._showRefFeedback(
          `Scan cancelado (${res.scannedCount} medida(s) guardada(s), Solos restaurados).`,
          true
        );
      } else if (!res.ok) {
        this._showRefFeedback(res.reason || "No se pudo iniciar el Auto-Scan.", true);
      } else {
        const simTag = res.simulated ? " (Demo)" : "";
        const passPart = res.loopMode && res.passesRun > 1 ? ` · ${res.passesRun} pasadas` : "";
        const silPart = res.silentCount > 0 ? ` · ${res.silentCount} en silencio (pendientes)` : "";
        this._showRefFeedback(
          `✓ ${modeLabel}${simTag}: ${res.scannedCount}/${res.total} medidas${passPart}${silPart}`,
          res.silentCount > 0 && res.scannedCount === 0
        );
      }
    };

    this.btnAutoScanActive.addEventListener("click", async () => {
      this.btnAutoScanActive.blur();
      await runAutoScan(abletonService.getAutoScanTargets(), "Auto-Scan");
    });

    this.btnAutoScanPending.addEventListener("click", async () => {
      this.btnAutoScanPending.blur();
      await runAutoScan(abletonService.getPendingAutoScanTargets(), "Pendientes");
    });

    this.btnAutoScanLoop.addEventListener("click", () => {
      this.btnAutoScanLoop.blur();
      this._autoScanLoop = !this._autoScanLoop;
      this._syncAutoScanUI();
    });

    this.btnAutoScanCancel.addEventListener("click", () => {
      this.btnAutoScanCancel.blur();
      abletonService.cancelSpectralScan();
    });

    this._syncAutoScanUI();

    // Pre-crea las 7 columnas de Gibson para actualizar sin rearmar DOM en cada frame
    this._bandCols = GIBSON_BANDS.map((b) => {
      const col = document.createElement("div");
      col.className = "gibson-band-col";
      col.title = `${b.label} (${b.minHz}–${b.maxHz >= 1000 ? `${b.maxHz / 1000}k` : b.maxHz} Hz)`;

      const track = document.createElement("div");
      track.className = "gibson-bar-track";

      const fill = document.createElement("div");
      fill.className = "gibson-bar-fill";
      fill.style.background = b.color;

      const refTick = document.createElement("div");
      refTick.className = "gibson-bar-reftick hidden";

      track.append(fill, refTick);

      const lbl = document.createElement("span");
      lbl.className = "gibson-band-lbl";
      lbl.textContent = b.shortLabel;

      const val = document.createElement("span");
      val.className = "gibson-band-val";
      val.textContent = "--";

      col.append(track, lbl, val);
      this.bandsGridEl.appendChild(col);
      return { band: b, col, fill, refTick, val };
    });

    this.btnOpenAudioCfg.addEventListener("click", () => {
      this.btnOpenAudioCfg.blur();
      document.getElementById("btn-settings")?.click();
    });

    this.btnCaptureRef.addEventListener("click", () => {
      this.btnCaptureRef.blur();
      this._handleCaptureRef();
    });

    this.btnClearRef.addEventListener("click", () => {
      this.btnClearRef.blur();
      store.clearRefProfile();
      this._showRefFeedback("Huella de Referencia borrada.", false);
    });

    this.btnRefLevelMatch.addEventListener("click", () => {
      this.btnRefLevelMatch.blur();
      this._matchRefLevel = !this._matchRefLevel;
      this._syncLiveSectionState();
      this._drawRtaCanvas();
      this._updateBandsAndSummary(store.audioReal.metrics);
    });

    this._syncLiveSectionState();
  }

  _showRefFeedback(msg, isWarn = false) {
    if (!this.refFeedbackEl) return;
    clearTimeout(this._refHintTimer);
    this.refFeedbackEl.textContent = msg;
    this.refFeedbackEl.className = "psycho-ref-feedback" + (isWarn ? " is-warn" : "");
    this._refHintTimer = setTimeout(() => {
      this.refFeedbackEl.classList.add("hidden");
    }, 5200);
  }

  async _handleCaptureRef() {
    if (this._capturingRef) return;
    if (!store.isAudioRealConnected()) {
      this._showRefFeedback("Conectá Audio Real (⚙) antes de capturar la referencia.", true);
      return;
    }

    this._capturingRef = true;
    const prevLabel = this.btnCaptureRef.textContent;
    this.btnCaptureRef.disabled = true;

    let autoToggledAb = false;
    try {
      const hasRefTrack = store.hasReferenceTracks();
      if (hasRefTrack && !store.isAbRefActive) {
        autoToggledAb = true;
        store.emit("request-ab-ref-toggle");
      }

      this.btnCaptureRef.textContent = "📸 Capturando 0%";
      const res = await audioAnalyzerService.captureAverageProfile({
        settleMs: autoToggledAb ? 280 : 120,
        durationMs: 2500,
        silenceThresholdDb: -58,
        onProgress: (p) => {
          if (this.btnCaptureRef) {
            this.btnCaptureRef.textContent = `📸 ${Math.round(p * 100)}%`;
          }
        },
      });

      if (!res.ok || res.silent) {
        this._showRefFeedback(
          "Sin señal suficiente para capturar REF. Verificá Play en Live y el Loopback.",
          true
        );
        return;
      }

      const refTrack = store.tracks.find((t) => t.isReference && !t.isGroup);
      const refName = refTrack
        ? refTrack.name
        : store.audioReal.sourceType === "file" && store.audioReal.fileName
          ? store.audioReal.fileName
          : "Referencia";

      store.setRefProfile({ ...res, name: refName });
      const lufsStr = Number.isFinite(res.avgLufs) ? `${res.avgLufs.toFixed(1)} LUFS` : "--";
      this._showRefFeedback(`✓ REF capturada (${refName} · ${lufsStr})`, false);
    } catch (err) {
      this._showRefFeedback(err?.message || "No se pudo completar la captura de REF.", true);
    } finally {
      if (autoToggledAb && store.isAbRefActive) {
        store.emit("request-ab-ref-toggle");
      }
      this._capturingRef = false;
      this.btnCaptureRef.disabled = false;
      this.btnCaptureRef.textContent = prevLabel;
      this._syncLiveSectionState();
      this._drawRtaCanvas();
    }
  }

  _syncLiveSectionState() {
    if (!this.audioPillEl) return;
    const st = store.audioReal.status;
    const connected = store.isAudioRealConnected();
    const hasRef = Boolean(store.refProfile);

    if (st === "connected") {
      this.audioPillEl.textContent = "🎙 LIVE";
      this.audioPillEl.className = "audio-status-pill is-live";
    } else if (st === "silent") {
      this.audioPillEl.textContent = "🎙 SILENCIO";
      this.audioPillEl.className = "audio-status-pill is-silent";
    } else if (st === "connecting") {
      this.audioPillEl.textContent = "CONECTANDO";
      this.audioPillEl.className = "audio-status-pill is-silent";
    } else {
      this.audioPillEl.textContent = "OFF";
      this.audioPillEl.className = "audio-status-pill is-off";
    }

    this.liveStatsEl.classList.toggle("hidden", !connected);
    this.rtaWrapEl.classList.toggle("hidden", !connected && !hasRef);
    this.bandsGridEl.classList.toggle("hidden", !connected && !hasRef);
    this.refSummaryEl.classList.toggle("hidden", !hasRef);
    this.liveOffNoteEl.classList.toggle("hidden", connected || hasRef);

    this.btnClearRef.classList.toggle("hidden", !hasRef);
    this.rtaLegRef.classList.toggle("hidden", !hasRef);
    this.btnRefLevelMatch.classList.toggle("hidden", !hasRef);
    this.btnRefLevelMatch.classList.toggle("active", this._matchRefLevel);
    this.btnRefLevelMatch.textContent = this._matchRefLevel ? "≈ Nivel: Igualado" : "≈ Nivel: Real";

    if (!this._capturingRef) {
      this.btnCaptureRef.textContent = hasRef ? "📸 Recapturar REF" : "📸 Capturar REF";
    }

    if (!connected) {
      this._displayCurve.fill(-90);
    }
    this._updateBandsAndSummary(connected ? store.audioReal.metrics : null);
  }

  _syncAutoScanUI(state = store.autoScanState) {
    if (!this.btnAutoScanActive || !this.autoScanProgressEl) return;
    const st = state || store.autoScanState || {};
    const active = Boolean(st.active);

    if (this.autoScanControlsEl) {
      this.autoScanControlsEl.classList.toggle("hidden", active);
    } else {
      this.btnAutoScanActive.classList.toggle("hidden", active);
    }
    this.autoScanProgressEl.classList.toggle("hidden", !active);

    if (active) {
      const pct = Math.round(clamp((st.progress || 0) * 100, 0, 100));
      const curNum = Math.min((st.index || 0) + 1, st.total || 1);
      const prefix = st.loopMode ? `🔁 P${st.pass || 1} · ` : "🎙 ";
      this.autoScanProgressLabel.textContent = `${prefix}${curNum}/${st.total || 1} · ${st.currentTrackName || "..."}`;
      this.autoScanProgressFill.style.width = `${pct}%`;
      return;
    }

    const targets = abletonService.getAutoScanTargets();
    const pending = abletonService.getPendingAutoScanTargets();
    const measuredCount = targets.filter((t) => Boolean(t.measuredProfile)).length;
    const silentCount = targets.filter((t) => !t.measuredProfile && t._lastScanStatus === "silent").length;

    const scopeLabel =
      store.viewMode === "macro" && store.expandedMacroId
        ? "Auto-Scan Stem"
        : "Auto-Scan Activo";
    const meta = targets.length > 0 ? ` (${measuredCount}/${targets.length})` : "";
    this.btnAutoScanActive.textContent = `🎙 ${scopeLabel}${meta}`;
    this.btnAutoScanActive.disabled = targets.length === 0;

    if (this.btnAutoScanPending) {
      const showPending = pending.length > 0 && (measuredCount > 0 || silentCount > 0);
      this.btnAutoScanPending.classList.toggle("hidden", !showPending);
      this.btnAutoScanPending.textContent = `🎙 Re-escanear pendientes (${pending.length})`;
      this.btnAutoScanPending.disabled = pending.length === 0;
    }

    if (this.btnAutoScanLoop) {
      this.btnAutoScanLoop.classList.toggle("active-toggle", this._autoScanLoop);
      this.btnAutoScanLoop.textContent = this._autoScanLoop ? "🔁 Loop ON" : "🔁 Loop";
    }
  }
  _computeRefOffsetDb(metrics) {
    const ref = store.refProfile;
    if (!ref || !this._matchRefLevel || !metrics || !store.isAudioRealLive()) return 0;

    const liveLufs = Number.isFinite(metrics.shortTermLufs)
      ? metrics.shortTermLufs
      : metrics.momentaryLufs;
    if (Number.isFinite(liveLufs) && liveLufs > -55 && Number.isFinite(ref.avgLufs) && ref.avgLufs > -55) {
      return clamp(liveLufs - ref.avgLufs, -24, 24);
    }

    // Fallback: promedio de las 5 bandas centrales si todavía no estabilizó LUFS
    if (Array.isArray(metrics.bands) && Array.isArray(ref.bands)) {
      let diffAcc = 0;
      let cnt = 0;
      for (let i = 1; i <= 5 && i < metrics.bands.length && i < ref.bands.length; i++) {
        const lDb = metrics.bands[i].db;
        const rDb = ref.bands[i].db;
        if (lDb > -75 && rDb > -75) {
          diffAcc += lDb - rDb;
          cnt += 1;
        }
      }
      if (cnt > 0) return clamp(diffAcc / cnt, -24, 24);
    }
    return 0;
  }

  _onAudioRealFrame(metrics) {
    if (!this._isPanelVisible() || !metrics) return;

    // Suavizado visual para curva RTA
    if (Array.isArray(metrics.spectrumLog)) {
      const len = Math.min(this._displayCurve.length, metrics.spectrumLog.length);
      for (let i = 0; i < len; i++) {
        const target = Number.isFinite(metrics.spectrumLog[i].db) ? metrics.spectrumLog[i].db : -90;
        const prev = this._displayCurve[i];
        const alpha = target > prev ? 0.45 : 0.22;
        this._displayCurve[i] = prev + (target - prev) * alpha;
      }
    }

    this._drawRtaCanvas();

    const now = performance.now();
    if (now - this._lastTextUpdateAt < 100) {
      this.updateMasterMeter();
      return;
    }
    this._lastTextUpdateAt = now;

    // Telemetría rápida
    const momStr = Number.isFinite(metrics.momentaryLufs) && metrics.momentaryLufs > -65
      ? `${metrics.momentaryLufs.toFixed(1)}`
      : "--";
    const tpVal = Number.isFinite(metrics.truePeakDb) ? metrics.truePeakDb : metrics.peakDb;
    const tpStr = Number.isFinite(tpVal) && tpVal > -80 ? `${tpVal.toFixed(1)}` : "-∞";
    const crestStr = metrics.crestDb > 0.1 ? `${metrics.crestDb.toFixed(1)}` : "--";
    const corrVal = Number.isFinite(metrics.correlation) ? metrics.correlation : 1;
    const corrStr = `${corrVal >= 0 ? "+" : ""}${corrVal.toFixed(2)}`;
    const widthPct = Math.round(Math.min(150, (metrics.stereoWidth || 0) * 100));

    this.statMomLufs.textContent = momStr;
    this.statTruePeak.textContent = tpStr;
    this.statTruePeak.style.color = tpVal >= -0.3 ? "var(--danger)" : tpVal >= -1.5 ? "var(--warn)" : "";
    this.statCrest.textContent = crestStr;
    this.statCrest.style.color = metrics.crestDb > 0.1 && metrics.crestDb < 5.5 ? "var(--warn)" : "";
    this.statCorr.textContent = corrStr;
    this.statCorr.style.color = corrVal < 0 ? "var(--danger)" : corrVal < 0.25 ? "var(--warn)" : "";
    this.statWidth.textContent = `${widthPct}%`;

    this._updateBandsAndSummary(metrics);
  }

  _updateBandsAndSummary(metrics) {
    if (!this._bandCols) return;
    const ref = store.refProfile;
    const isLive = store.isAudioRealLive() && Boolean(metrics?.bands?.length);
    const offsetDb = this._computeRefOffsetDb(metrics);

    for (let i = 0; i < this._bandCols.length; i++) {
      const colObj = this._bandCols[i];
      const liveBand = isLive ? metrics.bands[i] : null;
      const refBand = ref?.bands?.[i] || null;

      const livePct = liveBand ? clamp(liveBand.norm * 100, 0, 100) : 0;
      colObj.fill.style.height = `${livePct.toFixed(1)}%`;

      if (refBand) {
        const refDbAdj = refBand.db + (isLive ? offsetDb : 0);
        const refNorm = clamp((refDbAdj + 72) / 66, 0, 1);
        colObj.refTick.classList.remove("hidden");
        colObj.refTick.style.bottom = `${(refNorm * 100).toFixed(1)}%`;
      } else {
        colObj.refTick.classList.add("hidden");
      }

      if (isLive && refBand && liveBand.db > -80 && refBand.db > -80) {
        const deltaDb = liveBand.db - (refBand.db + offsetDb);
        colObj.val.textContent = fmtSigned(deltaDb, 1);
        if (deltaDb > 3.2) colObj.val.style.color = "#f87171";
        else if (deltaDb < -3.2) colObj.val.style.color = "#38bdf8";
        else if (Math.abs(deltaDb) > 1.6) colObj.val.style.color = "#fbbf24";
        else colObj.val.style.color = "#4ade80";

        const wDiffPct = Math.round(((liveBand.width || 0) - (refBand.width || 0)) * 100);
        colObj.col.title =
          `${colObj.band.label} (${colObj.band.minHz}–${colObj.band.maxHz} Hz)\n` +
          `Δ vs REF: ${fmtSigned(deltaDb, 1, " dB")}${this._matchRefLevel ? " (nivel igualado)" : ""}\n` +
          `Ancho M/S: ${Math.round((liveBand.width || 0) * 100)}% (REF: ${Math.round((refBand.width || 0) * 100)}%, Δ ${fmtSigned(wDiffPct, 0, "%")})`;
      } else if (isLive && liveBand) {
        colObj.val.textContent = liveBand.db > -80 ? `${Math.round(liveBand.db)}` : "--";
        colObj.val.style.color = "";
        colObj.col.title =
          `${colObj.band.label} (${colObj.band.minHz}–${colObj.band.maxHz} Hz)\n` +
          `Nivel: ${liveBand.db > -85 ? liveBand.db.toFixed(1) + " dB" : "-∞"} · Ancho M/S: ${Math.round((liveBand.width || 0) * 100)}%`;
      } else if (refBand) {
        colObj.val.textContent = refBand.db > -80 ? `${Math.round(refBand.db)}` : "--";
        colObj.val.style.color = "#fbbf24";
      } else {
        colObj.val.textContent = "--";
        colObj.val.style.color = "";
      }
    }

    if (!this.refSummaryEl) return;
    if (!ref) {
      this._refDiagOpen = false;
      this._lastRefDiag = null;
      this.refSummaryEl.innerHTML = "";
      return;
    }

    const refLufsStr = Number.isFinite(ref.avgLufs) ? `${ref.avgLufs.toFixed(1)} LUFS` : "--";
    const refCrestStr = Number.isFinite(ref.crestDb) ? `${ref.crestDb.toFixed(1)} dB` : "--";
    const refWidthPct = Math.round((ref.stereoWidth || 0) * 100);

    let topWrap = this.refSummaryEl.querySelector(".ref-sum-live-wrap");
    let diagWrap = this.refSummaryEl.querySelector(".ref-diag-box");
    if (!topWrap) {
      this.refSummaryEl.innerHTML = `
        <div class="ref-sum-live-wrap"></div>
        <div class="ref-diag-actions">
          <button type="button" id="btn-run-ref-diag" class="mini-btn primary-soft" style="width:100%;">
            🩺 Diagnóstico vs REF (1-Clic)
          </button>
        </div>
        <div class="ref-diag-box hidden"></div>
      `;
      topWrap = this.refSummaryEl.querySelector(".ref-sum-live-wrap");
      diagWrap = this.refSummaryEl.querySelector(".ref-diag-box");
      const btnDiag = this.refSummaryEl.querySelector("#btn-run-ref-diag");
      btnDiag?.addEventListener("click", () => {
        btnDiag.blur();
        if (!store.isAudioRealLive()) {
          this._showRefFeedback("Reproducí tu mezcla con Audio Real para diagnosticar contra REF.", true);
          return;
        }
        this._refDiagOpen = true;
        this._lastRefDiag = diagnoseMixVsRef(store.audioReal.metrics, store.refProfile, store.tracks, {
          matchLevel: this._matchRefLevel,
        });
        this._renderRefDiagBox(diagWrap, this._lastRefDiag);
      });
    }

    let deltaHtml = `<span class="ref-sum-hint">Reproducí tu mezcla con Audio Real para ver desvíos en vivo</span>`;
    if (isLive) {
      const liveLufs = Number.isFinite(metrics.shortTermLufs) ? metrics.shortTermLufs : metrics.momentaryLufs;
      const dLufs = Number.isFinite(liveLufs) && Number.isFinite(ref.avgLufs) ? liveLufs - ref.avgLufs : NaN;
      const dCrest = Number.isFinite(metrics.crestDb) && Number.isFinite(ref.crestDb) ? metrics.crestDb - ref.crestDb : NaN;
      const dWidth = Math.round(((metrics.stereoWidth || 0) - (ref.stereoWidth || 0)) * 100);

      let widthHint = "";
      if (Array.isArray(metrics.bands) && Array.isArray(ref.bands)) {
        let worstIdx = -1;
        let worstAbs = 0.24;
        let worstDiff = 0;
        for (let i = 0; i < metrics.bands.length && i < ref.bands.length; i++) {
          if (metrics.bands[i].db < -68 || ref.bands[i].db < -68) continue;
          const wd = (metrics.bands[i].width || 0) - (ref.bands[i].width || 0);
          if (Math.abs(wd) > worstAbs) {
            worstAbs = Math.abs(wd);
            worstDiff = wd;
            worstIdx = i;
          }
        }
        if (worstIdx >= 0) {
          const bName = GIBSON_BANDS[worstIdx].label;
          widthHint = `<div class="ref-width-hint">↔ ${bName}: ${worstDiff > 0 ? "más abierto" : "más cerrado"} que REF (${fmtSigned(worstDiff * 100, 0, "%")})</div>`;
        }
      }

      deltaHtml =
        `<div class="ref-delta-chips">` +
        `<span>Δ LUFS <b>${fmtSigned(dLufs, 1, " LU")}</b></span>` +
        `<span>Δ Crest <b>${fmtSigned(dCrest, 1, " dB")}</b></span>` +
        `<span>Δ Ancho <b>${fmtSigned(dWidth, 0, "%")}</b></span>` +
        `</div>${widthHint}`;
    }

    topWrap.innerHTML =
      `<div class="ref-sum-top">` +
      `<span class="ref-sum-name" title="${ref.name}">REF: ${ref.name}</span>` +
      `<span class="ref-sum-meta">${refLufsStr} · Crest ${refCrestStr} · ${refWidthPct}%</span>` +
      `</div>${deltaHtml}`;

    if (this._refDiagOpen && this._lastRefDiag && diagWrap) {
      this._renderRefDiagBox(diagWrap, this._lastRefDiag);
    }
  }

  _renderRefDiagBox(boxEl, diag) {
    if (!boxEl || !diag) return;
    boxEl.classList.remove("hidden");
    boxEl.innerHTML = "";

    const header = document.createElement("div");
    header.className = "ref-diag-header";
    const title = document.createElement("span");
    title.textContent = diag.status === "ok"
      ? "✓ Balance dentro de ±2.2 dB respecto a REF"
      : `Desvíos detectados vs REF (${this._matchRefLevel ? "nivel igualado" : "real"}):`;
    const close = document.createElement("button");
    close.type = "button";
    close.className = "icon-btn";
    close.textContent = "✕";
    close.addEventListener("click", () => {
      this._refDiagOpen = false;
      boxEl.classList.add("hidden");
    });
    header.append(title, close);
    boxEl.appendChild(header);

    if (!diag.findings || diag.findings.length === 0) return;

    diag.findings.forEach((f) => {
      const card = document.createElement("div");
      card.className = "ref-diag-card" + (f.direction === "excess" ? " is-excess" : " is-deficit");

      const top = document.createElement("div");
      top.className = "ref-diag-line";
      const sign = f.deltaDb > 0 ? "+" : "";
      top.innerHTML = `<b>${sign}${f.deltaDb.toFixed(1)} dB</b> en <b>${f.label}</b> (${f.shortLabel})`;
      card.appendChild(top);

      if (!f.culprits || f.culprits.length === 0) {
        const none = document.createElement("div");
        none.className = "ref-diag-sub";
        none.textContent = "Ejecutá Auto-Scan para señalar pistas responsables en esta banda.";
        card.appendChild(none);
      } else {
        const list = document.createElement("div");
        list.className = "ref-diag-culprits";
        f.culprits.forEach((c) => {
          const row = document.createElement("div");
          row.className = "ref-culprit-row";

          const nameBtn = document.createElement("button");
          nameBtn.type = "button";
          nameBtn.className = "ref-culprit-name";
          const tag = c.measured ? `~${c.sharePct}%` : "est.";
          nameBtn.textContent = `${c.track.name} (${tag})`;
          nameBtn.title = "Clic para seleccionar pista";
          nameBtn.addEventListener("click", () => {
            nameBtn.blur();
            store.setSelection([c.track.id]);
          });

          const actBtn = document.createElement("button");
          actBtn.type = "button";
          actBtn.className = "mini-btn ref-culprit-act";
          const gSign = c.suggestedGainDb > 0 ? "+" : "";
          actBtn.textContent = c.track.eq?.hasDevice
            ? `${gSign}${c.suggestedGainDb} dB @ ${formatFreq(c.targetHz)}`
            : `Vol ${gSign}${(c.suggestedGainDb * 0.65).toFixed(1)} dB`;
          actBtn.disabled = Boolean(c.track.locked);
          actBtn.addEventListener("click", async () => {
            actBtn.blur();
            actBtn.disabled = true;
            const res = await abletonService.applyRefBandNudge(c.track, c.targetHz, c.suggestedGainDb);
            if (res?.summary) this._showRefFeedback(res.summary, !res.ok);
            actBtn.disabled = Boolean(c.track.locked);
          });

          row.append(nameBtn, actBtn);
          list.appendChild(row);
        });
        card.appendChild(list);
      }

      boxEl.appendChild(card);
    });
  }

  _drawRtaCanvas() {
    const canvas = this.rtaCanvas;
    if (!canvas || !this._isPanelVisible()) return;
    const cssW = canvas.clientWidth;
    const cssH = canvas.clientHeight;
    if (cssW < 10 || cssH < 10) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssW, cssH);

    // Fondo del analizador
    ctx.fillStyle = "rgba(5, 9, 18, 0.88)";
    ctx.fillRect(0, 0, cssW, cssH);

    const padL = 4;
    const padR = 4;
    const padT = 8;
    const padB = 14;
    const plotW = cssW - padL - padR;
    const plotH = cssH - padT - padB;
    const dbMin = -78;
    const dbMax = -4;
    const logMin = Math.log10(20);
    const logMax = Math.log10(20000);

    const freqToX = (hz) => padL + ((Math.log10(clamp(hz, 20, 20000)) - logMin) / (logMax - logMin)) * plotW;
    const dbToY = (db) => padT + (1 - clamp((db - dbMin) / (dbMax - dbMin), 0, 1)) * plotH;

    // Grilla dB horizontal
    ctx.strokeStyle = "rgba(148, 163, 184, 0.12)";
    ctx.lineWidth = 1;
    for (const dbLine of [-18, -36, -54]) {
      const y = Math.round(dbToY(dbLine)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
    }

    // Grilla de frecuencias + etiquetas
    const gridFreqs = [
      { hz: 60, lbl: "60" },
      { hz: 250, lbl: "250" },
      { hz: 500, lbl: "500" },
      { hz: 1000, lbl: "1k" },
      { hz: 2000, lbl: "2k" },
      { hz: 4000, lbl: "4k" },
      { hz: 8000, lbl: "8k" },
    ];
    ctx.font = "9px Inter, system-ui, sans-serif";
    ctx.fillStyle = "rgba(148, 163, 184, 0.65)";
    ctx.textAlign = "center";
    for (const g of gridFreqs) {
      const x = Math.round(freqToX(g.hz)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
      ctx.fillText(g.lbl, x, cssH - 3);
    }

    // Curva en vivo de la mezcla
    const metrics = store.audioReal.metrics;
    const connected = store.isAudioRealConnected();
    if (connected && Array.isArray(metrics?.spectrumLog) && metrics.spectrumLog.length > 1) {
      const pts = metrics.spectrumLog;
      const len = Math.min(pts.length, this._displayCurve.length);

      ctx.beginPath();
      for (let i = 0; i < len; i++) {
        const x = freqToX(pts[i].freqHz);
        const y = dbToY(this._displayCurve[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }

      // Relleno degradado suave
      ctx.save();
      ctx.lineTo(freqToX(pts[len - 1].freqHz), padT + plotH);
      ctx.lineTo(freqToX(pts[0].freqHz), padT + plotH);
      ctx.closePath();
      const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
      grad.addColorStop(0, "rgba(56, 189, 248, 0.36)");
      grad.addColorStop(1, "rgba(56, 189, 248, 0.02)");
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.restore();

      // Trazo principal
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }

    // Curva fantasma de REF superpuesta
    const ref = store.refProfile;
    if (ref && Array.isArray(ref.spectrumLog) && ref.spectrumLog.length > 1) {
      const offsetDb = this._computeRefOffsetDb(metrics);
      const pts = ref.spectrumLog;
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const x = freqToX(pts[i].freqHz);
        const y = dbToY(pts[i].db + offsetDb);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = "#f59e0b";
      ctx.lineWidth = 1.7;
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
  }

  showCarveFeedback(res) {
    if (!res || !this.feedbackEl) return;
    clearTimeout(this._feedbackTimer);

    const isOk = Boolean(res.ok);
    this.feedbackEl.className = "carve-feedback" + (isOk ? "" : " is-warn");
    this.feedbackEl.innerHTML = "";

    const body = document.createElement("div");
    const mainLine = document.createElement("div");
    mainLine.style.fontWeight = "700";
    mainLine.textContent = `${isOk ? "✓" : "⚠"} ${res.summary}`;
    body.appendChild(mainLine);

    if (res.hint) {
      const hintLine = document.createElement("div");
      hintLine.style.cssText = "opacity:0.85;font-size:10px;margin-top:2px;";
      hintLine.textContent = res.hint;
      body.appendChild(hintLine);
    }

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "icon-btn";
    closeBtn.textContent = "✕";
    closeBtn.title = "Cerrar aviso";
    closeBtn.addEventListener("click", () => this.feedbackEl.classList.add("hidden"));

    this.feedbackEl.append(body, closeBtn);
    this._feedbackTimer = setTimeout(() => {
      this.feedbackEl.classList.add("hidden");
    }, 6500);
  }

  updateMasterMeter() {
    const target = LUFS_TARGETS[store.settings.lufsTarget]?.targetLufs ?? -10;
    const realConnected = store.isAudioRealConnected();

    if (this.psychoLiveBadge) {
      this.psychoLiveBadge.classList.toggle("hidden", !realConnected);
      const isSilent = store.audioReal.status === "silent";
      this.psychoLiveBadge.classList.toggle("is-silent", isSilent);
      this.psychoLiveBadge.textContent = isSilent ? "🎙 SIL" : "🎙 LIVE";
    }

    if (realConnected) {
      const rm = store.audioReal.metrics || {};
      const lufsVal = Number.isFinite(rm.shortTermLufs) && rm.shortTermLufs > -60
        ? rm.shortTermLufs
        : rm.momentaryLufs;

      if (!Number.isFinite(lufsVal) || lufsVal < -60) {
        this.valMasterLufs.textContent = "-- LUFS";
        this.valMasterLufs.style.color = "";
        this.valMasterLufs.title = `🎙 Audio Real (${store.audioReal.deviceLabel || "Web Audio"}) · En silencio`;
      } else {
        this.valMasterLufs.textContent = `${lufsVal.toFixed(1)} LUFS`;
        const diff = lufsVal - target;
        this.valMasterLufs.style.color =
          diff > 3.5 ? "var(--danger)" : diff > 1.5 ? "var(--warn)" : "var(--ok)";

        const peakStr = Number.isFinite(rm.truePeakDb) ? `${rm.truePeakDb.toFixed(1)} dBTP` : "-∞";
        const momStr = Number.isFinite(rm.momentaryLufs) ? `${rm.momentaryLufs.toFixed(1)} LUFS` : "--";
        const crestStr = rm.crestDb > 0.1 ? `${rm.crestDb.toFixed(1)} dB` : "--";
        const corrStr = Number.isFinite(rm.correlation)
          ? `${rm.correlation >= 0 ? "+" : ""}${rm.correlation.toFixed(2)}`
          : "--";
        const sign = diff >= 0 ? "+" : "";
        this.valMasterLufs.title =
          `🎙 Audio Real (Web Audio · K-weighted)\n` +
          `Short-Term: ${lufsVal.toFixed(1)} LUFS · Momentary: ${momStr}\n` +
          `True Peak: ${peakStr} · Crest: ${crestStr} · Corr: ${corrStr}\n` +
          `Objetivo: ${target} LUFS (Δ ${sign}${diff.toFixed(1)} LU)`;
      }

      const isClip =
        (Number.isFinite(rm.truePeakDb) && rm.truePeakDb >= -0.1) ||
        (Number.isFinite(rm.peakDb) && rm.peakDb >= -0.1);
      this.badgeClip.classList.toggle("hidden", !isClip);
      return;
    }

    const m = store.masterStats;

    if (!m.connected || !Number.isFinite(m.shortTermLufs) || m.shortTermLufs < -55) {
      this.valMasterLufs.textContent = "-- LUFS";
      this.valMasterLufs.style.color = "";
      this.valMasterLufs.title = "Sin señal en el Master · Estimación por envolvente de Live (sin Audio Real)";
    } else {
      this.valMasterLufs.textContent = `~${m.shortTermLufs.toFixed(1)} LUFS`;
      const diff = m.shortTermLufs - target;
      this.valMasterLufs.style.color =
        diff > 3.5 ? "var(--danger)" : diff > 1.5 ? "var(--warn)" : "var(--ok)";

      const peakStr = Number.isFinite(m.peakDb) ? `${m.peakDb.toFixed(1)} dBFS` : "-∞ dBFS";
      const crestStr = typeof m.crestEstimateDb === "number" ? `${m.crestEstimateDb.toFixed(1)} dB` : "--";
      const sign = diff >= 0 ? "+" : "";
      this.valMasterLufs.title =
        `Estimación por envolvente Live (conectá Audio Real para LUFS reales)\n` +
        `Peak est.: ${peakStr} · Dinámica: ${crestStr}\n` +
        `Objetivo: ${target} LUFS (Δ ${sign}${diff.toFixed(1)} LU)`;
    }

    this.badgeClip.classList.toggle("hidden", !m.clipping);
  }

  updateAnalysis(force = false) {
    const a = store.mixAnalysis;
    this.selTarget.value = store.settings.lufsTarget;

    const envNoteEl = document.querySelector("#psycho-window .psycho-env-note");
    if (envNoteEl) {
      if (store.isAudioRealConnected()) {
        const src = store.audioReal.sourceType === "file" ? store.audioReal.fileName : (store.audioReal.deviceLabel || "Loopback");
        envNoteEl.textContent = a.contextLabel
          ? `🎙 Audio Real (${src}) · ${a.contextLabel} · ${a.activeCount} activos`
          : `🎙 Audio Real activo (${src}) · LUFS, FFT y M/S en vivo`;
      } else {
        envNoteEl.textContent = a.contextLabel
          ? `${a.contextLabel} · ${a.activeCount} activos (REF excluida)`
          : "Fallback por envolvente Live (conectá Audio Real en ⚙ para medición real)";
      }
    }

    if (force) {
      this._syncLiveSectionState();
      this._drawRtaCanvas();
    }

    this.valSpacePct.textContent = `${a.occupancyPct}%`;
    this.badgeZone.textContent = a.densityZone;
    this.badgeZone.className = `pill-info ${a.densityClass}`;

    this.barSpaceFill.style.width = `${Math.min(100, a.occupancyPct)}%`;
    this.barSpaceFill.className = `space-bar-fill ${a.densityClass}`;

    this.valLowEnd.textContent = `${a.lowEndPct}%`;
    this.valLowEnd.style.color = a.lowEndPct > 45 ? "var(--warn)" : "";

    if (this.spectralRow && a.spectralBalance) {
      const sb = a.spectralBalance;
      this.spectralRow.innerHTML =
        `<span title="Graves (<250 Hz)">Low <b>${sb.low}%</b></span>` +
        `<span title="Medios-graves (250–1000 Hz)">LoMid <b>${sb.lowMid}%</b></span>` +
        `<span title="Presencia (1–5 kHz)">HiMid <b>${sb.highMid}%</b></span>` +
        `<span title="Aire (>5 kHz)">High <b>${sb.high}%</b></span>`;
    }

    const ignoredCount = store.ignoredCollisions?.size || 0;
    if (this.btnRestoreIgnored) {
      this.btnRestoreIgnored.classList.toggle("hidden", ignoredCount === 0);
      this.btnRestoreIgnored.textContent = `👁 Ignorados (${ignoredCount})`;
    }

    const allowWhileHover = force || performance.now() < this._forceRenderUntil;
    if (!allowWhileHover && this.collisionList.matches(":hover")) return;
    this.collisionList.innerHTML = "";

    const expandIds = (item) => {
      if (!item) return [];
      if (item.isVirtualMacro) return (item.childTracks || []).map((t) => t.id);
      return [item.id];
    };

    const allCollisions = [
      ...(a.collisions || []),
      ...(a.crossStemWarnings || []),
    ];
    const lowStereo = a.lowEndStereoWarnings || [];

    const phaseWarns = a.phaseWarnings || [];
    const subWarns = a.unexpectedSubWarnings || [];
    const clipWarns = a.clippingWarnings || [];
    

    if (
      allCollisions.length === 0 &&
      lowStereo.length === 0 &&
      phaseWarns.length === 0 &&
      subWarns.length === 0 &&
      clipWarns.length === 0
    ) {
      const ok = document.createElement("div");
      ok.className = "collision-ok";
      ok.textContent = ignoredCount > 0
        ? "✓ Sin choques activos pendientes (hay pares marcados como intencionales)"
        : "✓ Sin enmascaramiento crítico detectado";
      this.collisionList.appendChild(ok);
      return;
    }

    allCollisions.slice(0, 3).forEach((c) => {
      const card = document.createElement("div");
      card.className = "collision-card" + (c.isLowMud ? " is-mud" : "");

      const pairKey = c.pairKey || store.collisionPairKey(c.a.id, c.b.id);
      const customWinId = this._customWinners.get(pairKey);
      const winnerId = !c.isCrossStem && customWinId && (customWinId === c.a.id || customWinId === c.b.id)
        ? customWinId
        : c.suggestedWinnerId;
      const winner = winnerId === c.a.id ? c.a : c.b;
      const loser = winner.id === c.a.id ? c.b : c.a;

      const masker = c.maskerId === c.a.id ? c.a : c.b;
      const masked = c.maskerId === c.a.id ? c.b : c.a;
      const arrow = c.isMutual ? "↔" : "→";

      const topBar = document.createElement("div");
      topBar.className = "collision-card-top";

      const headerBtn = document.createElement("button");
      headerBtn.type = "button";
      headerBtn.className = "collision-item";

      const tags = [];
      if (c.fromMeasuredBands && Array.isArray(c.conflictBands) && c.conflictBands.length > 0) {
        tags.push(`🎙 ${c.conflictBands.slice(0, 2).map((b) => b.shortLabel).join("+")}`);
      }
      if (c.isCrossStem) tags.push("vs Stem");
      if (c.isLowMud) tags.push("Barro");
      else if (c.isUpward) tags.push("Upward");
      if (c.involvesAmbience) tags.push("Amb/FX");
      const tagStr = tags.length > 0 ? ` · ${tags.join("/")}` : "";

      if (c.fromMeasuredBands && Array.isArray(c.conflictBands) && c.conflictBands.length > 0) {
        const lines = c.conflictBands.map((b) => `• ${b.label} (~${formatFreq(b.freqHz)}): +${b.maskingDb} dB`);
        headerBtn.title = `Choque medido en 7 bandas:\n${lines.join("\n")}\nClic para seleccionar ambas partes`;
      } else {
        headerBtn.title = "Clic para seleccionar ambas partes";
      }

      const namesSpan = document.createElement("span");
      namesSpan.className = "col-names";
      namesSpan.textContent = `⚠ ${masker.name} ${arrow} ${masked.name}`;

      const metaSpan = document.createElement("span");
      metaSpan.className = "col-meta";
      metaSpan.textContent = `+${c.maskingDb}dB · ${formatFreq(c.avgHz)}${tagStr}`;

      headerBtn.append(namesSpan, metaSpan);
      headerBtn.addEventListener("click", () => {
        headerBtn.blur();
        if (c.isCrossStem) {
          store.setSelection(expandIds(loser));
        } else {
          store.setSelection([...expandIds(c.a), ...expandIds(c.b)]);
        }
      });

      const btnIgnore = document.createElement("button");
      btnIgnore.type = "button";
      btnIgnore.className = "icon-btn col-ignore-btn";
      btnIgnore.textContent = "✕";
      btnIgnore.title = "Ignorar / aceptar este choque (es intencional, no volver a mostrar)";
      btnIgnore.addEventListener("click", (e) => {
        e.stopPropagation();
        this._forceRenderUntil = performance.now() + 1200;
        store.ignoreCollision(c.a.id, c.b.id);
      });

      topBar.append(headerBtn, btnIgnore);
      card.appendChild(topBar);

      const roleBar = document.createElement("div");
      roleBar.className = "collision-priority-row";

      const roleTxt = document.createElement("span");
      roleTxt.className = "col-priority-label";
      roleTxt.innerHTML = `Priorizar <b>${winner.name}</b> · ajustar <b>${loser.name}</b>:`;

      roleBar.appendChild(roleTxt);

      if (!c.isCrossStem) {
        const btnSwap = document.createElement("button");
        btnSwap.type = "button";
        btnSwap.className = "mini-btn col-swap-btn";
        btnSwap.textContent = "⇄ Invertir";
        btnSwap.title = `Cambiar prioridad: mantener ${loser.name} al frente y ajustar ${winner.name}`;
        btnSwap.addEventListener("click", (e) => {
          e.stopPropagation();
          this._customWinners.set(pairKey, loser.id);
          this._forceRenderUntil = performance.now() + 1000;
          this.updateAnalysis(true);
        });
        roleBar.appendChild(btnSwap);
      }

      card.appendChild(roleBar);

      const worked = this._recentlyWorked.get(pairKey);
      if ((Array.isArray(c.appliedCuts) && c.appliedCuts.length > 0) || worked) {
        const appliedEl = document.createElement("div");
        appliedEl.className = "col-applied-badge";
        if (Array.isArray(c.appliedCuts) && c.appliedCuts.length > 0) {
          const parts = c.appliedCuts.slice(0, 2).map((ac) =>
            ac.isDuck
              ? `⬇ ${ac.trackName} (${ac.hasSidechain ? "SC" : "Comp"} ×${ac.steps})`
              : `✂ ${ac.trackName} ${ac.gainDb} dB @ ${formatFreq(ac.freqHz)}`
          );
          const reliefStr = c.reliefDb > 0 ? ` (−${c.reliefDb} dB alivio)` : "";
          appliedEl.textContent = `✓ ${parts.join(" · ")}${reliefStr}`;
        } else {
          appliedEl.textContent = `✓ ${worked.summary}`;
        }
        card.appendChild(appliedEl);
      }

      const runAction = async (btn, strategy) => {
        btn.blur();
        const prevTxt = btn.textContent;
        btn.disabled = true;
        btn.textContent = "⏳ Aplicando...";
        this._forceRenderUntil = performance.now() + 1800;
        try {
          const res = await abletonService.carveCollision(winner, loser, c, strategy);
          if (res && !res.ok) this.showCarveFeedback(res);
          store.emit("request-mix-analysis");
        } finally {
          btn.textContent = prevTxt;
          btn.disabled = Boolean(loser.locked);
        }
      };

      const actions = document.createElement("div");
      actions.className = "collision-actions";
      const plan = computeCarvePlan(winner, loser, c);

      if (loser.isVirtualMacro) {
        const expandBtn = document.createElement("button");
        expandBtn.type = "button";
        expandBtn.className = "mini-btn carve-btn suggested";
        expandBtn.textContent = `🔍 Expandir ${loser.name}`;
        expandBtn.title = "Entrar al Grupo Virtual para esculpir sus pistas hijas";
        expandBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          store.enterMacroBus(loser.macroId);
        });
        actions.appendChild(expandBtn);

        const panPrev = previewNextPan(winner, loser);
        if (c.avgHz >= 160 && panPrev.canMove && !loser.locked) {
          const panDelta = panPrev.nextPan - panPrev.prevPan;
          const panBtn = document.createElement("button");
          panBtn.type = "button";
          panBtn.className = "mini-btn carve-btn";
          panBtn.textContent = `↔ Pan Stem ${formatPan(panPrev.prevPan)} → ${formatPan(panPrev.nextPan)}`;
          panBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            const targets = (loser.childTracks || []).filter((t) => !t.locked && !t.hidden && !t.isReference);
            if (targets.length === 0) return;
            store.pushHistory(store.captureSnapshot());
            targets.forEach((ch) => {
              ch.pan = clamp((ch.pan || 0) + panDelta, -1, 1);
              ch._ableton.setPanLive(ch.pan, true);
            });
            store.emit("track-changed", null);
            store.emit("request-mix-analysis");
          });
          actions.appendChild(panBtn);
        }
      } else if (loser.locked) {
        const lockedMsg = document.createElement("div");
        lockedMsg.className = "col-locked-msg";
        lockedMsg.textContent = `🔒 ${loser.name} está bloqueada${c.isCrossStem ? "" : " (desbloqueala o tocá ⇄ Invertir)"}`;
        actions.appendChild(lockedMsg);
      } else {
        if (loser.eq?.hasDevice) {
          const eqBtn = document.createElement("button");
          eqBtn.type = "button";
          eqBtn.className = "mini-btn carve-btn suggested";
          eqBtn.textContent = `✂ EQ ${plan.gainDb} dB @ ${formatFreq(plan.freqHz)}`;
          eqBtn.title = `Inserta/ajusta un recorte Bell de ${plan.gainDb} dB en ${formatFreq(plan.freqHz)} sobre ${loser.name}`;
          eqBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            runAction(eqBtn, "auto");
          });
          actions.appendChild(eqBtn);
        } else if (plan.freqHz < 160) {
          const lowBtn = document.createElement("button");
          lowBtn.type = "button";
          lowBtn.className = "mini-btn carve-btn suggested";
          lowBtn.textContent = loser.dynamics?.canDuck ? `⬇ Duck Comp -3 dB` : `⬇ Bajar -1.5 dB`;
          lowBtn.title = `${loser.name} no tiene EQ: ajusta dinámica/nivel para cuidar graves mono`;
          lowBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            runAction(lowBtn, "auto");
          });
          actions.appendChild(lowBtn);
        }

        const panPrev = previewNextPan(winner, loser);
        if (c.avgHz >= 160 && panPrev.canMove) {
          const panBtn = document.createElement("button");
          panBtn.type = "button";
          panBtn.className = "mini-btn carve-btn" + (!loser.eq?.hasDevice ? " suggested" : "");
          panBtn.textContent = `↔ Pan ${formatPan(panPrev.prevPan)} → ${formatPan(panPrev.nextPan)}`;
          panBtn.title = `Separa ${loser.name} en el panorama estéreo de ${formatPan(panPrev.prevPan)} a ${formatPan(panPrev.nextPan)} respecto a ${winner.name}`;
          panBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            runAction(panBtn, "pan");
          });
          actions.appendChild(panBtn);
        }

        if (loser.dynamics?.canDuck && (loser.eq?.hasDevice || plan.freqHz >= 160)) {
          const duckBtn = document.createElement("button");
          duckBtn.type = "button";
          duckBtn.className = "mini-btn carve-btn";
          const scTag = loser.dynamics?.hasSidechain ? "SC" : "Comp";
          duckBtn.textContent = `⬇ ${scTag} -3 dB`;
          duckBtn.title = loser.dynamics?.hasSidechain
            ? `Baja Threshold del ${loser.dynamics.adapterName} con Sidechain en ${loser.name}`
            : `Baja Threshold del ${loser.dynamics.adapterName} en ${loser.name} para controlar picos`;
          duckBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            runAction(duckBtn, "duck");
          });
          actions.appendChild(duckBtn);
        }
      }

      card.appendChild(actions);
      this.collisionList.appendChild(card);
    });

    if (lowStereo.length > 0) {
      const card = document.createElement("div");
      card.className = "collision-card";

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "collision-item";
      btn.title = "Graves por debajo de 150 Hz fuera del centro pueden perder fuerza al sumar en mono. Clic para seleccionar.";

      const namesSpan = document.createElement("span");
      namesSpan.className = "col-names";
      namesSpan.textContent = `⚠ Graves estéreo (<150 Hz): ${lowStereo.map((w) => w.name).join(", ")}`;

      const metaSpan = document.createElement("span");
      metaSpan.className = "col-meta";
      metaSpan.textContent = "Riesgo mono";

      btn.append(namesSpan, metaSpan);
      btn.addEventListener("click", () => {
        btn.blur();
        store.setSelection(lowStereo.map((w) => w.id));
      });
      clipWarns.slice(0, 3).forEach((w) => {
      const track = store.getTrackById(w.id);
      if (!track) return;
      const card = document.createElement("div");
      card.className = "collision-card is-mud";
      card.innerHTML = `
        <div class="collision-card-top">
          <button type="button" class="collision-item">
            <span class="col-names">🔴 Clipping: ${w.name}</span>
            <span class="col-meta">${w.peakDb.toFixed(1)} dBFS</span>
          </button>
        </div>
      `;
      card.querySelector(".collision-item").addEventListener("click", () => store.setSelection([w.id]));
      const actions = document.createElement("div");
      actions.className = "collision-actions";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mini-btn carve-btn suggested";
      btn.textContent = "⬇ Bajar −2.0 dB";
      btn.disabled = Boolean(track.locked);
      btn.addEventListener("click", async () => {
        btn.blur();
        const res = await abletonService.trimTrackClipGain(track, -2.0);
        if (res && !res.ok) this.showCarveFeedback(res);
      });
      actions.appendChild(btn);
      card.appendChild(actions);
      this.collisionList.appendChild(card);
    });

    phaseWarns.slice(0, 3).forEach((w) => {
      const track = store.getTrackById(w.id);
      if (!track) return;
      const card = document.createElement("div");
      card.className = "collision-card is-mud";
      card.innerHTML = `
        <div class="collision-card-top">
          <button type="button" class="collision-item">
            <span class="col-names">⚠ Fase / Cancelación Mono: ${w.name}</span>
            <span class="col-meta">Corr ${w.correlation}</span>
          </button>
        </div>
      `;
      card.querySelector(".collision-item").addEventListener("click", () => store.setSelection([w.id]));
      const actions = document.createElement("div");
      actions.className = "collision-actions";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mini-btn carve-btn suggested";
      btn.textContent = w.hasUtility ? "↔ Reducir Width (Utility)" : "ℹ Sin Utility en pista";
      btn.disabled = Boolean(track.locked);
      btn.addEventListener("click", async () => {
        btn.blur();
        const res = await abletonService.narrowTrackUtilityWidth(track, 0.25);
        if (res && !res.ok) this.showCarveFeedback(res);
      });
      actions.appendChild(btn);
      card.appendChild(actions);
      this.collisionList.appendChild(card);
    });

    subWarns.slice(0, 3).forEach((w) => {
      const track = store.getTrackById(w.id);
      if (!track) return;
      const card = document.createElement("div");
      card.className = "collision-card";
      card.innerHTML = `
        <div class="collision-card-top">
          <button type="button" class="collision-item">
            <span class="col-names">⚠ Sub inesperado (<150 Hz): ${w.name}</span>
            <span class="col-meta">~${formatFreq(w.peakHz)} (${w.lowEnergyDb} dB)</span>
          </button>
        </div>
      `;
      card.querySelector(".collision-item").addEventListener("click", () => store.setSelection([w.id]));
      const actions = document.createElement("div");
      actions.className = "collision-actions";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mini-btn carve-btn suggested";
      btn.textContent = w.hasEq ? `✂ HPF limpio @ ${w.suggestedHpfHz} Hz` : "ℹ Agregá EQ Eight en Live";
      btn.disabled = Boolean(track.locked);
      btn.addEventListener("click", async () => {
        btn.blur();
        const res = await abletonService.applyCleanHpf(track, w.suggestedHpfHz);
        if (res && !res.ok) this.showCarveFeedback(res);
      });
      actions.appendChild(btn);
      card.appendChild(actions);
      this.collisionList.appendChild(card);
    });

      card.appendChild(btn);
      this.collisionList.appendChild(card);
    }
  }
}