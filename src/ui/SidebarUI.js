import { ROLES } from "../data/roles.js";
import { ABLETON_QUICK_SWATCHES } from "../data/colorTemplates.js";
import {
  store, clamp, formatVolume, formatPan, yToFreq, formatFreq,
  abletonVolToDb, getApparentVolumeLevel, getTrackBaseY,
} from "../store.js";
import { abletonService } from "../services/abletonService.js";
import { getGibsonQuickEqForRole } from "../data/eqBands.js";

const SIDEBAR_ORDER_KEY = "owls3d_sidebar_order_v1";

export class SidebarUI {
  constructor({ onTrackVisualChanged, onOrbLabelChanged }) {
    this.onTrackVisualChanged = onTrackVisualChanged;
    this.onOrbLabelChanged = onOrbLabelChanged;

    this.sidebarEl = document.getElementById("sidebar");

    // Return A Reverb
    this.revDeviceName = document.getElementById("reverb-device-name");
    this.selReverbReturn = document.getElementById("sel-reverb-return");
    this.slRevDecay = document.getElementById("sl-rev-decay");
    this.valRevDecay = document.getElementById("val-rev-decay");
    this.slRevPre = document.getElementById("sl-rev-predelay");
    this.valRevPre = document.getElementById("val-rev-predelay");
    this.chkHideReverb3D = document.getElementById("chk-hide-reverb-3d");

    // Grupos
    this.groupsBar = document.getElementById("groups-bar");
    this.btnNewVGroup = document.getElementById("btn-new-vgroup");
    this.btnClearSel = document.getElementById("btn-clear-sel");
    this.chkShowBuses = document.getElementById("chk-show-buses");

    // Inspector
    this.inspName = document.getElementById("insp-name");
    this.inspRoleBadge = document.getElementById("insp-role-badge");
    this.inspSingle = document.getElementById("inspector-single");
    this.inspMulti = document.getElementById("inspector-multi");

    this.slPan = document.getElementById("sl-pan");
    this.valPan = document.getElementById("val-pan");
    this.slVol = document.getElementById("sl-vol");
    this.valVol = document.getElementById("val-vol");
    this.slSend = document.getElementById("sl-send");
    this.valSend = document.getElementById("val-send");
    this.slY = document.getElementById("sl-y");
    this.valY = document.getElementById("val-y");
    this.yReadonlyHint = document.getElementById("y-readonly-hint");
    this.slSize = document.getElementById("sl-size");
    this.valSize = document.getElementById("val-size");
    this.btnToggleShape = document.getElementById("btn-toggle-shape");
    this.btnQuickEq = document.getElementById("btn-quick-eq");
    this.quickEqFeedback = document.getElementById("quick-eq-feedback");
    this.eqTipBox = document.getElementById("eq-tip-box");

    // Popover de color
    this.colorPopover = document.getElementById("color-popover");
    this.colorPopoverTitle = document.getElementById("color-popover-title");
    this.btnCloseColorPopover = document.getElementById("btn-close-color-popover");
    this.colorSwatchesEl = document.getElementById("color-swatches");
    this.inpCustomColor = document.getElementById("inp-custom-color");
    this.colorTargetTrack = null;

    this.slGrpPan = document.getElementById("sl-grp-pan");
    this.valGrpPan = document.getElementById("val-grp-pan");
    this.slGrpVol = document.getElementById("sl-grp-vol");
    this.valGrpVol = document.getElementById("val-grp-vol");
    this.slGrpSend = document.getElementById("sl-grp-send");
    this.valGrpSend = document.getElementById("val-grp-send");
    this.slGrpSpread = document.getElementById("sl-grp-spread");
    this.valGrpSpread = document.getElementById("val-grp-spread");

    this.trackCountEl = document.getElementById("track-count");
    this.trackListEl = document.getElementById("track-list");

    this.multiSliderActive = false;
    this.multiBeforeSnapshot = null;
    this.multiBase = [];
    this.multiBaseAvg = { pan: 0, vol: 0, sendA: 0 };
    this.draggedTrackId = null;
    this.draggedBlockId = null;
    this.activeSingleSlider = null;
    this.singleSliderBefore = null;
    this._suppressNextScrollFocus = false;
    this._quickEqTimer = null;

    this.trackSearchQuery = "";
    this.trackFilterMode = "all"; // "all" | "eq" | "visible"

    this.initSidebarBlockReordering();
    this.initCollapsibleSections();
    this.initReverbUI();
    this.initGroupsUI();
    this.initInspectorUI();
    this.initColorPickerUI();
    this.initTrackSearchUI();
    this.initScenesUI();
    this.initSliderDoubleClickResets();

    store.on("session-autosaved", () => this.updateAutosaveBadge(false));
    store.on("session-restored", () => this.updateAutosaveBadge(true));
    store.on("session-cleared", () => {
      if (!this.autosaveBadge) return;
      this.autosaveBadge.textContent = "💾 Sin perfil";
      this.autosaveBadge.classList.remove("saved-ok");
      clearTimeout(this._autosaveBadgeTimer);
      this._autosaveBadgeTimer = setTimeout(() => {
        if (this.autosaveBadge) this.autosaveBadge.textContent = "💾 Perfil";
      }, 2200);
    });
    store.on("track-measured", () => {
      this.updateInspector();
      this.renderTrackList();
    });
    store.on("autoscan-state", () => this.syncAutoScanInspectorUI());
    store.on("track-automation-changed", () => {
      this.renderTrackList();
      this.updateInspector();
    });

    this.initSidebarRightClickDeselect();
  }

  _normalizeSearch(str) {
    return String(str || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
  }

  initSidebarBlockReordering() {
    if (!this.sidebarEl) return;
    const blocks = Array.from(this.sidebarEl.querySelectorAll(".sidebar-block[data-block]"));
    if (blocks.length === 0) return;

    // Restaurar orden guardado
    try {
      const savedOrder = JSON.parse(localStorage.getItem(SIDEBAR_ORDER_KEY) || "null");
      if (Array.isArray(savedOrder)) {
        savedOrder.forEach((id) => {
          const el = this.sidebarEl.querySelector(`.sidebar-block[data-block="${id}"]`);
          if (el) this.sidebarEl.appendChild(el);
        });
      }
    } catch {}

    const saveOrder = () => {
      const ids = Array.from(this.sidebarEl.querySelectorAll(".sidebar-block[data-block]")).map(
        (b) => b.dataset.block
      );
      try { localStorage.setItem(SIDEBAR_ORDER_KEY, JSON.stringify(ids)); } catch {}
    };

    const clearDropMarkers = () => {
      this.sidebarEl.querySelectorAll(".sidebar-block").forEach((b) => {
        b.classList.remove("block-drop-before", "block-drop-after", "block-dragging");
      });
    };

    blocks.forEach((block) => {
      const dragHandle = block.querySelector(".panel-title[draggable='true']");
      if (!dragHandle) return;

      dragHandle.addEventListener("dragstart", (e) => {
        this.draggedTrackId = null;
        this.draggedBlockId = block.dataset.block;
        block.classList.add("block-dragging");
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", `block:${this.draggedBlockId}`);
      });

      dragHandle.addEventListener("dragend", () => {
        this.draggedBlockId = null;
        clearDropMarkers();
      });

      block.addEventListener("dragover", (e) => {
        if (!this.draggedBlockId || this.draggedBlockId === block.dataset.block) return;
        e.preventDefault();
        const rect = block.getBoundingClientRect();
        const isTop = e.clientY < rect.top + rect.height / 2;
        block.classList.toggle("block-drop-before", isTop);
        block.classList.toggle("block-drop-after", !isTop);
      });

      block.addEventListener("dragleave", (e) => {
        if (!block.contains(e.relatedTarget)) {
          block.classList.remove("block-drop-before", "block-drop-after");
        }
      });

      block.addEventListener("drop", (e) => {
        if (!this.draggedBlockId || this.draggedBlockId === block.dataset.block) return;
        e.preventDefault();
        const draggedEl = this.sidebarEl.querySelector(`.sidebar-block[data-block="${this.draggedBlockId}"]`);
        if (!draggedEl) return;

        const rect = block.getBoundingClientRect();
        const insertBefore = e.clientY < rect.top + rect.height / 2;
        clearDropMarkers();

        if (insertBefore) this.sidebarEl.insertBefore(draggedEl, block);
        else this.sidebarEl.insertBefore(draggedEl, block.nextSibling);

        saveOrder();
      });
    });
  }

  initSidebarRightClickDeselect() {
    if (!this.sidebarEl) return;
    this.sidebarEl.addEventListener("contextmenu", (e) => {
      // No interferir con inputs, selects ni el color picker de swatches
      if (e.target?.closest?.("input, textarea, select, .track-swatch-btn")) return;
      e.preventDefault();
      if (store.selectedIds.size > 0) {
        store.setSelection([]);
      }
    });
  }

  _formatAutomationSummary(item) {
    const a = item?.automation;
    if (!a?.anyActive) return "";
    const parts = [];
    if (a.vol) parts.push("Volumen");
    if (a.pan) parts.push("Paneo");
    if (a.sendA) parts.push("Send A");
    return parts.join(", ");
  }

  _getGroupSiblingMuteContext(selectedTracks) {
    const nonGroups = (selectedTracks || []).filter((t) => !t.isGroup);
    if (nonGroups.length === 0) return null;

    const selIds = new Set(nonGroups.map((t) => t.id));

    // Buscar si toda la selección comparte un mismo Grupo Virtual o un mismo Bus de Ableton
    const vgIds = new Set(nonGroups.map((t) => t.vGroupId).filter(Boolean));
    if (vgIds.size === 1) {
      const vgId = Array.from(vgIds)[0];
      const vg = store.virtualGroups.find((g) => g.id === vgId);
      const others = store.tracks.filter(
        (t) => !t.isGroup && t.vGroupId === vgId && !selIds.has(t.id) && !this._isTrackHiddenAsEmpty(t)
      );
      if (vg && others.length > 0) {
        return { groupName: vg.name, others };
      }
    }

    const busIds = new Set(nonGroups.map((t) => t.groupId).filter(Boolean));
    if (busIds.size === 1) {
      const busId = Array.from(busIds)[0];
      const bus = store.getTrackById(busId);
      const others = store.tracks.filter(
        (t) => !t.isGroup && t.groupId === busId && !selIds.has(t.id) && !this._isTrackHiddenAsEmpty(t)
      );
      if (bus && others.length > 0) {
        return { groupName: bus.name, others };
      }
    }

    return null;
  }

  _ensureBatchSelectionBar() {
    if (this.inspMulti && !document.getElementById("insp-multi-batch-bar")) {
      const bar = document.createElement("div");
      bar.id = "insp-multi-batch-bar";
      bar.className = "batch-actions-row";
      bar.innerHTML = `
        <button type="button" id="btn-batch-mute" class="mini-btn" title="Mutear / desmutear toda la selección en lote">🔇 Mute sel.</button>
        <button type="button" id="btn-batch-solo" class="mini-btn" title="Solear / desolear toda la selección en lote">🎧 Solo sel.</button>
        <button type="button" id="btn-batch-mute-others" class="mini-btn hidden" title="Mutear el resto de las pistas del mismo grupo">🔇 Otras del grupo</button>
      `;
      this.inspMulti.appendChild(bar);
      this.btnBatchMute = bar.querySelector("#btn-batch-mute");
      this.btnBatchSolo = bar.querySelector("#btn-batch-solo");
      this.btnBatchMuteOthers = bar.querySelector("#btn-batch-mute-others");

      this.btnBatchMute.addEventListener("click", async () => {
        this.btnBatchMute.blur();
        const sel = store.getSelectedTracks();
        if (sel.length === 0) return;
        const allMuted = sel.every((t) => Boolean(t.mute));
        await abletonService.setBatchMute(sel, !allMuted, true);
        this.updateInspector();
      });

      this.btnBatchSolo.addEventListener("click", async () => {
        this.btnBatchSolo.blur();
        const sel = store.getSelectedTracks();
        if (sel.length === 0) return;
        const allSoloed = sel.every((t) => Boolean(t.solo));
        await abletonService.setBatchSolo(sel, !allSoloed, true);
        this.updateInspector();
      });

      this.btnBatchMuteOthers.addEventListener("click", async () => {
        this.btnBatchMuteOthers.blur();
        const ctx = this._getGroupSiblingMuteContext(store.getSelectedTracks());
        if (!ctx) return;
        const allOthersMuted = ctx.others.every((t) => Boolean(t.mute));
        await abletonService.setBatchMute(ctx.others, !allOthersMuted, true);
        this.updateInspector();
      });
    }

    if (this.inspSingle && !document.getElementById("btn-single-mute-others")) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.id = "btn-single-mute-others";
      btn.className = "mini-btn hidden";
      btn.style.cssText = "width:100%;margin-top:6px;";
      btn.addEventListener("click", async () => {
        btn.blur();
        const ctx = this._getGroupSiblingMuteContext(store.getSelectedTracks());
        if (!ctx) return;
        const allOthersMuted = ctx.others.every((t) => Boolean(t.mute));
        await abletonService.setBatchMute(ctx.others, !allOthersMuted, true);
        this.updateInspector();
      });
      if (this.eqTipBox && this.eqTipBox.parentElement === this.inspSingle) {
        this.inspSingle.insertBefore(btn, this.eqTipBox);
      } else {
        this.inspSingle.appendChild(btn);
      }
      this.btnSingleMuteOthers = btn;
    }

    if (this.inspSingle && !document.getElementById("insp-auto-banner")) {
      const banner = document.createElement("div");
      banner.id = "insp-auto-banner";
      banner.className = "insp-auto-banner hidden";
      this.inspSingle.prepend(banner);
      this.inspAutoBanner = banner;
    }
  }

  initTrackSearchUI() {
    if (!this.trackListEl?.parentNode) return;

    if (this.trackCountEl?.parentNode && !document.getElementById("autosave-badge")) {
      const badge = document.createElement("button");
      badge.type = "button";
      badge.id = "autosave-badge";
      badge.className = "autosave-badge";
      badge.textContent = "💾 Perfil";
      badge.title = "Autoguardado local de sesión activo · Clic para guardar ahora (gestionar en ⚙ Opciones)";
      badge.addEventListener("click", (e) => {
        e.stopPropagation();
        badge.blur();
        store.saveSessionNow();
      });
      this.trackCountEl.parentNode.insertBefore(badge, this.trackCountEl);
      this.autosaveBadge = badge;
    } else {
      this.autosaveBadge = document.getElementById("autosave-badge");
    }

    const bar = document.createElement("div");
    bar.className = "track-search-bar";
    bar.innerHTML = `
      <div class="track-search-input-wrap">
        <span class="track-search-icon" aria-hidden="true">⌕</span>
        <input id="track-search-input" class="track-search-input" type="text" placeholder="Buscar pista, rol o grupo... (Ctrl+F)" autocomplete="off" spellcheck="false" />
        <button type="button" id="btn-clear-search" class="track-search-clear hidden" title="Limpiar búsqueda (Esc)">×</button>
      </div>
      <div class="track-filter-chips" role="group" aria-label="Filtro rápido de pistas">
        <button type="button" class="track-filter-chip active" data-filter="all">Todas</button>
        <button type="button" class="track-filter-chip" data-filter="eq" title="Solo pistas con EQ detectado">EQ</button>
        <button type="button" class="track-filter-chip" data-filter="visible" title="Solo pistas visibles y sin mute">Activas</button>
      </div>
    `;
    this.trackListEl.parentNode.insertBefore(bar, this.trackListEl);

    this.inpTrackSearch = bar.querySelector("#track-search-input");
    this.btnClearSearch = bar.querySelector("#btn-clear-search");
    this.filterChipBtns = bar.querySelectorAll(".track-filter-chip");

    const syncClearBtn = () => {
      const active = Boolean(this.trackSearchQuery || this.trackFilterMode !== "all");
      this.btnClearSearch.classList.toggle("hidden", !active);
    };

    this.inpTrackSearch.addEventListener("input", () => {
      this.trackSearchQuery = this.inpTrackSearch.value.trim();
      syncClearBtn();
      this.renderTrackList();
    });

    this.inpTrackSearch.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") {
        this.clearTrackSearch();
        this.inpTrackSearch.blur();
      }
    });

    this.btnClearSearch.addEventListener("click", () => {
      this.btnClearSearch.blur();
      this.clearTrackSearch();
    });

    this.filterChipBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        btn.blur();
        this.trackFilterMode = btn.dataset.filter || "all";
        this.filterChipBtns.forEach((b) => b.classList.toggle("active", b === btn));
        syncClearBtn();
        this.renderTrackList();
      });
    });

    document.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        const tag = document.activeElement?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA") return;
        e.preventDefault();
        if (document.body.classList.contains("sidebar-hidden")) {
          document.body.classList.remove("sidebar-hidden");
          window.dispatchEvent(new Event("resize"));
        }
        this.inpTrackSearch.focus();
        this.inpTrackSearch.select();
      }
    });
  }

  clearTrackSearch() {
    this.trackSearchQuery = "";
    this.trackFilterMode = "all";
    if (this.inpTrackSearch) this.inpTrackSearch.value = "";
    this.btnClearSearch?.classList.add("hidden");
    this.filterChipBtns?.forEach((b) => b.classList.toggle("active", b.dataset.filter === "all"));
    this.renderTrackList();
  }

  updateAutosaveBadge(restored = false) {
    if (!this.autosaveBadge) return;
    const dt = store.lastAutosaveAt ? new Date(store.lastAutosaveAt) : new Date();
    const hhmm = dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const banksCount = Object.values(store.banks).filter(Boolean).length;
    this.autosaveBadge.textContent = restored ? "💾 Restaurado" : "💾 Guardado";
    this.autosaveBadge.title = restored
      ? `Perfil restaurado (${hhmm}) · ${banksCount} banco(s) y ${store.virtualGroups.length} grupo(s) · Clic para guardar ahora`
      : `Último autoguardado: ${hhmm} · ${banksCount} banco(s) · Clic para guardar ahora`;
    this.autosaveBadge.classList.add("saved-ok");
    clearTimeout(this._autosaveBadgeTimer);
    this._autosaveBadgeTimer = setTimeout(() => {
      if (!this.autosaveBadge) return;
      this.autosaveBadge.textContent = "💾 Perfil";
      this.autosaveBadge.classList.remove("saved-ok");
    }, 2400);
  }

  matchesTrackFilter(item, groupLabel = "") {
    if (this.trackFilterMode === "eq" && !item.eq?.hasDevice) return false;
    if (this.trackFilterMode === "visible" && (item.hidden || item.mute)) return false;

    if (!this.trackSearchQuery) return true;
    const q = this._normalizeSearch(this.trackSearchQuery);
    const roleLabel = ROLES[item.role]?.label || item.role || "";
    const haystack = this._normalizeSearch(`${item.name} ${roleLabel} ${groupLabel}`);
    return haystack.includes(q);
  }

  _isTrackHiddenAsEmpty(item) {
    if (!store.settings.hideEmptyTracks) return false;
    if (!item.isGroup) return Boolean(item.isEmpty);
    const children = store.tracks.filter((c) => c.groupId === item.id);
    if (children.length === 0) return Boolean(item.isEmpty);
    return children.every((c) => Boolean(c.isEmpty));
  }

  initCollapsibleSections() {
    document.querySelectorAll(".collapsible-section").forEach((sec) => {
      const title = sec.querySelector(".clickable-title");
      const arrow = sec.querySelector(".sec-arrow");
      if (!title) return;
      title.addEventListener("click", () => {
        const collapsed = sec.classList.toggle("collapsed");
        if (arrow) arrow.textContent = collapsed ? "▶" : "▼";
      });
    });
  }

  initReverbUI() {
    this.selReverbReturn?.addEventListener("change", () => {
      this.selReverbReturn.blur();
      abletonService.selectReverbReturn(parseInt(this.selReverbReturn.value, 10) || 0);
    });
    this.slRevDecay.addEventListener("input", () => abletonService.setReverbDecay(parseFloat(this.slRevDecay.value)));
    this.slRevDecay.addEventListener("change", () => abletonService.setReverbDecay(parseFloat(this.slRevDecay.value), true));
    this.slRevPre.addEventListener("input", () => abletonService.setReverbPredelay(parseFloat(this.slRevPre.value)));
    this.slRevPre.addEventListener("change", () => abletonService.setReverbPredelay(parseFloat(this.slRevPre.value), true));

    this.chkHideReverb3D.checked = !store.settings.showReverbCubes;
    this.chkHideReverb3D.addEventListener("change", () => {
      store.updateSettings({ showReverbCubes: !this.chkHideReverb3D.checked });
    });
  }

  updateReverbUI() {
    if (this.selReverbReturn) {
      const returns = store.reverbReturns || [];
      this.selReverbReturn.innerHTML = "";
      if (returns.length === 0) {
        const opt = document.createElement("option");
        opt.value = "0";
        opt.textContent = "Return A (sin detectar)";
        this.selReverbReturn.appendChild(opt);
        this.selReverbReturn.disabled = true;
      } else {
        returns.forEach((ret) => {
          const opt = document.createElement("option");
          opt.value = String(ret.index);
          opt.textContent = ret.connected
            ? `Return ${ret.letter} · ${ret.name} (${ret.adapterName})`
            : `Return ${ret.letter} · ${ret.name} (sin reverb)`;
          if (ret.index === store.selectedReverbIndex) opt.selected = true;
          this.selReverbReturn.appendChild(opt);
        });
        this.selReverbReturn.disabled = false;
      }
    }

    const r = store.reverbInfo;
    this.revDeviceName.textContent = r.connected ? r.adapterName : r.deviceName;
    this.slRevDecay.disabled = !r.decayParam;
    this.slRevPre.disabled = !r.predelayParam;
    this.slRevDecay.value = r.decay;
    this.slRevPre.value = r.predelay;
    this.valRevDecay.textContent = r.decayParam ? `${Math.round(r.decay * 100)}%` : "--";
    this.valRevPre.textContent = r.predelayParam ? `${Math.round(r.predelay * 100)}%` : "--";
    this.chkHideReverb3D.checked = !store.settings.showReverbCubes;
  }

  initGroupsUI() {
    this.btnClearSel.addEventListener("click", () => store.setSelection([]));
    this.chkShowBuses.checked = Boolean(store.showBuses);
    this.chkShowBuses.addEventListener("change", () => {
      store.showBuses = this.chkShowBuses.checked;
      this.onTrackVisualChanged();
      this.renderTrackList();
    });

    this.btnNewVGroup.addEventListener("click", () => {
      this.btnNewVGroup.blur();
      const name = prompt("Nombre del grupo virtual en el front (mantiene las pistas en su Bus real de Ableton):");
      if (!name || !name.trim()) return;
      const before = store.captureSnapshot();
      const vg = store.createVirtualGroup(name);
      store.getSelectedTracks().filter((t) => !t.isGroup).forEach((t) => (t.vGroupId = vg.id));
      store.pushHistory(before);
      this.renderGroupsBar();
      this.renderTrackList();
    });
  }

  renderGroupsBar() {
    this.groupsBar.innerHTML = "";

    const buses = store.tracks.filter((t) => t.isGroup && !this._isTrackHiddenAsEmpty(t));
    buses.forEach((bus) => {
      const children = store.tracks.filter((t) => t.groupId === bus.id && !this._isTrackHiddenAsEmpty(t));
      if (children.length === 0) return;
      const ids = children.map((c) => c.id);
      const btn = document.createElement("button");
      btn.className = "group-chip";
      btn.dataset.ids = ids.join(",");
      btn.innerHTML = `<span class="track-swatch" style="background:${bus.colorHex}"></span>📁 ${bus.name} (${children.length})`;
      btn.addEventListener("click", () => { btn.blur(); store.setSelection(ids); });
      this.groupsBar.appendChild(btn);
    });

    store.virtualGroups.forEach((vg) => {
      const children = store.tracks.filter((t) => t.vGroupId === vg.id && !this._isTrackHiddenAsEmpty(t));
      const ids = children.map((c) => c.id);
      const btn = document.createElement("button");
      btn.className = "group-chip";
      btn.dataset.ids = ids.join(",");
      btn.innerHTML = `<span class="track-swatch" style="background:${vg.color}"></span>◈ ${vg.name} (${children.length})`;
      btn.addEventListener("click", () => { btn.blur(); if (ids.length) store.setSelection(ids); });

      btn.addEventListener("dragover", (e) => {
        if (!this.draggedTrackId) return;
        e.preventDefault();
        btn.classList.add("drop-over");
      });
      btn.addEventListener("dragleave", () => btn.classList.remove("drop-over"));
      btn.addEventListener("drop", (e) => {
        e.preventDefault();
        btn.classList.remove("drop-over");
        if (this.draggedTrackId) store.assignTrackToVirtualGroup(this.draggedTrackId, vg.id);
      });
      this.groupsBar.appendChild(btn);
    });

    const nonBusIds = store.tracks
      .filter((t) => !t.isGroup && !t.locked && !t.hidden && !this._isTrackHiddenAsEmpty(t))
      .map((t) => t.id);
    if (nonBusIds.length > 1) {
      const btnAll = document.createElement("button");
      btnAll.className = "group-chip";
      btnAll.dataset.ids = nonBusIds.join(",");
      btnAll.textContent = `✦ Todas (${nonBusIds.length})`;
      btnAll.addEventListener("click", () => { btnAll.blur(); store.setSelection(nonBusIds); });
      this.groupsBar.appendChild(btnAll);
    }

    if (this.groupsBar.children.length === 0) {
      this.groupsBar.innerHTML = `<span style="font-size:11px; color:var(--text-muted)">Creá "+ Grupo" y arrastrá pistas adentro, o usá Ctrl+G en Ableton.</span>`;
    }
    this.syncSelectionHighlights();
  }

  _formatQuickEqSummary(item, presetBands) {
    const roleLabel = ROLES[item.role]?.label || item.role;
    const parts = (presetBands || [])
      .filter((b) => b && b.on !== false)
      .slice(0, 4)
      .map((b) => {
        if (b.type === 0 || b.type === 1) return `HPF ${formatFreq(b.freqHz)}`;
        const sign = b.gainDb > 0 ? "+" : "";
        return `${sign}${b.gainDb.toFixed(1)}dB @ ${formatFreq(b.freqHz)}`;
      });
    return `✓ Quick EQ (${roleLabel}): ${parts.join(" · ") || "curva aplicada"}`;
  }

  initInspectorUI() {
    const startSingle = (sl) => {
      const sel = store.getSelectedTracks();
      if (sel.length !== 1 || sel[0].locked) return;
      if (sl === this.slY && !sel[0].eq?.hasDevice) return;
      this.activeSingleSlider = sl;
      this.singleSliderBefore = store.captureSnapshot();
      sel[0].isDragging = true;
    };
    const endSingle = () => {
      if (!this.activeSingleSlider && !this.singleSliderBefore) return;
      const sel = store.getSelectedTracks();
      const wasY = this.activeSingleSlider === this.slY;
      this.activeSingleSlider = null;

      if (sel.length === 1) {
        const item = sel[0];
        item._ableton.setPanLive(item.pan, true);
        item._ableton.setVolLive(item.vol, true);
        item._ableton.setSendALive(item.sendA, true);
        if (wasY && item.eq?.hasDevice) {
          abletonService.applyYAxisTiltEq(item, { immediate: true });
        }
        item.isDragging = false;
      }
      if (this.singleSliderBefore) {
        store.pushHistory(this.singleSliderBefore);
        this.singleSliderBefore = null;
      }
    };

    [this.slPan, this.slVol, this.slSend, this.slY, this.slSize].forEach((sl) => {
      sl.addEventListener("pointerdown", () => startSingle(sl));
      sl.addEventListener("pointerup", endSingle);
      sl.addEventListener("change", endSingle);
    });

    this.slPan.addEventListener("input", () => {
      const sel = store.getSelectedTracks();
      if (sel.length !== 1 || sel[0].locked) return;
      sel[0].pan = parseFloat(this.slPan.value);
      sel[0]._ableton.setPanLive(sel[0].pan);
      this.onTrackVisualChanged(sel[0]);
      this.updateInspector();
    });

    this.slVol.addEventListener("input", () => {
      const sel = store.getSelectedTracks();
      if (sel.length !== 1 || sel[0].locked) return;
      sel[0].vol = parseFloat(this.slVol.value);
      sel[0]._ableton.setVolLive(sel[0].vol);
      this.onTrackVisualChanged(sel[0]);
      this.updateInspector();
    });

    this.slSend.addEventListener("input", () => {
      const sel = store.getSelectedTracks();
      if (sel.length !== 1 || sel[0].locked) return;
      sel[0].sendA = parseFloat(this.slSend.value);
      sel[0]._ableton.setSendALive(sel[0].sendA);
      this.onTrackVisualChanged(sel[0]);
      this.updateInspector();
    });

    this.slY.addEventListener("input", () => {
      const sel = store.getSelectedTracks();
      if (sel.length !== 1 || sel[0].locked || !sel[0].eq?.hasDevice) return;
      sel[0].y = parseFloat(this.slY.value);
      abletonService.applyYAxisTiltEq(sel[0], { immediate: false });
      this.onTrackVisualChanged(sel[0]);
      this.updateInspector();
    });

    this.slSize.addEventListener("input", () => {
      const sel = store.getSelectedTracks();
      if (sel.length !== 1 || sel[0].locked) return;
      sel[0].sizeScale = parseFloat(this.slSize.value);
      this.onTrackVisualChanged(sel[0]);
      this.updateInspector();
    });

    this.btnToggleShape.addEventListener("click", () => {
      this.btnToggleShape.blur();
      const sel = store.getSelectedTracks();
      if (sel.length !== 1) return;
      store.pushHistory(store.captureSnapshot());
      sel[0].shape = sel[0].shape === "oblong" ? "sphere" : "oblong";
      this.onTrackVisualChanged(sel[0]);
      this.updateInspector();
    });

    this.btnQuickEq.addEventListener("click", async () => {
      this.btnQuickEq.blur();
      const sel = store.getSelectedTracks();
      if (sel.length !== 1 || sel[0].locked || !sel[0].eq?.hasDevice) return;
      const item = sel[0];
      const presetBands = getGibsonQuickEqForRole(item.role);

      this.btnQuickEq.disabled = true;
      this.btnQuickEq.textContent = "⏳ Aplicando EQ...";
      try {
        const ok = await abletonService.applyEqPreset(item, presetBands, true);
        if (ok) {
          item._lastCarve = { at: performance.now(), strategy: "quick_eq" };
          this.onTrackVisualChanged(item);
          this.btnQuickEq.textContent = "✓ EQ Aplicada";
          this.btnQuickEq.classList.add("applied-flash");
          if (this.quickEqFeedback) {
            this.quickEqFeedback.textContent = this._formatQuickEqSummary(item, presetBands);
            this.quickEqFeedback.classList.remove("hidden");
          }
          clearTimeout(this._quickEqTimer);
          this._quickEqTimer = setTimeout(() => {
            this.btnQuickEq.classList.remove("applied-flash");
            this.updateInspector();
            this.quickEqFeedback?.classList.add("hidden");
          }, 4200);
        } else if (item.eq?.needsConfigure && this.quickEqFeedback) {
          this.quickEqFeedback.textContent =
            "⚠ En Ableton: tocá 'Configure' en Pro-Q 3, mové Bandas 1–8 (Freq/Gain/Q/Shape) y re-escaneá (↻).";
          this.quickEqFeedback.classList.remove("hidden");
        }
      } finally {
        this.btnQuickEq.disabled = item.locked || !item.eq?.hasDevice;
      }
    });

    // Sliders de Conjunto
    const beginMulti = () => {
      const sel = store.getSelectedTracks().filter((t) => !t.locked);
      if (sel.length < 2) return;
      this.multiSliderActive = true;
      this.multiBeforeSnapshot = store.captureSnapshot();
      this.multiBase = sel.map((item) => {
        item.isDragging = true;
        return { item, pan: item.pan, vol: item.vol, sendA: item.sendA };
      });
      this.multiBaseAvg = {
        pan: sel.reduce((a, b) => a + b.pan, 0) / sel.length,
        vol: sel.reduce((a, b) => a + b.vol, 0) / sel.length,
        sendA: sel.reduce((a, b) => a + b.sendA, 0) / sel.length,
      };
    };

    const endMulti = () => {
      if (!this.multiSliderActive) return;
      for (const b of this.multiBase) {
        b.item._ableton.setPanLive(b.item.pan, true);
        b.item._ableton.setVolLive(b.item.vol, true);
        b.item._ableton.setSendALive(b.item.sendA, true);
        b.item.isDragging = false;
      }
      if (this.multiBeforeSnapshot) store.pushHistory(this.multiBeforeSnapshot);
      this.multiSliderActive = false;
      this.multiBeforeSnapshot = null;
      this.multiBase = [];
      this.updateInspector();
    };

    [this.slGrpPan, this.slGrpVol, this.slGrpSend, this.slGrpSpread].forEach((sl) => {
      sl.addEventListener("pointerdown", beginMulti);
      sl.addEventListener("pointerup", endMulti);
      sl.addEventListener("change", endMulti);
    });

    this.slGrpPan.addEventListener("input", () => {
      if (!this.multiSliderActive) beginMulti();
      const targetAvg = parseFloat(this.slGrpPan.value);
      const delta = targetAvg - this.multiBaseAvg.pan;
      this.valGrpPan.textContent = formatPan(targetAvg);
      for (const b of this.multiBase) {
        b.item.pan = clamp(b.pan + delta, -1, 1);
        b.item._ableton.setPanLive(b.item.pan);
      }
      this.onTrackVisualChanged();
    });

    this.slGrpVol.addEventListener("input", () => {
      if (!this.multiSliderActive) beginMulti();
      const targetAvg = parseFloat(this.slGrpVol.value);
      const delta = targetAvg - this.multiBaseAvg.vol;
      this.valGrpVol.textContent = formatVolume(targetAvg, store.settings.volUnit);
      for (const b of this.multiBase) {
        b.item.vol = clamp(b.vol + delta, 0, 1);
        b.item._ableton.setVolLive(b.item.vol);
      }
      this.onTrackVisualChanged();
    });

    this.slGrpSend.addEventListener("input", () => {
      if (!this.multiSliderActive) beginMulti();
      const targetAvg = parseFloat(this.slGrpSend.value);
      const delta = targetAvg - this.multiBaseAvg.sendA;
      this.valGrpSend.textContent = `${Math.round(targetAvg * 100)}%`;
      for (const b of this.multiBase) {
        b.item.sendA = clamp(b.sendA + delta, 0, 1);
        b.item._ableton.setSendALive(b.item.sendA);
      }
      this.onTrackVisualChanged();
    });

    this.slGrpSpread.addEventListener("input", () => {
      if (!this.multiSliderActive) beginMulti();
      const factor = parseFloat(this.slGrpSpread.value);
      this.valGrpSpread.textContent = `${Math.round(factor * 100)}%`;
      for (const b of this.multiBase) {
        b.item.pan = clamp(this.multiBaseAvg.pan + (b.pan - this.multiBaseAvg.pan) * factor, -1, 1);
        b.item._ableton.setPanLive(b.item.pan);
      }
      this.onTrackVisualChanged();
    });
    
    this._initInspectorSpectralScanUI();
    this._initInspectorDynamicsUI();
  }


  initSliderDoubleClickResets() {
    const resetSingle = (slider, applyFn) => {
      slider?.addEventListener("dblclick", () => {
        if (slider.disabled) return;
        const sel = store.getSelectedTracks();
        if (sel.length !== 1 || sel[0].locked) return;
        store.pushHistory(store.captureSnapshot());
        applyFn(sel[0]);
        this.onTrackVisualChanged(sel[0]);
        this.updateInspector();
      });
    };

    resetSingle(this.slPan, (item) => {
      item.pan = 0;
      item._ableton.setPanLive(0, true);
    });
    resetSingle(this.slVol, (item) => {
      item.vol = 0.85;
      item._ableton.setVolLive(0.85, true);
    });
    resetSingle(this.slSend, (item) => {
      item.sendA = 0;
      item._ableton.setSendALive(0, true);
    });
    resetSingle(this.slY, (item) => {
      if (!item.eq?.hasDevice) return;
      item.y = getTrackBaseY(item);
      abletonService.applyYAxisTiltEq(item, { immediate: true });
    });
    resetSingle(this.slSize, (item) => {
      item.sizeScale = 1.0;
    });

    const resetMulti = (slider, applyFn) => {
      slider?.addEventListener("dblclick", () => {
        const sel = store.getSelectedTracks().filter((t) => !t.locked);
        if (sel.length < 2) return;
        store.pushHistory(store.captureSnapshot());
        sel.forEach(applyFn);
        this.onTrackVisualChanged();
        this.updateInspector();
      });
    };

    resetMulti(this.slGrpPan, (item) => {
      item.pan = 0;
      item._ableton.setPanLive(0, true);
    });
    resetMulti(this.slGrpVol, (item) => {
      item.vol = 0.85;
      item._ableton.setVolLive(0.85, true);
    });
    resetMulti(this.slGrpSend, (item) => {
      item.sendA = 0;
      item._ableton.setSendALive(0, true);
    });

    this.slRevDecay?.addEventListener("dblclick", () => {
      if (this.slRevDecay.disabled) return;
      abletonService.setReverbDecay(0.5, true);
    });
    this.slRevPre?.addEventListener("dblclick", () => {
      if (this.slRevPre.disabled) return;
      abletonService.setReverbPredelay(0.2, true);
    });
  }

  initColorPickerUI() {
    if (this.colorPopover && this.colorPopover.parentElement !== document.body) {
      document.body.appendChild(this.colorPopover);
    }

    this.colorSwatchesEl.innerHTML = "";
    ABLETON_QUICK_SWATCHES.forEach((hex) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "swatch-btn";
      btn.dataset.hex = hex;
      btn.style.background = hex;
      btn.title = hex;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        btn.blur();
        if (!this.colorTargetTrack) return;
        abletonService.setTrackColor(this.colorTargetTrack, hex, true);
        this.closeColorPopover();
      });
      this.colorSwatchesEl.appendChild(btn);
    });

    this.inpCustomColor.addEventListener("change", () => {
      if (!this.colorTargetTrack) return;
      abletonService.setTrackColor(this.colorTargetTrack, this.inpCustomColor.value, true);
      this.closeColorPopover();
    });

    this.btnCloseColorPopover?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.closeColorPopover();
    });

    document.addEventListener("pointerdown", (e) => {
      if (
        this.colorPopover &&
        !this.colorPopover.classList.contains("hidden") &&
        !this.colorPopover.contains(e.target) &&
        !e.target.closest?.(".track-swatch-btn")
      ) {
        this.closeColorPopover();
      }
    });
  }

  openColorPopover(item, clientX, clientY) {
    if (!this.colorPopover || !item) return;

    if (!this.colorPopover.classList.contains("hidden") && this.colorTargetTrack?.id === item.id) {
      this.closeColorPopover();
      return;
    }

    this.colorTargetTrack = item;
    this.colorPopoverTitle.textContent = item.name;
    this.inpCustomColor.value = /^#[0-9a-f]{6}$/i.test(item.colorHex) ? item.colorHex : "#3b82f6";
    this.colorSwatchesEl.querySelectorAll(".swatch-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.hex.toLowerCase() === item.colorHex.toLowerCase());
    });

    this.colorPopover.style.zIndex = "9600";
    this.colorPopover.classList.remove("hidden");
    const pw = this.colorPopover.offsetWidth || 198;
    const ph = this.colorPopover.offsetHeight || 150;
    const left = Math.max(8, Math.min(window.innerWidth - pw - 8, clientX - pw + 24));
    const top = Math.max(8, Math.min(window.innerHeight - ph - 8, clientY + 10));
    this.colorPopover.style.left = `${left}px`;
    this.colorPopover.style.top = `${top}px`;
  }

  isColorPopoverOpen() {
    return Boolean(this.colorPopover && !this.colorPopover.classList.contains("hidden"));
  }

  closeColorPopover() {
    this.colorPopover?.classList.add("hidden");
    this.colorTargetTrack = null;
  }

  _getExpandableMacroForSelection() {
    const sel = store.getSelectedTracks();
    if (sel.length === 0) return null;

    if (sel.length === 1 && sel[0].isGroup) {
      return { macroId: `bus:${sel[0].id}`, name: sel[0].name };
    }

    const selIds = new Set(sel.map((t) => String(t.id)));
    for (const vg of store.virtualGroups) {
      const children = store.tracks.filter((t) => t.vGroupId === vg.id && !t.hidden && !t.isReference);
      if (children.length > 0 && children.length === selIds.size && children.every((c) => selIds.has(String(c.id)))) {
        return { macroId: `vg:${vg.id}`, name: vg.name };
      }
    }

    for (const bus of store.tracks.filter((t) => t.isGroup)) {
      const children = store.tracks.filter((t) => t.groupId === bus.id && !t.hidden && !t.isReference);
      if (children.length > 0 && children.length === selIds.size && children.every((c) => selIds.has(String(c.id)))) {
        return { macroId: `bus:${bus.id}`, name: bus.name };
      }
    }

    return null;
  }

  _syncMacroExpandButton() {
    const inspectorBody = document.querySelector("#inspector .section-body");
    if (!inspectorBody) return;
    if (!this.btnExpandMacroStem) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.id = "btn-expand-macro-stem";
      btn.className = "mini-btn primary-soft hidden";
      btn.style.width = "100%";
      btn.style.marginTop = "7px";
      btn.addEventListener("click", () => {
        btn.blur();
        const curMacroId = btn.dataset.macroId;
        if (!curMacroId) return;
        if (store.viewMode === "macro" && store.expandedMacroId === curMacroId) {
          store.exitMacroDrillDown();
        } else {
          store.enterMacroBus(curMacroId);
        }
      });
      inspectorBody.appendChild(btn);
      this.btnExpandMacroStem = btn;
    }

    const match = this._getExpandableMacroForSelection();
    const activeExpanded = store.viewMode === "macro" && store.expandedMacroId;
    const targetId = match?.macroId || activeExpanded || "";

    if (!targetId) {
      this.btnExpandMacroStem.classList.add("hidden");
      this.btnExpandMacroStem.dataset.macroId = "";
      return;
    }

    const isHere = store.viewMode === "macro" && store.expandedMacroId === targetId;
    this.btnExpandMacroStem.dataset.macroId = targetId;
    this.btnExpandMacroStem.classList.remove("hidden");
    this.btnExpandMacroStem.textContent = isHere
      ? "← Volver a vista Macro"
      : `🔍 Entrar / Expandir Stem (${match?.name || "Stem"})`;
  }

  _initInspectorSpectralScanUI() {
    if (this.inspSingle && !document.getElementById("insp-spectral-scan-box")) {
      const box = document.createElement("div");
      box.id = "insp-spectral-scan-box";
      box.className = "insp-spectral-box";
      box.innerHTML = `
        <div class="insp-measured-row">
          <span id="insp-measured-badge" class="measured-badge is-est">~ Estimado</span>
          <span id="insp-measured-meta" class="measured-meta-line"></span>
          <button type="button" id="btn-clear-measured" class="icon-btn hidden" title="Borrar medición real y volver a estimación por rol">✕</button>
        </div>
        <div id="insp-mini-rta" class="insp-mini-rta hidden" aria-label="Mini-RTA medido de 7 bandas"></div>
        <div id="insp-track-alerts" class="insp-track-alerts hidden"></div>
        <div class="row" style="margin-top:5px;margin-bottom:0;">
          <button type="button" id="btn-scan-track" class="mini-btn" title="Solea brevemente esta pista y mide su frecuencia, dispersión, ancho M/S y Crest reales">
            🎙 Escanear Pista
          </button>
        </div>
        <div id="insp-scan-feedback" class="insp-scan-feedback hidden"></div>
      `;

      if (this.eqTipBox && this.eqTipBox.parentElement === this.inspSingle) {
        this.inspSingle.insertBefore(box, this.eqTipBox);
      } else {
        this.inspSingle.appendChild(box);
      }

      this.inspMeasuredBadge = box.querySelector("#insp-measured-badge");
      this.inspMeasuredMeta = box.querySelector("#insp-measured-meta");
      this.btnClearMeasured = box.querySelector("#btn-clear-measured");
      this.btnScanTrack = box.querySelector("#btn-scan-track");
      this.inspScanFeedback = box.querySelector("#insp-scan-feedback");
      this.inspMiniRta = box.querySelector("#insp-mini-rta");
      this.inspTrackAlerts = box.querySelector("#insp-track-alerts");

      this.btnClearMeasured.addEventListener("click", () => {
        this.btnClearMeasured.blur();
        const cur = store.getSelectedTracks()[0];
        if (!cur) return;
        store.clearTrackMeasuredProfile(cur.id, { resetY: false });
        this._showInspScanFeedback("Medición borrada (volvió a ~ Estimado).", false);
      });

      this.btnScanTrack.addEventListener("click", async () => {
        this.btnScanTrack.blur();
        if (abletonService.isSpectralScanBusy()) {
          abletonService.cancelSpectralScan();
          return;
        }
        const cur = store.getSelectedTracks()[0];
        if (!cur) return;
        const res = await abletonService.scanTrackSpectral(cur);
        if (!res.ok) {
          this._showInspScanFeedback(res.reason || "No se pudo escanear la pista.", true);
        } else if (res.silentCount > 0) {
          this._showInspScanFeedback(
            cur.measuredProfile
              ? "Silencio en este compás (se conservó la medición previa)."
              : "Sin señal suficiente en este compás (probá donde suene la pista).",
            true
          );
        } else {
          const hz = res.results?.[0]?.centroidHz;
          this._showInspScanFeedback(
            `✓ Medido${res.simulated ? " (Demo)" : ""}: ${hz ? formatFreq(hz) : "perfil actualizado"}`,
            false
          );
        }
      });
    }

    if (this.inspMulti && !document.getElementById("btn-scan-selected-tracks")) {
      const multiBtn = document.createElement("button");
      multiBtn.type = "button";
      multiBtn.id = "btn-scan-selected-tracks";
      multiBtn.className = "mini-btn primary-soft";
      multiBtn.style.cssText = "width:100%;margin-top:6px;";
      multiBtn.textContent = "🎙 Escanear Selección";
      multiBtn.title = "Escanea espectralmente una por una las pistas seleccionadas";
      multiBtn.addEventListener("click", async () => {
        multiBtn.blur();
        if (abletonService.isSpectralScanBusy()) {
          abletonService.cancelSpectralScan();
          return;
        }
        const targets = store.getSelectedTracks().filter((t) => !t.isReference && !t.mute);
        const res = await abletonService.scanTracksSpectral(targets);
        if (!res.ok && !res.aborted && res.reason) {
          alert(res.reason);
        }
      });
      this.inspMulti.appendChild(multiBtn);
      this.btnScanSelectedTracks = multiBtn;
    }
  }

  _showInspScanFeedback(msg, isWarn = false) {
    if (!this.inspScanFeedback) return;
    clearTimeout(this._inspScanTimer);
    this.inspScanFeedback.textContent = msg;
    this.inspScanFeedback.className = "insp-scan-feedback" + (isWarn ? " is-warn" : "");
    this._inspScanTimer = setTimeout(() => {
      this.inspScanFeedback?.classList.add("hidden");
    }, 4800);
  }

  _renderInspectorMiniRta(item) {
    if (!this.inspMiniRta) return;
    const mp = item?.measuredProfile;
    if (!mp || !Array.isArray(mp.bands) || mp.bands.length < 7) {
      this.inspMiniRta.classList.add("hidden");
      this.inspMiniRta.innerHTML = "";
      return;
    }

    const meta = [
      { short: "SUB", label: "Sub (20–60 Hz)", color: "#ef4444" },
      { short: "BAS", label: "Graves (60–250 Hz)", color: "#f97316" },
      { short: "LMD", label: "Med-Graves (250–500 Hz)", color: "#f59e0b" },
      { short: "MID", label: "Medios (500–2k Hz)", color: "#22c55e" },
      { short: "PRS", label: "Presencia (2k–4k Hz)", color: "#06b6d4" },
      { short: "BRI", label: "Brillo (4k–8k Hz)", color: "#3b82f6" },
      { short: "AIR", label: "Aire (8k–20k Hz)", color: "#a855f7" },
    ];

    let maxDb = -Infinity;
    for (let i = 0; i < 7; i++) {
      const d = mp.bands[i]?.db;
      if (Number.isFinite(d) && d > maxDb) maxDb = d;
    }

    this.inspMiniRta.innerHTML = "";
    for (let i = 0; i < 7; i++) {
      const b = mp.bands[i] || {};
      const m = meta[i];
      const db = Number.isFinite(b.db) ? b.db : -100;
      const rel = Number.isFinite(maxDb) && db > -90 ? clamp((db - (maxDb - 36)) / 36, 0, 1) : 0;
      const pct = db > -85 ? Math.max(6, Math.round(rel * 100)) : 0;

      const col = document.createElement("div");
      col.className = "insp-rta-col";
      const hzTxt = Number.isFinite(b.peakHz) ? ` · pico ~${formatFreq(b.peakHz)}` : "";
      const wTxt = Number.isFinite(b.width) ? ` · M/S ${Math.round(b.width * 100)}%` : "";
      col.title = `${m.label}\nNivel: ${db > -90 ? db.toFixed(1) + " dB" : "-∞"}${hzTxt}${wTxt}`;

      const track = document.createElement("div");
      track.className = "insp-rta-track";
      const fill = document.createElement("div");
      fill.className = "insp-rta-fill";
      fill.style.height = `${pct}%`;
      fill.style.background = m.color;
      track.appendChild(fill);

      const lbl = document.createElement("span");
      lbl.className = "insp-rta-lbl";
      lbl.textContent = m.short;

      col.append(track, lbl);
      this.inspMiniRta.appendChild(col);
    }
    this.inspMiniRta.classList.remove("hidden");
  }

  _renderInspectorTrackAlerts(item) {
    if (!this.inspTrackAlerts) return;
    if (!item) {
      this.inspTrackAlerts.classList.add("hidden");
      this.inspTrackAlerts.innerHTML = "";
      return;
    }

    const ma = store.mixAnalysis || {};
    const phaseHit = (ma.phaseWarnings || []).find((w) => w.id === item.id);
    const subHit = (ma.unexpectedSubWarnings || []).find((w) => w.id === item.id);
    const clipHit = (ma.clippingWarnings || []).find((w) => w.id === item.id);

    this.inspTrackAlerts.innerHTML = "";
    if (!phaseHit && !subHit && !clipHit) {
      this.inspTrackAlerts.classList.add("hidden");
      return;
    }

    const addRow = (text, btnLabel, onClick, isDanger = false) => {
      const row = document.createElement("div");
      row.className = "insp-alert-row" + (isDanger ? " is-danger" : "");
      const span = document.createElement("span");
      span.textContent = text;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mini-btn";
      btn.textContent = btnLabel;
      btn.disabled = Boolean(item.locked);
      btn.addEventListener("click", async () => {
        btn.blur();
        const res = await onClick();
        if (res?.summary) this._showInspScanFeedback(res.summary, !res.ok);
      });
      row.append(span, btn);
      this.inspTrackAlerts.appendChild(row);
    };

    if (clipHit) {
      addRow(
        `🔴 Clip (${clipHit.peakDb} dBFS)`,
        "⬇ −2 dB",
        () => abletonService.trimTrackClipGain(item, -2.0),
        true
      );
    }
    if (phaseHit) {
      addRow(
        `⚠ Fase mono (corr ${phaseHit.correlation})`,
        phaseHit.hasUtility ? "↔ Width −25%" : "Requiere Utility",
        () => abletonService.narrowTrackUtilityWidth(item, 0.25),
        true
      );
    }
    if (subHit) {
      addRow(
        `⚠ Sub inesperado (~${formatFreq(subHit.peakHz)})`,
        `✂ HPF ${subHit.suggestedHpfHz} Hz`,
        () => abletonService.applyCleanHpf(item, subHit.suggestedHpfHz),
        false
      );
    }

    this.inspTrackAlerts.classList.remove("hidden");
  } 

  _initInspectorDynamicsUI() {
    if (!this.inspSingle || document.getElementById("insp-dynamics-box")) return;
    const box = document.createElement("div");
    box.id = "insp-dynamics-box";
    box.className = "insp-dynamics-box hidden";
    box.innerHTML = `
      <div class="insp-dyn-header">
        <span id="insp-dyn-title" class="insp-dyn-title">Dinámica · Plano Z</span>
        <span id="insp-crest-pill" class="crest-pill">--</span>
      </div>
      <div id="insp-dyn-comp-wrap" class="slider-group" style="margin-top:5px;">
        <div class="slider-label">
          <span>Fijar plano Z (Compresión)</span>
          <span id="val-dyn-comp">--</span>
        </div>
        <input type="range" id="sl-dyn-comp" min="0" max="1" step="0.01" value="0" />
      </div>
      <div id="insp-dyn-sc-wrap" class="slider-group hidden" style="margin-top:5px;">
        <div class="slider-label">
          <span>Sidechain activo en Live</span>
          <span id="val-dyn-sc">--</span>
        </div>
        <input type="range" id="sl-dyn-sc" min="0" max="1" step="0.01" value="0.5" />
      </div>
      <div id="insp-dyn-note" class="insp-dyn-note"></div>
    `;

    if (this.eqTipBox && this.eqTipBox.parentElement === this.inspSingle) {
      this.inspSingle.insertBefore(box, this.eqTipBox);
    } else {
      this.inspSingle.appendChild(box);
    }

    this.inspDynBox = box;
    this.inspDynTitle = box.querySelector("#insp-dyn-title");
    this.inspCrestPill = box.querySelector("#insp-crest-pill");
    this.inspDynCompWrap = box.querySelector("#insp-dyn-comp-wrap");
    this.slDynComp = box.querySelector("#sl-dyn-comp");
    this.valDynComp = box.querySelector("#val-dyn-comp");
    this.inspDynScWrap = box.querySelector("#insp-dyn-sc-wrap");
    this.slDynSc = box.querySelector("#sl-dyn-sc");
    this.valDynSc = box.querySelector("#val-dyn-sc");
    this.inspDynNote = box.querySelector("#insp-dyn-note");

    this.slDynComp.addEventListener("input", () => {
      const cur = store.getSelectedTracks()[0];
      if (!cur || cur.locked) return;
      const v = parseFloat(this.slDynComp.value);
      abletonService.setTrackCompression01(cur, v, { immediate: false });
      this.valDynComp.textContent = cur.dynamics?.thresholdLabel || `${Math.round(v * 100)}%`;
    });
    this.slDynComp.addEventListener("change", () => {
      const cur = store.getSelectedTracks()[0];
      if (!cur || cur.locked) return;
      abletonService.setTrackCompression01(cur, parseFloat(this.slDynComp.value), { immediate: true });
    });

    this.slDynSc.addEventListener("input", () => {
      const cur = store.getSelectedTracks()[0];
      if (!cur || cur.locked || !cur.dynamics?.hasSidechain) return;
      const v = parseFloat(this.slDynSc.value);
      abletonService.setTrackSidechainAmount(cur, v, { immediate: false });
      this.valDynSc.textContent = `${Math.round(v * 100)}%`;
    });
    this.slDynSc.addEventListener("change", () => {
      const cur = store.getSelectedTracks()[0];
      if (!cur || cur.locked || !cur.dynamics?.hasSidechain) return;
      abletonService.setTrackSidechainAmount(cur, parseFloat(this.slDynSc.value), { immediate: true });
    });
  }

  _updateInspectorDynamicsUI(item) {
    if (!this.inspDynBox) return;
    if (!item || item.isReference) {
      this.inspDynBox.classList.add("hidden");
      return;
    }

    const dyn = item.dynamics || {};
    const mp = item.measuredProfile;
    const hasCrest = Boolean(mp && Number.isFinite(mp.crestDb) && mp.crestDb > 0.1);
    const hasDevice = Boolean(dyn.hasDevice);

    if (!hasDevice && !hasCrest) {
      this.inspDynBox.classList.add("hidden");
      return;
    }

    this.inspDynBox.classList.remove("hidden");

    // 1. Indicador de estabilidad dinámica en Z por Crest Factor
    if (hasCrest) {
      const cr = mp.crestDb;
      if (cr <= 7.5) {
        this.inspCrestPill.textContent = `Z Fijo · Crest ${cr.toFixed(1)} dB`;
        this.inspCrestPill.className = "crest-pill is-tight";
      } else if (cr <= 13.5) {
        this.inspCrestPill.textContent = `Z Natural · Crest ${cr.toFixed(1)} dB`;
        this.inspCrestPill.className = "crest-pill is-balanced";
      } else {
        this.inspCrestPill.textContent = `Z Móvil · Crest ${cr.toFixed(1)} dB`;
        this.inspCrestPill.className = "crest-pill is-dynamic";
      }
      this.inspCrestPill.title =
        "Crest Factor medido (Peak − RMS): valores altos (>13 dB) saltan adelante/atrás en el plano Z; comprimir estabiliza su profundidad.";
    } else {
      this.inspCrestPill.textContent = "Sin Crest medido";
      this.inspCrestPill.className = "crest-pill";
      this.inspCrestPill.title = "Escaneá esta pista para medir su estabilidad dinámica (Crest Factor).";
    }

    const isControllable = Boolean(dyn.controllable || (abletonService.isDemoMode() && dyn.canDuck));
    this.inspDynTitle.textContent = hasDevice
      ? `Dinámica · ${dyn.adapterName || dyn.deviceName}`
      : "Dinámica · Sin Compressor";

    // 2. Slider de Threshold / Compresión (solo Compressor / Glue Compressor nativo)
    this.inspDynCompWrap.classList.toggle("hidden", !isControllable);
    if (isControllable) {
      const compVal = Number.isFinite(dyn.comp01) ? clamp(dyn.comp01, 0, 1) : 0;
      this.slDynComp.disabled = Boolean(item.locked || !dyn.bound);
      this.slDynComp.value = compVal;
      this.valDynComp.textContent = dyn.bound
        ? (dyn.thresholdLabel || `${Math.round(compVal * 100)}%`)
        : "Leyendo...";
    }

    // 3. Cantidad Sidechain (solo si S/C On ya está activo en Live)
    const showScSlider = Boolean(isControllable && dyn.hasSidechain && dyn.canAdjustSc);
    this.inspDynScWrap.classList.toggle("hidden", !showScSlider);
    if (showScSlider) {
      const scVal = Number.isFinite(dyn.scAmount) ? clamp(dyn.scAmount, 0, 1) : 0.5;
      this.slDynSc.disabled = Boolean(item.locked);
      this.slDynSc.value = scVal;
      this.valDynSc.textContent = `${Math.round(scVal * 100)}%`;
    }

    // 4. Nota clara y honesta (sin prometer ruteo Audio From automático)
    if (!hasDevice) {
      this.inspDynNote.textContent =
        "Agregá Compressor o Glue Compressor nativo en Live (y tocá ↻) para fijar el plano Z desde Owls.";
    } else if (!isControllable) {
      this.inspDynNote.textContent =
        "Dispositivo solo lectura/manual. Para control directo usá Compressor o Glue Compressor nativo de Live.";
    } else if (dyn.hasSidechain) {
      this.inspDynNote.textContent =
        "SC detectado en Live · El origen (Audio From) se configura en Ableton.";
    } else {
      this.inspDynNote.textContent =
        "Sidechain OFF · Si querés ducking, activá Sidechain y elegí Audio From en Live.";
    }
  }
  syncAutoScanInspectorUI() {
    const st = store.autoScanState || {};
    const sel = store.getSelectedTracks();

    if (this.btnScanTrack) {
      if (st.active) {
        const isThis = sel.length === 1 && st.currentTrackId === sel[0].id;
        this.btnScanTrack.disabled = false;
        this.btnScanTrack.textContent = isThis
          ? `⏹ Escaneando ${Math.round((st.trackProgress || 0) * 100)}%`
          : `⏹ Cancelar Scan (${(st.index || 0) + 1}/${st.total || 1})`;
        this.btnScanTrack.classList.add("is-scanning");
      } else {
        const item = sel.length === 1 ? sel[0] : null;
        this.btnScanTrack.classList.remove("is-scanning");
        this.btnScanTrack.disabled = !item || Boolean(item.isReference) || Boolean(item.mute);
        this.btnScanTrack.textContent = item?.measuredProfile ? "🎙 Re-escanear Pista" : "🎙 Escanear Pista";
      }
    }

    if (this.btnScanSelectedTracks) {
      if (st.active) {
        this.btnScanSelectedTracks.textContent = `⏹ Cancelar Scan (${(st.index || 0) + 1}/${st.total || 1})`;
      } else {
        const eligible = sel.filter((t) => !t.isReference && !t.mute).length;
        this.btnScanSelectedTracks.disabled = eligible === 0;
        this.btnScanSelectedTracks.textContent = `🎙 Escanear Selección (${eligible})`;
      }
    }
  }

  updateInspector() {
    const sel = store.getSelectedTracks();
    const unit = store.settings.volUnit;
    this._ensureBatchSelectionBar();
    if (sel.length === 0) {
      this.btnQuickEq.textContent = "⚡ Quick EQ Gibson";
      this.btnQuickEq.classList.remove("applied-flash");
      if (this.btnToggleRef) {
        this.btnToggleRef.disabled = true;
        this.btnToggleRef.classList.remove("active-toggle");
        this.btnToggleRef.textContent = "🎯 Ref";
      }
      this.quickEqFeedback?.classList.add("hidden");
      this.inspSingle.classList.remove("hidden");
      this.inspMulti.classList.add("hidden");
      [
        this.slPan, this.slVol, this.slSend, this.slY, this.slSize,
        this.btnToggleShape, this.btnQuickEq,
      ].forEach((c) => (c.disabled = true));
      this.inspName.textContent = "Seleccioná una esfera";
      this.inspRoleBadge.textContent = "";
      this.valPan.textContent = "C";
      this.valVol.textContent = "--";
      this.valSend.textContent = "0%";
      this.valY.textContent = "--";
      this.valSize.textContent = "1.00x";
      this.yReadonlyHint?.classList.add("hidden");
      this.eqTipBox.classList.add("hidden");
      if (this.inspMeasuredBadge) {
        this.inspMeasuredBadge.textContent = "~ Estimado";
        this.inspMeasuredBadge.className = "measured-badge is-est";
        this.inspMeasuredBadge.style.color = "";
      }
      if (this.inspMeasuredMeta) {
        this.inspMeasuredMeta.textContent = "";
        this.inspMeasuredMeta.title = "";
      }
      
      this.btnClearMeasured?.classList.add("hidden");
      this.inspScanFeedback?.classList.add("hidden");

      this.inspAutoBanner?.classList.add("hidden");
      this.btnSingleMuteOthers?.classList.add("hidden");
      this.syncAutoScanInspectorUI();
      this._syncMacroExpandButton();
      this._updateInspectorDynamicsUI(null);
      this._renderInspectorMiniRta(null);
      this._renderInspectorTrackAlerts(null);
      return;
    }

    if (sel.length === 1) {
      const item = sel[0];
      const roleCfg = ROLES[item.role] || ROLES.other;
      const hasEq = Boolean(item.eq?.hasDevice);

      this.inspSingle.classList.remove("hidden");
      this.inspMulti.classList.add("hidden");
      const autoOn = store.settings.autoSize;
      [this.slPan, this.slVol].forEach((c) => (c.disabled = item.locked));
      this.slY.disabled = item.locked || !hasEq;
      this.slY.title = hasEq
        ? "Tilt EQ real en Ableton (Banda 6 Low-Shelf + Banda 7 High-Shelf)"
        : "Solo lectura: agregá un EQ Eight en esta pista en Ableton para mover el Eje Y";
      this.yReadonlyHint?.classList.toggle("hidden", hasEq);

      this.slSize.disabled = item.locked || autoOn;
      this.slSize.title = autoOn ? "Controlado por Auto-Size (desactivalo en Opciones para ajustar manual)" : "";
      this.slSend.disabled = item.locked || !item._ableton.sendAParam;
      this.btnToggleShape.disabled = false;
      this.btnQuickEq.disabled = item.locked || !hasEq;
      if (!this.btnQuickEq.classList.contains("applied-flash")) {
        this.btnQuickEq.textContent = item.eq?.needsConfigure
          ? "⚠ Configurar VST en Live"
          : hasEq ? "⚡ Quick EQ Gibson" : "⚡ Sin EQ Eight";
      }

      this.inspName.textContent = (item.locked ? "🔒 " : "") + (item.isGroup ? `📁 ${item.name}` : item.name);
      this.inspRoleBadge.textContent = item.isReference ? `${roleCfg.label} · REF` : roleCfg.label;

      const volLvl = getApparentVolumeLevel(abletonVolToDb(item.vol));
      this.slPan.value = item.pan;
      this.valPan.textContent = formatPan(item.pan);
      this.slVol.value = item.vol;
      this.valVol.textContent = `${formatVolume(item.vol, unit)} · L${volLvl.lvl}`;
      this.slSend.value = item.sendA;
      this.valSend.textContent = item._ableton.sendAParam ? `${Math.round(item.sendA * 100)}%` : "Sin Return A";
      this.slY.value = item.y;
      const bandLabel = hasEq ? "Tilt EQ" : "Solo visual";
      this.valY.textContent = `${formatFreq(yToFreq(item.y))} · ${bandLabel}`;

      const sc = item.sizeScale ?? 1.0;
      const mp = item.measuredProfile;
      const crestScale = mp && Number.isFinite(mp.crestDb)
        ? clamp(1.0 + (11.0 - mp.crestDb) * 0.032, 0.72, 1.28)
        : (item.crestScale ?? 1.0);
      const autoMult = autoOn ? crestScale * (item._eqLowCutScale ?? 1.0) : 1.0;
      const shownScale = clamp(sc * autoMult, 0.4, 2.4);
      this.slSize.value = autoOn ? shownScale : sc;
      this.valSize.textContent = autoOn ? `Auto ${shownScale.toFixed(2)}x` : `${sc.toFixed(2)}x`;

      this.btnToggleShape.textContent = item.shape === "oblong" ? "Forma: Elipsoide" : "Forma: Esfera";
      if (!this.btnToggleRef && this.btnQuickEq?.parentNode) {
        const refBtn = document.createElement("button");
        refBtn.type = "button";
        refBtn.id = "btn-toggle-ref";
        refBtn.className = "mini-btn";
        refBtn.title = "Marcar como Pista de Referencia (excluida de colisiones, LUFS y presets)";
        refBtn.addEventListener("click", () => {
          refBtn.blur();
          const cur = store.getSelectedTracks()[0];
          if (!cur || cur.isGroup) return;
          store.setTrackReference(cur.id, !cur.isReference, true);
        });
        this.btnQuickEq.parentNode.appendChild(refBtn);
        this.btnToggleRef = refBtn;
      }
      if (this.btnToggleRef) {
        this.btnToggleRef.disabled = Boolean(item.isGroup);
        this.btnToggleRef.classList.toggle("active-toggle", Boolean(item.isReference));
        this.btnToggleRef.textContent = item.isReference ? "🎯 Ref ON" : "🎯 Ref";
      }

      if (store.settings.showEqTips && roleCfg.eqTip) {
        this.eqTipBox.textContent = "💡 " + roleCfg.eqTip;
        this.eqTipBox.classList.remove("hidden");
      } else {
        this.eqTipBox.classList.add("hidden");
      }

      if (this.inspMeasuredBadge) {
        if (mp && Number.isFinite(mp.centroidHz)) {
          this.inspMeasuredBadge.textContent = item._lastScanStatus === "silent-kept" ? "🎙 Medido (prev)" : "🎙 Medido";
          this.inspMeasuredBadge.className = "measured-badge is-measured";
          this.inspMeasuredBadge.style.color = "";
          const wPct = Math.round((mp.stereoWidth || 0) * 100);
          const cr = Number.isFinite(mp.crestDb) ? `${mp.crestDb.toFixed(1)}dB` : "--";
          const domShort = Array.isArray(mp.dominantBands) && mp.dominantBands.length > 0
            ? ` · ${mp.dominantBands.slice(0, 2).map((d) => d.shortLabel).join("+")}`
            : "";
          this.inspMeasuredMeta.textContent = `${formatFreq(mp.centroidHz)}${domShort} · M/S ${wPct}%`;
          const domDetail = Array.isArray(mp.dominantBands) && mp.dominantBands.length > 0
            ? `\nBandas dominantes: ${mp.dominantBands.map((d) => `${d.label} (~${formatFreq(d.peakHz || 0)})`).join(", ")}`
            : "";
          this.inspMeasuredMeta.title =
            (item._lastScanStatus === "silent-kept"
              ? "Último scan en silencio: se conservó la medición previa válida.\n"
              : "") +
            `Centroide: ${formatFreq(mp.centroidHz)} · Dispersión: ${mp.spreadOctaves ?? "--"} oct · Ancho M/S: ${wPct}% · Crest: ${cr}${domDetail}`;
          this.btnClearMeasured?.classList.remove("hidden");
        } else if (item._lastScanStatus === "silent") {
          this.inspMeasuredBadge.textContent = "⏸ En silencio";
          this.inspMeasuredBadge.className = "measured-badge is-est";
          this.inspMeasuredBadge.style.color = "#fbbf24";
          this.inspMeasuredMeta.textContent = "Sin señal (> -26 dBFS) en último scan";
          this.inspMeasuredMeta.title = "Saltá a una sección donde suene esta pista y usá Re-escanear pendientes.";
          this.btnClearMeasured?.classList.add("hidden");
        } else {
          this.inspMeasuredBadge.textContent = "~ Estimado";
          this.inspMeasuredBadge.className = "measured-badge is-est";
          this.inspMeasuredBadge.style.color = "";
          this.inspMeasuredMeta.textContent = "Por rol / EQ";
          this.inspMeasuredMeta.title = "";
          this.btnClearMeasured?.classList.add("hidden");
        }
      }
      if (this.inspAutoBanner) {
        const autoSummary = this._formatAutomationSummary(item);
        if (autoSummary) {
          this.inspAutoBanner.textContent = `⚡ Automatización activa en Live: ${autoSummary} (protegida en Presets y DRY)`;
          this.inspAutoBanner.classList.remove("hidden");
        } else {
          this.inspAutoBanner.classList.add("hidden");
        }
      }

        if (this.btnSingleMuteOthers) {
          const ctx = this._getGroupSiblingMuteContext(sel);
          if (ctx) {
            const allMuted = ctx.others.every((t) => Boolean(t.mute));
            this.btnSingleMuteOthers.textContent = allMuted
              ? `🔊 Desmutear otras de "${ctx.groupName}" (${ctx.others.length})`
              : `🔇 Mutear otras de "${ctx.groupName}" (${ctx.others.length})`;
            this.btnSingleMuteOthers.classList.remove("hidden");
          } else {
            this.btnSingleMuteOthers.classList.add("hidden");
          }
        }
          this._renderInspectorMiniRta(item);
          this._renderInspectorTrackAlerts(item);
          this._updateInspectorDynamicsUI(item);
          this.syncAutoScanInspectorUI();
          this._syncMacroExpandButton();
          return;
        }

        this.quickEqFeedback?.classList.add("hidden");
        this.inspSingle.classList.add("hidden");
        this.inspMulti.classList.remove("hidden");
        this.inspName.textContent = "Conjunto activo";
        this.inspRoleBadge.textContent = `${sel.length} pistas`;

        if (!this.multiSliderActive) {
          const avgPan = sel.reduce((a, b) => a + b.pan, 0) / sel.length;
          const avgVol = sel.reduce((a, b) => a + b.vol, 0) / sel.length;
          const avgSend = sel.reduce((a, b) => a + b.sendA, 0) / sel.length;

          this.slGrpPan.value = avgPan;
          this.valGrpPan.textContent = formatPan(avgPan);
          this.slGrpVol.value = avgVol;
          this.valGrpVol.textContent = formatVolume(avgVol, unit);
          this.slGrpSend.value = avgSend;
          this.valGrpSend.textContent = `${Math.round(avgSend * 100)}%`;
          this.slGrpSpread.value = 1;
          this.valGrpSpread.textContent = "100%";
        }
        if (this.btnBatchMute) {
      const allMuted = sel.every((t) => Boolean(t.mute));
      this.btnBatchMute.textContent = allMuted ? "🔊 Desmutear sel." : "🔇 Mute sel.";
      this.btnBatchMute.classList.toggle("active-toggle", allMuted);
    }
    if (this.btnBatchSolo) {
      const allSoloed = sel.every((t) => Boolean(t.solo));
      this.btnBatchSolo.textContent = allSoloed ? "🎧 Quitar Solo" : "🎧 Solo sel.";
      this.btnBatchSolo.classList.toggle("active-toggle", allSoloed);
    }
    if (this.btnBatchMuteOthers) {
      const ctx = this._getGroupSiblingMuteContext(sel);
      if (ctx) {
        const allOthersMuted = ctx.others.every((t) => Boolean(t.mute));
        this.btnBatchMuteOthers.textContent = allOthersMuted
          ? `🔊 Desmutear otras (${ctx.others.length})`
          : `🔇 Mutear otras (${ctx.others.length})`;
        this.btnBatchMuteOthers.title = `Grupo "${ctx.groupName}"`;
        this.btnBatchMuteOthers.classList.remove("hidden");
      } else {
        this.btnBatchMuteOthers.classList.add("hidden");
      }
    }
  }

  toggleHide(item) {
    store.pushHistory(store.captureSnapshot());
    item.hidden = !item.hidden;
    if (item.hidden && store.selectedIds.has(item.id)) {
      store.selectedIds.delete(item.id);
      store.emit("selection");
    }
    this.onTrackVisualChanged(item);
    this.renderTrackList();
  }

  toggleLock(item) {
    store.pushHistory(store.captureSnapshot());
    item.locked = !item.locked;
    this.onOrbLabelChanged(item);
    this.onTrackVisualChanged(item);
    this.renderTrackList();
    this.updateInspector();
  }

  startInlineRename(item, nameEl) {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "rename-input";
    input.value = item.name;
    nameEl.replaceWith(input);
    input.focus();
    input.select();

    let done = false;
    const commit = async () => {
      if (done) return;
      done = true;
      const next = input.value.trim();
      if (next && next !== item.name) await abletonService.renameTrack(item, next);
      else this.renderTrackList();
    };
    const cancel = () => {
      if (done) return;
      done = true;
      this.renderTrackList();
    };

    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") commit();
      if (e.key === "Escape") cancel();
    });
    input.addEventListener("blur", commit);
    input.addEventListener("click", (e) => e.stopPropagation());
  }
  startInlineRenameVirtualGroup(vg, titleEl) {
    if (!vg || !titleEl) return;
    const input = document.createElement("input");
    input.type = "text";
    input.className = "rename-input";
    input.value = vg.name;
    titleEl.replaceWith(input);
    input.focus();
    input.select();

    let done = false;
    const commit = () => {
      if (done) return;
      done = true;
      const next = input.value.trim();
      if (next && next !== vg.name) store.renameVirtualGroup(vg.id, next);
      else this.renderTrackList();
    };
    const cancel = () => {
      if (done) return;
      done = true;
      this.renderTrackList();
    };

    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") commit();
      if (e.key === "Escape") cancel();
    });
    input.addEventListener("blur", commit);
    input.addEventListener("click", (e) => e.stopPropagation());
    input.addEventListener("dblclick", (e) => e.stopPropagation());
  }
  _makeClickableSwatch(item) {
    const sw = document.createElement("span");
    sw.setAttribute("role", "button");
    sw.tabIndex = 0;
    sw.draggable = false;
    sw.className = "track-swatch track-swatch-btn";
    sw.style.background = item.colorHex;
    sw.title = "Clic para cambiar color (Ableton Live + 3D)";
    sw.addEventListener("pointerdown", (e) => e.stopPropagation());
    const openPicker = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const r = sw.getBoundingClientRect();
      this.openColorPopover(item, r.left + r.width / 2, r.bottom);
    };
    sw.addEventListener("click", openPicker);
    sw.addEventListener("contextmenu", openPicker);
    return sw;
  }

  buildBusHeaderRow(bus, visibleCount, isCollapsed, childTracks = []) {
    const header = document.createElement("div");
    header.className =
      "group-header group-bus-header" +
      (store.selectedIds.has(bus.id) ? " selected" : "") +
      (bus.locked ? " is-locked" : "");
    header.dataset.id = bus.id;
    header.title = "Clic: plegar/desplegar · Doble clic: seleccionar todas las pistas hijas";

    const stopBoth = (el) => {
      el.addEventListener("dblclick", (e) => e.stopPropagation());
    };

    const arrow = document.createElement("span");
    arrow.className = "collapse-arrow";
    arrow.textContent = isCollapsed ? "▶" : "▼";

    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.className = "track-chk";
    chk.checked = store.selectedIds.has(bus.id);
    chk.title = "Seleccionar únicamente el Grupo/Bus (sin mezclar pistas hijas)";
    stopBoth(chk);
    chk.addEventListener("click", (e) => {
      e.stopPropagation();
      this._suppressNextScrollFocus = true;
      const wasSelected = store.selectedIds.has(bus.id);
      if (wasSelected) {
        store.toggleInSelection(bus.id);
        return;
      }
      // Seleccionar únicamente el Bus (o sumar a otros Buses ya seleccionados, nunca mezclando pistas hijas)
      const nextIds = Array.from(store.selectedIds).filter((id) => {
        const t = store.getTrackById(id);
        return Boolean(t && t.isGroup);
      });
      nextIds.push(bus.id);
      store.setSelection(nextIds);
    });

    const sw = this._makeClickableSwatch(bus);
    stopBoth(sw);

    const title = document.createElement("span");
    title.className = "track-name";
    title.textContent = `📁 ${bus.name} (${visibleCount})`;

    const autoBadge = document.createElement("span");
    autoBadge.className = "auto-badge" + (bus.automation?.anyActive ? "" : " hidden");
    autoBadge.textContent = "⚡Auto";
    autoBadge.title = bus.automation?.anyActive
      ? `Automatización activa en Live: ${this._formatAutomationSummary(bus)}`
      : "";

    const dynBadge = document.createElement("span");
    dynBadge.className = "dyn-badge" + (bus.dynamics?.hasDevice ? "" : " hidden");
    dynBadge.textContent = "CMP";
    dynBadge.title = bus.dynamics?.deviceName || "";

    const eqBadge = document.createElement("span");
    eqBadge.className = "eq-badge" + (bus.eq?.hasDevice ? "" : " hidden");
    eqBadge.textContent = bus.eq?.adapterName === "EQ Three" ? "EQ3" : "EQ";

    const btnRename = document.createElement("button");
    btnRename.className = "icon-btn";
    btnRename.textContent = "✎";
    btnRename.title = "Renombrar Grupo/Bus en Ableton";
    stopBoth(btnRename);
    btnRename.addEventListener("click", (e) => {
      e.stopPropagation();
      this.startInlineRename(bus, title);
    });

    const btnLock = document.createElement("button");
    btnLock.className = "icon-btn" + (bus.locked ? " locked" : "");
    btnLock.textContent = bus.locked ? "🔒" : "🔓";
    btnLock.title = bus.locked ? "Desbloquear Bus" : "Bloquear Bus";
    stopBoth(btnLock);
    btnLock.addEventListener("click", (e) => { e.stopPropagation(); this.toggleLock(bus); });

   const btnM = document.createElement("button");
    btnM.className = "icon-btn btn-mute" + (bus.mute ? " muted" : "");
    btnM.textContent = "M";
    stopBoth(btnM);
    btnM.addEventListener("click", async (e) => {
      e.stopPropagation();
      const nextMute = !bus.mute;
      if (store.selectedIds.size > 1 && store.selectedIds.has(bus.id)) {
        await abletonService.setBatchMute(store.getSelectedTracks(), nextMute, true);
      } else {
        await abletonService.setMute(bus, nextMute, true);
      }
      this.updateInspector();
    });

    const btnS = document.createElement("button");
    btnS.className = "icon-btn btn-solo" + (bus.solo ? " soloed" : "");
    btnS.textContent = "S";
    stopBoth(btnS);
    btnS.addEventListener("click", async (e) => {
      e.stopPropagation();
      const nextSolo = !bus.solo;
      if (store.selectedIds.size > 1 && store.selectedIds.has(bus.id)) {
        await abletonService.setBatchSolo(store.getSelectedTracks(), nextSolo, true);
      } else {
        await abletonService.setSolo(bus, nextSolo, true);
      }
      this.updateInspector();
    });

    const busMacroId = `bus:${bus.id}`;
    const isExpandedBus = store.viewMode === "macro" && store.expandedMacroId === busMacroId;
    const btnExpand = document.createElement("button");
    btnExpand.className = "icon-btn" + (isExpandedBus ? " active-toggle" : "");
    btnExpand.textContent = isExpandedBus ? "⤡" : "⤢";
    btnExpand.title = isExpandedBus
      ? "Salir del Drill-Down (volver a vista Macro)"
      : "Expandir Stem en Modo Macro (Drill-Down)";
    stopBoth(btnExpand);
    btnExpand.addEventListener("click", (e) => {
      e.stopPropagation();
      if (isExpandedBus) store.exitMacroDrillDown();
      else store.enterMacroBus(busMacroId);
    });

    header.append(arrow, chk, sw, title, autoBadge, eqBadge, dynBadge, btnRename, btnExpand, btnLock, btnM, btnS);

    if (store.showBuses) {
      const btnEye = document.createElement("button");
      btnEye.className = "icon-btn" + (bus.hidden ? " hidden-on" : "");
      btnEye.textContent = bus.hidden ? "⊘" : "👁";
      btnEye.title = bus.hidden ? "Mostrar esfera del Bus en 3D" : "Ocultar esfera del Bus en 3D";
      stopBoth(btnEye);
      btnEye.addEventListener("click", (e) => { e.stopPropagation(); this.toggleHide(bus); });
      header.insertBefore(btnEye, btnLock);
    }

    // Clic simple: plegar/desplegar (con breve debounce para que doble clic no haga toggle)
    let clickTimer = null;
    header.addEventListener("click", () => {
      if (header.querySelector(".rename-input")) return;
      clearTimeout(clickTimer);
      clickTimer = setTimeout(() => {
        clickTimer = null;
        store.toggleCollapseGroup(bus.id);
      }, 210);
    });

    // Doble clic en el div del Grupo: seleccionar todas las pistas hijas
    header.addEventListener("dblclick", (e) => {
      if (e.target?.closest?.(".rename-input")) return;
      clearTimeout(clickTimer);
      clickTimer = null;
      e.stopPropagation();
      const ids = (childTracks || []).map((c) => c.id);
      if (ids.length === 0) return;
      if (store.collapsedGroups.has(String(bus.id))) {
        store.collapsedGroups.delete(String(bus.id));
        this.renderTrackList();
      }
      this._suppressNextScrollFocus = true;
      store.setSelection(ids);
    });

    return header;
  }

  buildTrackRow(item, isChild = false, { inVirtualGroupId = null } = {}) {
    const div = document.createElement("div");
    div.className =
      "track-item" +
      (isChild ? " is-child" : "") +
      (item.hidden ? " is-hidden" : "") +
      (item.locked ? " is-locked" : "") +
      (item.isReference ? " is-reference" : "");
    div.dataset.id = item.id;

    if (!item.isGroup) {
      div.draggable = true;
      div.addEventListener("dragstart", (e) => {
        if (e.target?.closest?.(".track-swatch-btn")) {
          e.preventDefault();
          return;
        }
        this.draggedBlockId = null;
        this.draggedTrackId = item.id;
        div.classList.add("dragging");
        e.dataTransfer.effectAllowed = "move";
      });
      div.addEventListener("dragend", () => {
        this.draggedTrackId = null;
        div.classList.remove("dragging");
      });
    }

    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.className = "track-chk";
    chk.checked = store.selectedIds.has(item.id);
    chk.addEventListener("click", (e) => {
      e.stopPropagation();
      this._suppressNextScrollFocus = true;
      // Si se agrega una pista hija, sacar su Bus padre (o Buses) de la multi-selección para evitar doble ganancia
      if (!store.selectedIds.has(item.id) && !item.isGroup) {
        const cleaned = Array.from(store.selectedIds).filter((id) => {
          const t = store.getTrackById(id);
          return Boolean(t && !t.isGroup);
        });
        cleaned.push(item.id);
        store.setSelection(cleaned);
        return;
      }
      store.toggleInSelection(item.id);
    });

    const sw = this._makeClickableSwatch(item);

    const nm = document.createElement("span");
    nm.className = "track-name";
    nm.textContent = item.isGroup ? `📁 ${item.name} (Bus)` : item.name;
    nm.title = "Doble clic para renombrar en Ableton";
    nm.addEventListener("dblclick", (e) => { e.stopPropagation(); this.startInlineRename(item, nm); });

    const eqBadge = document.createElement("span");
    eqBadge.className = "eq-badge" + (item.eq?.hasDevice ? "" : " hidden");
    eqBadge.textContent = item.eq?.adapterName === "EQ Three" ? "EQ3" : "EQ";
    eqBadge.title = item.eq?.hasDevice
      ? `${item.eq.deviceName || "EQ"} (${item.eq.adapterName || "Adapter"}) — Eje Y Tilt EQ activo`
      : "";

    const dynBadge = document.createElement("span");
    dynBadge.className =
      "dyn-badge" +
      (item.dynamics?.hasDevice ? "" : " hidden") +
      (item.dynamics?.hasSidechain ? " is-sc" : "");
    dynBadge.textContent = item.dynamics?.hasSidechain ? "SC" : "CMP";
    dynBadge.title = item.dynamics?.hasDevice
      ? `${item.dynamics.deviceName || item.dynamics.adapterName}${item.dynamics.hasSidechain ? " · Sidechain activo" : ""}`
      : "";


    const refBadge = document.createElement("span");
    const measuredDot = document.createElement("span");
    const isSilentPending = !item.measuredProfile && item._lastScanStatus === "silent";
    measuredDot.className = "measured-dot" + (item.measuredProfile || isSilentPending ? "" : " hidden");
    if (item.measuredProfile) {
      const mp = item.measuredProfile;
      const domTxt = Array.isArray(mp.dominantBands) && mp.dominantBands.length > 0
        ? ` · ${mp.dominantBands.slice(0, 2).map((d) => `${d.shortLabel}(~${formatFreq(d.peakHz || 0)})`).join(" + ")}`
        : "";
      measuredDot.title = `🎙 Medido: ${formatFreq(mp.centroidHz)}${domTxt} · M/S ${Math.round((mp.stereoWidth || 0) * 100)}% · Crest ${mp.crestDb ?? "--"} dB`;
    } else if (isSilentPending) {
      measuredDot.textContent = "⏸";
      measuredDot.style.cssText = "width:auto;height:auto;background:transparent;box-shadow:none;color:#fbbf24;font-size:10px;line-height:1;";
      measuredDot.title = "⏸ En silencio en el último Auto-Scan (pendiente de re-escaneo)";
    }
    refBadge.className = "ref-badge" + (item.isReference ? "" : " hidden");
    refBadge.textContent = "REF";
    refBadge.title = "Pista de Referencia: excluida de colisiones, ocupación 3D y presets";

    const btnEye = document.createElement("button");
    btnEye.className = "icon-btn" + (item.hidden ? " hidden-on" : "");
    btnEye.textContent = item.hidden ? "⊘" : "👁";
    btnEye.title = item.hidden ? "Mostrar en mapa 3D" : "Ocultar del mapa 3D";
    btnEye.addEventListener("click", (e) => { e.stopPropagation(); this.toggleHide(item); });

    const btnLock = document.createElement("button");
    btnLock.className = "icon-btn" + (item.locked ? " locked" : "");
    btnLock.textContent = item.locked ? "🔒" : "🔓";
    btnLock.title = item.locked ? "Desbloquear" : "Bloquear contra misclicks y presets";
    btnLock.addEventListener("click", (e) => { e.stopPropagation(); this.toggleLock(item); });

    const btnM = document.createElement("button");
    btnM.className = "icon-btn btn-mute" + (item.mute ? " muted" : "");
    btnM.textContent = "M";
    btnM.addEventListener("click", async (e) => {
      e.stopPropagation();
      const nextMute = !item.mute;
      if (store.selectedIds.size > 1 && store.selectedIds.has(item.id)) {
        await abletonService.setBatchMute(store.getSelectedTracks(), nextMute, true);
      } else {
        await abletonService.setMute(item, nextMute, true);
      }
      this.updateInspector();
    });

    const btnS = document.createElement("button");
    btnS.className = "icon-btn btn-solo" + (item.solo ? " soloed" : "");
    btnS.textContent = "S";
    btnS.addEventListener("click", async (e) => {
      e.stopPropagation();
      const nextSolo = !item.solo;
      if (store.selectedIds.size > 1 && store.selectedIds.has(item.id)) {
        await abletonService.setBatchSolo(store.getSelectedTracks(), nextSolo, true);
      } else {
        await abletonService.setSolo(item, nextSolo, true);
      }
      this.updateInspector();
    });

    const sel = document.createElement("select");
    sel.className = "role-select";
    Object.entries(ROLES).forEach(([k, cfg]) => {
      const opt = document.createElement("option");
      opt.value = k;
      opt.textContent = cfg.label;
      if (k === item.role) opt.selected = true;
      sel.appendChild(opt);
    });
    sel.addEventListener("click", (e) => e.stopPropagation());
   sel.addEventListener("change", () => {
      store.pushHistory(store.captureSnapshot());
      item.role = sel.value;
      const cfg = ROLES[item.role] || ROLES.other;
      item.y = clamp(getTrackBaseY(item) + (item._lastEqYShift || 0), -3 + 0.3, 3 - 0.3);
      item.shape = cfg.shape || "sphere";
      this.onTrackVisualChanged(item);
      if (store.selectedIds.has(item.id)) this.updateInspector();
    });

    div.addEventListener("click", (e) => {
      this._suppressNextScrollFocus = true;
      if (e.shiftKey || e.ctrlKey) store.toggleInSelection(item.id);
      else store.setSelection([item.id]);
    });
    const autoBadge = document.createElement("span");
    autoBadge.className = "auto-badge" + (item.automation?.anyActive ? "" : " hidden");
    autoBadge.textContent = "⚡Auto";
    autoBadge.title = item.automation?.anyActive
      ? `Automatización activa en Live: ${this._formatAutomationSummary(item)} — Protegida en Presets y DRY`
      : "";

    div.append(chk, sw, nm, measuredDot, refBadge, eqBadge, dynBadge, btnEye, btnLock, btnM, btnS, sel, autoBadge);

    // Si está dentro de un grupo virtual del front, permite quitarlo del grupo virtual sin tocar Ableton
    if (inVirtualGroupId) {
      const btnUnassign = document.createElement("button");
      btnUnassign.className = "icon-btn";
      btnUnassign.textContent = "−";
      btnUnassign.title = "Quitar de este grupo virtual (sigue en su Bus de Ableton)";
      btnUnassign.addEventListener("click", (e) => {
        e.stopPropagation();
        store.assignTrackToVirtualGroup(item.id, null);
      });
      div.appendChild(btnUnassign);
    }

    return div;
  }

  renderTrackList() {
    this.trackListEl.innerHTML = "";
    const isFiltering = Boolean(this.trackSearchQuery || this.trackFilterMode !== "all");
    const renderedInMainTree = new Set();
    let hiddenEmptyCount = 0;
    let totalVisiblePool = 0;

    for (const t of store.tracks) {
      if (this._isTrackHiddenAsEmpty(t)) hiddenEmptyCount++;
      else totalVisiblePool++;
    }

    let matchedCount = 0;

    // 1. Buses reales de Ableton (unificados con su cabecera, manteniendo hijos aunque estén en un grupo virtual)
    const abletonBuses = store.tracks.filter((t) => t.isGroup && !this._isTrackHiddenAsEmpty(t));
    abletonBuses.forEach((bus) => {
      const allBusChildren = store.tracks.filter((t) => t.groupId === bus.id && !this._isTrackHiddenAsEmpty(t));
      const busMatches = this.matchesTrackFilter(bus, bus.name);
      const visibleChildren = isFiltering
        ? allBusChildren.filter((c) => this.matchesTrackFilter(c, bus.name))
        : allBusChildren;

      renderedInMainTree.add(bus.id);
      allBusChildren.forEach((c) => renderedInMainTree.add(c.id));

      if (isFiltering && !busMatches && visibleChildren.length === 0) return;

      const isCollapsed = isFiltering ? false : store.collapsedGroups.has(bus.id);
      const header = this.buildBusHeaderRow(bus, visibleChildren.length, isCollapsed, visibleChildren);
      this.trackListEl.appendChild(header);
      matchedCount++;

      if (!isCollapsed) {
        visibleChildren.forEach((c) => {
          this.trackListEl.appendChild(this.buildTrackRow(c, true));
          matchedCount++;
        });
      }
    });

    // 2. Grupos virtuales del front (NO destructivos: la pista sigue figurando también en su Bus real de Ableton)
    store.virtualGroups.forEach((vg) => {
      const children = store.tracks.filter((t) => t.vGroupId === vg.id && !this._isTrackHiddenAsEmpty(t));
      const visibleChildren = isFiltering
        ? children.filter((c) => this.matchesTrackFilter(c, vg.name))
        : children;

      // Solo marcamos como renderizado en el árbol principal si NO pertenece a un Bus real de Ableton
      children.forEach((c) => {
        if (!c.groupId) renderedInMainTree.add(c.id);
      });

      if (isFiltering && visibleChildren.length === 0) return;

      const isCollapsed = isFiltering ? false : store.collapsedGroups.has(vg.id);

      const header = document.createElement("div");
      header.className = "group-header";
      header.title = "Clic: plegar/desplegar · Doble clic: seleccionar todas las pistas del grupo";

      const arrow = document.createElement("span");
      arrow.className = "collapse-arrow";
      arrow.textContent = isCollapsed ? "▶" : "▼";

      const sw = document.createElement("span");
      sw.className = "track-swatch";
      sw.style.background = vg.color;

      const title = document.createElement("span");
      title.className = "track-name";
      title.textContent = `◈ ${vg.name} (${visibleChildren.length})`;

      const btnRenameVg = document.createElement("button");
      btnRenameVg.className = "icon-btn";
      btnRenameVg.textContent = "✎";
      btnRenameVg.title = "Renombrar grupo virtual";
      btnRenameVg.addEventListener("dblclick", (e) => e.stopPropagation());
      btnRenameVg.addEventListener("click", (e) => {
        e.stopPropagation();
        this.startInlineRenameVirtualGroup(vg, title);
      });

      const btnDel = document.createElement("button");
      btnDel.className = "icon-btn";
      btnDel.textContent = "×";
      btnDel.title = "Disolver grupo virtual (no toca Ableton)";
      btnDel.addEventListener("dblclick", (e) => e.stopPropagation());
      btnDel.addEventListener("click", (e) => {
        e.stopPropagation();
        store.pushHistory(store.captureSnapshot());
        store.tracks.forEach((t) => { if (t.vGroupId === vg.id) t.vGroupId = null; });
        store.virtualGroups = store.virtualGroups.filter((g) => g.id !== vg.id);
        this.renderGroupsBar();
        this.renderTrackList();
      });

      const vgMacroId = `vg:${vg.id}`;
      const isExpandedVg = store.viewMode === "macro" && store.expandedMacroId === vgMacroId;
      const btnExpandVg = document.createElement("button");
      btnExpandVg.className = "icon-btn" + (isExpandedVg ? " active-toggle" : "");
      btnExpandVg.textContent = isExpandedVg ? "⤡" : "⤢";
      btnExpandVg.title = isExpandedVg
        ? "Salir del Drill-Down (volver a vista Macro)"
        : "Expandir Grupo Virtual en Modo Macro (Drill-Down)";
      btnExpandVg.addEventListener("dblclick", (e) => e.stopPropagation());
      btnExpandVg.addEventListener("click", (e) => {
        e.stopPropagation();
        if (isExpandedVg) store.exitMacroDrillDown();
        else store.enterMacroBus(vgMacroId);
      });

      header.append(arrow, sw, title, btnRenameVg, btnExpandVg, btnDel);

      let vgClickTimer = null;
      header.addEventListener("click", () => {
        if (header.querySelector(".rename-input")) return;
        clearTimeout(vgClickTimer);
        vgClickTimer = setTimeout(() => {
          vgClickTimer = null;
          store.toggleCollapseGroup(vg.id);
        }, 210);
      });
      header.addEventListener("dblclick", (e) => {
        if (e.target?.closest?.(".rename-input")) return;
        clearTimeout(vgClickTimer);
        vgClickTimer = null;
        e.stopPropagation();
        const ids = visibleChildren.map((c) => c.id);
        if (ids.length === 0) return;
        if (store.collapsedGroups.has(String(vg.id))) {
          store.collapsedGroups.delete(String(vg.id));
          this.renderTrackList();
        }
        this._suppressNextScrollFocus = true;
        store.setSelection(ids);
      });

      header.addEventListener("dragover", (e) => {
        if (!this.draggedTrackId) return;
        e.preventDefault();
        header.classList.add("drop-over");
      });
      header.addEventListener("dragleave", () => header.classList.remove("drop-over"));
      header.addEventListener("drop", (e) => {
        e.preventDefault();
        header.classList.remove("drop-over");
        if (this.draggedTrackId) store.assignTrackToVirtualGroup(this.draggedTrackId, vg.id);
      });

      this.trackListEl.appendChild(header);

      if (!isCollapsed) {
        visibleChildren.forEach((c) => {
          this.trackListEl.appendChild(this.buildTrackRow(c, true, { inVirtualGroupId: vg.id }));
        });
      }
    });

    // 3. Pistas sueltas (no pertenecen a ningún Bus de Ableton ni a un grupo virtual)
    const standaloneAll = store.tracks.filter(
      (t) => !renderedInMainTree.has(t.id) && !this._isTrackHiddenAsEmpty(t)
    );
    const standalone = isFiltering
      ? standaloneAll.filter((t) => this.matchesTrackFilter(t, ""))
      : standaloneAll;

    if (!isFiltering && (store.virtualGroups.length > 0 || abletonBuses.length > 0)) {
      const ungrpHeader = document.createElement("div");
      ungrpHeader.className = "group-header";
      ungrpHeader.style.opacity = "0.75";
      ungrpHeader.innerHTML = `<span style="flex:1">Sin grupo virtual (${standalone.length}) — soltá acá para quitar del grupo del front</span>`;
      ungrpHeader.addEventListener("dragover", (e) => {
        if (!this.draggedTrackId) return;
        e.preventDefault();
        ungrpHeader.classList.add("drop-over");
      });
      ungrpHeader.addEventListener("dragleave", () => ungrpHeader.classList.remove("drop-over"));
      ungrpHeader.addEventListener("drop", (e) => {
        e.preventDefault();
        ungrpHeader.classList.remove("drop-over");
        if (this.draggedTrackId) store.assignTrackToVirtualGroup(this.draggedTrackId, null);
      });
      this.trackListEl.appendChild(ungrpHeader);
    }

    standalone.forEach((t) => {
      this.trackListEl.appendChild(this.buildTrackRow(t, false));
      matchedCount++;
    });

    if (isFiltering && matchedCount === 0) {
      const empty = document.createElement("div");
      empty.className = "track-search-empty";
      const txt = document.createElement("span");
      txt.textContent = "Sin pistas que coincidan con el filtro.";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mini-btn";
      btn.textContent = "Limpiar filtro";
      btn.addEventListener("click", () => this.clearTrackSearch());
      empty.append(txt, btn);
      this.trackListEl.appendChild(empty);
    }

    if (hiddenEmptyCount > 0) {
      const notice = document.createElement("div");
      notice.className = "empty-tracks-notice";
      notice.innerHTML = `<span>${hiddenEmptyCount} pista(s) vacía(s) oculta(s)</span>`;
      const showBtn = document.createElement("button");
      showBtn.type = "button";
      showBtn.className = "mini-btn";
      showBtn.textContent = "Mostrar";
      showBtn.title = "Mostrar pistas vacías (podés volver a ocultarlas en ⚙ Opciones)";
      showBtn.addEventListener("click", () => {
        store.updateSettings({ hideEmptyTracks: false });
      });
      notice.appendChild(showBtn);
      this.trackListEl.appendChild(notice);
    }

    this.trackCountEl.textContent = isFiltering
      ? `${matchedCount}/${totalVisiblePool} pistas`
      : `${totalVisiblePool} pistas`;
    this.syncSelectionHighlights();
  }

  syncSelectionHighlights() {
    this.btnClearSel.disabled = store.selectedIds.size === 0;
    const fromListClick = Boolean(this._suppressNextScrollFocus);
    this._suppressNextScrollFocus = false;

    if (!fromListClick && store.selectedIds.size === 1) {
      const targetId = Array.from(store.selectedIds)[0];
      const targetTrack = store.getTrackById(targetId);
      if (targetTrack) {
        const parentGroupKey = targetTrack.vGroupId || targetTrack.groupId;
        if (parentGroupKey && store.collapsedGroups.has(String(parentGroupKey))) {
          store.collapsedGroups.delete(String(parentGroupKey));
          this._suppressNextScrollFocus = false;
          this.renderTrackList();
          return;
        }
      }
    }

    let firstSelectedEl = null;
    document.querySelectorAll(".track-item, .group-bus-header").forEach((el) => {
      const isSel = store.selectedIds.has(el.dataset.id);
      el.classList.toggle("selected", isSel);
      if (isSel && !firstSelectedEl) firstSelectedEl = el;
      const chk = el.querySelector(".track-chk");
      if (chk) chk.checked = isSel;
    });

    document.querySelectorAll(".group-chip").forEach((btn) => {
      const ids = (btn.dataset.ids || "").split(",").filter(Boolean);
      const active = ids.length > 0 && ids.length === store.selectedIds.size && ids.every((id) => store.selectedIds.has(id));
      btn.classList.toggle("active", active);
    });

    if (!fromListClick && firstSelectedEl && store.selectedIds.size === 1) {
      firstSelectedEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }

  syncMuteSoloBadges() {
    document.querySelectorAll(".track-item, .group-bus-header").forEach((el) => {
      const item = store.getTrackById(el.dataset.id);
      if (!item) return;
      el.querySelector(".btn-mute")?.classList.toggle("muted", item.mute);
      el.querySelector(".btn-solo")?.classList.toggle("soloed", item.solo);
    });
  }

  initScenesUI() {
    this.valSongBar = document.getElementById("val-song-bar");
    this.btnScenesAuto = document.getElementById("btn-scenes-auto");
    this.btnScenesSync = document.getElementById("btn-scenes-sync");
    this.btnAddScene = document.getElementById("btn-add-scene");
    this.btnImportCues = document.getElementById("btn-import-cues");
    this.miniTimelineEl = document.getElementById("scenes-mini-timeline");
    this.scenesListEl = document.getElementById("scenes-list");
    this._timelineMaxBar = 32;
    this._scenesHintEl = null;
    this._scenesHintTimer = null;

    if (this.scenesListEl?.parentNode && !document.getElementById("scenes-sync-hint")) {
      const hint = document.createElement("div");
      hint.id = "scenes-sync-hint";
      hint.className = "muted-note hidden";
      hint.style.cssText = "margin:4px 0 2px;color:#fbbf24;font-size:11px;";
      this.scenesListEl.parentNode.insertBefore(hint, this.scenesListEl);
      this._scenesHintEl = hint;
    } else {
      this._scenesHintEl = document.getElementById("scenes-sync-hint");
    }

    this.btnScenesAuto.addEventListener("click", () => {
      this.btnScenesAuto.blur();
      store.scenesAutoEnabled = !store.scenesAutoEnabled;
      store.lastSceneRuleId = null;
      store.emit("scenes-changed");
    });

    this.btnScenesSync?.addEventListener("click", async () => {
      this.btnScenesSync.blur();
      await abletonService.setSyncLocators(!store.syncLocators);
    });

    this.btnAddScene.addEventListener("click", async () => {
      this.btnAddScene.blur();
      const bank = store.activeBank || "A";
      const bar = Math.floor((store.currentSongBeat || 0) / 4) + 1;
      const defLabel = store.scenes.length === 0 ? "Verso" : store.scenes.length === 1 ? "Estribillo" : `Compás ${bar}`;
      const rule = store.addSceneRule(store.currentSongBeat || 0, bank, defLabel);
      if (store.syncLocators) await abletonService.syncSceneAddToLive(rule);
    });

    this.btnImportCues.addEventListener("click", async () => {
      this.btnImportCues.blur();
      const count = await abletonService.importCueLocators();
      if (count === 0) this._showScenesHint("No se encontraron Locators/Cue Points en el proyecto de Ableton.");
    });

    this.miniTimelineEl?.addEventListener("click", (e) => {
      const rect = this.miniTimelineEl.getBoundingClientRect();
      if (rect.width < 10) return;
      const pct = clamp((e.clientX - rect.left) / rect.width, 0, 1);
      const targetBar = Math.max(1, Math.round(1 + pct * (this._timelineMaxBar - 1)));
      abletonService.jumpToBeat((targetBar - 1) * 4);
    });

    store.on("banks-changed", () => this.syncScenesUI());
    this.syncScenesUI();
  }

  _showScenesHint(msg, ms = 3600) {
    if (!this._scenesHintEl) return;
    clearTimeout(this._scenesHintTimer);
    this._scenesHintEl.textContent = msg;
    this._scenesHintEl.classList.remove("hidden");
    this._scenesHintTimer = setTimeout(() => {
      this._scenesHintEl?.classList.add("hidden");
    }, ms);
  }

  _syncActiveSceneHighlight(beats) {
    const activeRule = store.getActiveSceneForBeat(Number(beats) || 0);
    const activeId = activeRule?.id || null;
    this.scenesListEl?.querySelectorAll(".scene-row[data-scene-id]").forEach((row) => {
      row.classList.toggle("active", Boolean(activeId && row.dataset.sceneId === activeId));
    });
    this.miniTimelineEl?.querySelectorAll(".timeline-marker[data-scene-id]").forEach((pin) => {
      pin.classList.toggle("active", Boolean(activeId && pin.dataset.sceneId === activeId));
    });
  }

  updateSongBar(beats) {
    const curBeat = Number(beats) || 0;
    const bar = Math.floor(curBeat / 4) + 1;
    if (this.valSongBar) this.valSongBar.textContent = `Compás ${bar}`;

    if (this.miniTimelineEl && bar > this._timelineMaxBar) {
      this._renderMiniTimeline(store.scenes || []);
    } else {
      const head = this.miniTimelineEl?.querySelector(".timeline-playhead");
      if (head && this._timelineMaxBar > 1) {
        const barPos = curBeat / 4 + 1;
        const pct = clamp(((barPos - 1) / (this._timelineMaxBar - 1)) * 100, 0, 100);
        head.style.left = `${pct.toFixed(2)}%`;
      }
    }
    this._syncActiveSceneHighlight(curBeat);
  }

  _renderMiniTimeline(scenes) {
    if (!this.miniTimelineEl) return;
    const curBar = Math.floor((store.currentSongBeat || 0) / 4) + 1;
    const maxSceneBar = scenes.reduce((acc, s) => Math.max(acc, s.bar || 1), 1);
    const maxBar = Math.max(32, maxSceneBar + 8, curBar + 4);
    this._timelineMaxBar = maxBar;

    this.miniTimelineEl.innerHTML = "";

    const bankColors = {
      A: "rgba(59, 130, 246, 0.28)",
      B: "rgba(34, 197, 94, 0.28)",
      C: "rgba(245, 158, 11, 0.28)",
      D: "rgba(168, 85, 247, 0.28)",
    };

    for (let i = 0; i < scenes.length; i++) {
      const cur = scenes[i];
      const nextBar = i + 1 < scenes.length ? scenes[i + 1].bar : maxBar;
      const leftPct = clamp(((cur.bar - 1) / (maxBar - 1)) * 100, 0, 100);
      const rightPct = clamp(((nextBar - 1) / (maxBar - 1)) * 100, leftPct, 100);
      const seg = document.createElement("div");
      seg.className = "timeline-segment";
      seg.style.left = `${leftPct}%`;
      seg.style.width = `${Math.max(1.5, rightPct - leftPct)}%`;
      seg.style.background = bankColors[cur.bank] || bankColors.A;
      seg.title = `${cur.label} (C.${cur.bar} → Banco ${cur.bank})`;
      this.miniTimelineEl.appendChild(seg);
    }

    scenes.forEach((r) => {
      const leftPct = clamp(((r.bar - 1) / (maxBar - 1)) * 100, 0, 98);
      const pin = document.createElement("div");
      pin.className = "timeline-marker";
      pin.dataset.sceneId = r.id;
      pin.style.left = `${leftPct}%`;
      pin.title = `${r.label} (C.${r.bar} · Banco ${r.bank}) — Clic para ir al compás`;
      pin.innerHTML = `<span class="timeline-pin-lbl">${r.bank}·${r.bar}</span>`;
      pin.addEventListener("click", (e) => {
        e.stopPropagation();
        abletonService.jumpToBeat(r.beat);
      });
      this.miniTimelineEl.appendChild(pin);
    });

    const barPos = (store.currentSongBeat || 0) / 4 + 1;
    const headPct = clamp(((barPos - 1) / (maxBar - 1)) * 100, 0, 100);
    const head = document.createElement("div");
    head.className = "timeline-playhead";
    head.style.left = `${headPct.toFixed(2)}%`;
    this.miniTimelineEl.appendChild(head);
    this._syncActiveSceneHighlight(store.currentSongBeat || 0);
  }

  _bindEditableSceneBar(barTag, rule) {
    barTag.title = "Clic para escribir compás · Arrastrá arriba/abajo para cambiar de a 1";
    barTag.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      const startY = e.clientY;
      const startBar = rule.bar || 1;
      let nextBar = startBar;
      let dragged = false;

      const onMove = (ev) => {
        const dy = startY - ev.clientY;
        if (Math.abs(dy) >= 5) dragged = true;
        if (!dragged) return;
        nextBar = Math.max(1, startBar + Math.round(dy / 10));
        barTag.textContent = `C.${nextBar}`;
      };

      const onUp = async () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);

        if (dragged) {
          if (nextBar !== rule.bar) {
            const oldBeat = rule.beat;
            store.updateSceneRule(rule.id, { beat: (nextBar - 1) * 4 });
            if (store.syncLocators) {
              const res = await abletonService.syncSceneMoveToLive(oldBeat, rule);
              if (res?.deferred) {
                this._showScenesHint("Pausá Live para mover el Locator sincronizado en Ableton.");
              }
            }
          }
          return;
        }

        const inp = document.createElement("input");
        inp.type = "number";
        inp.min = "1";
        inp.className = "scene-bar-input";
        inp.value = String(rule.bar || 1);
        barTag.replaceWith(inp);
        inp.focus();
        inp.select();

        let done = false;
        const commit = async () => {
          if (done) return;
          done = true;
          const typed = Math.max(1, Math.round(Number(inp.value) || rule.bar || 1));
          if (typed !== rule.bar) {
            const oldBeat = rule.beat;
            store.updateSceneRule(rule.id, { beat: (typed - 1) * 4 });
            if (store.syncLocators) {
              const res = await abletonService.syncSceneMoveToLive(oldBeat, rule);
              if (res?.deferred) {
                this._showScenesHint("Pausá Live para mover el Locator sincronizado en Ableton.");
              }
            }
          } else {
            this.syncScenesUI();
          }
        };
        inp.addEventListener("keydown", (ev) => {
          ev.stopPropagation();
          if (ev.key === "Enter") commit();
          if (ev.key === "Escape") { done = true; this.syncScenesUI(); }
        });
        inp.addEventListener("blur", commit);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    });
  }

  syncScenesUI() {
    if (!this.scenesListEl) return;
    this.btnScenesAuto.textContent = store.scenesAutoEnabled ? "Auto: ON" : "Auto: OFF";
    this.btnScenesAuto.classList.toggle("active-toggle", store.scenesAutoEnabled);

    if (this.btnScenesSync) {
      this.btnScenesSync.textContent = store.syncLocators ? "🔗 Sync: ON" : "🔗 Sync: OFF";
      this.btnScenesSync.classList.toggle("active-toggle", store.syncLocators);
    }

    const scenes = store.scenes || [];
    this._renderMiniTimeline(scenes);

    // No destruir inputs si el usuario está escribiendo un compás o nombre dentro de la lista
    const activeEl = document.activeElement;
    if (activeEl && this.scenesListEl.contains(activeEl) && activeEl.tagName === "INPUT") {
      this.scenesListEl.querySelectorAll("select.scene-bank").forEach((sel) => {
        Array.from(sel.options).forEach((opt) => {
          const b = opt.value;
          opt.textContent = store.banks[b] ? `Banco ${b}` : `Banco ${b} (vacío)`;
        });
      });
      return;
    }

    this.scenesListEl.innerHTML = "";
    if (scenes.length === 0) {
      this.scenesListEl.innerHTML = `<div class="muted-note" style="margin:2px 0 0;">Guardá Verso en <b>A</b> y Estribillo en <b>B</b>, y tocá "+ Escena aquí" mientras suena el tema.</div>`;
      return;
    }

    scenes.forEach((r) => {
      const row = document.createElement("div");
      row.className = "scene-row";
      row.dataset.sceneId = r.id;

      const barTag = document.createElement("span");
      barTag.className = "scene-bar editable";
      barTag.textContent = `C.${r.bar}`;
      this._bindEditableSceneBar(barTag, r);

      const inp = document.createElement("input");
      inp.type = "text";
      inp.className = "scene-name";
      inp.value = r.label;
      inp.addEventListener("keydown", (ev) => {
        ev.stopPropagation();
        if (ev.key === "Enter") inp.blur();
        if (ev.key === "Escape") {
          inp.value = r.label;
          inp.blur();
        }
      });
      inp.addEventListener("change", async () => {
        const clean = inp.value.trim() || `Compás ${r.bar}`;
        store.updateSceneRule(r.id, { label: clean });
        if (store.syncLocators) await abletonService.syncSceneRenameToLive(r);
      });

      const sel = document.createElement("select");
      sel.className = "scene-bank";
      ["A", "B", "C", "D"].forEach((b) => {
        const opt = document.createElement("option");
        opt.value = b;
        opt.textContent = store.banks[b] ? `Banco ${b}` : `Banco ${b} (vacío)`;
        if (b === r.bank) opt.selected = true;
        sel.appendChild(opt);
      });
      sel.addEventListener("change", () => store.updateSceneRule(r.id, { bank: sel.value }));

      const del = document.createElement("button");
      del.className = "icon-btn";
      del.textContent = "×";
      del.addEventListener("click", async () => {
        const deletedRule = { ...r };
        store.removeSceneRule(r.id);
        if (store.syncLocators) {
          const res = await abletonService.syncSceneDeleteFromLive(deletedRule);
          if (res?.deferred) {
            this._showScenesHint("Pausá Live para eliminar el Locator sincronizado en Ableton.");
          }
        }
      });

      row.append(barTag, inp, sel, del);
      this.scenesListEl.appendChild(row);
    });

    this._syncActiveSceneHighlight(store.currentSongBeat || 0);
  }
}