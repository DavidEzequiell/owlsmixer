import * as THREE from "three";
import {
  store, HALF_H, clamp, panToX, volToZ, sendToZ, xToPan, zToVol, zToSend,
  formatPan, formatVolume, formatFreq, yToFreq, abletonVolToDb, getApparentVolumeLevel,
} from "../store.js";
import { abletonService } from "../services/abletonService.js";
import {
  pickBandSlotForStrip, xToEqGain, eqYToFreq, GIBSON_EQ_STRIPS, getGibsonQuickEqForRole,
} from "../data/eqBands.js";
import { ROLES } from "../data/roles.js";
import { ABLETON_QUICK_SWATCHES } from "../data/colorTemplates.js";
import {
  computeTrueDepthZ, solveTrueDepthDrag, directToReverbRatioDb,
} from "../engine/psychoacoustics.js";

export class Interaction3D {
  constructor(stage, { onUndo, onRedo, onEscape }) {
    this.stage = stage;
    this.onUndo = onUndo;
    this.onRedo = onRedo;
    this.onEscape = onEscape;

    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.dragPlane = new THREE.Plane();
    this.dragHit = new THREE.Vector3();
    this.dragStartWorld = new THREE.Vector3();
    this.dragBaseStates = [];
    this.draggingPrimary = null;
    this.dragModeY = false;
    this.dragMoved = false;
    this.dragBeforeSnapshot = null;

    this.draggingEq = null;
    this.eqPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);

    this.wheelBeforeSnapshot = null;
    this.wheelHistoryTimer = null;
    this.wheelTooltipTimer = null;

    this._bgDown = null;
    this._lockedDown = null;
    this._rightDown = null;
    this._focusState = null;

    this.dragTooltipEl = document.getElementById("drag-tooltip");
    this._initFocusBanner();
    this._initContextMenu();

    store.on("tracks-loaded", () => this.clearFocusStateOnly());
    store.on("view-mode", (m) => {
      if (m === "eq") this.closeContextMenu();
    });

    this.bindEvents();
  }

  _initFocusBanner() {
    let el = document.getElementById("focus-solo-banner");
    if (!el) {
      el = document.createElement("div");
      el.id = "focus-solo-banner";
      el.className = "focus-solo-banner hidden";
      el.innerHTML = `
        <span id="focus-solo-text"></span>
        <button type="button" id="btn-exit-focus-solo" class="mini-btn">✕ Salir</button>
      `;
      this.stage.viewportEl.appendChild(el);
    }
    this.focusBannerEl = el;
    this.focusTextEl = el.querySelector("#focus-solo-text");
    el.querySelector("#btn-exit-focus-solo")?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.exitFocusSolo();
    });
  }

  _initContextMenu() {
    let menu = document.getElementById("orb-context-menu");
    if (!menu) {
      menu = document.createElement("div");
      menu.id = "orb-context-menu";
      menu.className = "orb-context-menu hidden";
      document.body.appendChild(menu);
    }
    this.ctxMenuEl = menu;
    this.ctxTargetItem = null;
    this.ctxMenuEl.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  isContextMenuOpen() {
    return Boolean(this.ctxMenuEl && !this.ctxMenuEl.classList.contains("hidden"));
  }

  closeContextMenu() {
    if (!this.ctxMenuEl) return;
    this.ctxMenuEl.classList.add("hidden");
    this.ctxMenuEl.innerHTML = "";
    this.ctxTargetItem = null;
  }

  isFocusSoloActive() {
    return Boolean(this._focusState);
  }

  clearFocusStateOnly() {
    this._focusState = null;
    this.focusBannerEl?.classList.add("hidden");
  }

  async enterFocusSolo(targetItems) {
    const valid = (targetItems || []).filter((t) => t && !t.hidden);
    if (valid.length === 0) return;

    if (!this._focusState) {
      this._focusState = {
        camPos: this.stage.camera.position.clone(),
        camTarget: this.stage.controls.target.clone(),
        prevSolos: new Map(store.tracks.map((t) => [t.id, Boolean(t.solo)])),
      };
    }

    const focusIds = new Set(valid.map((t) => t.id));
    for (const t of store.tracks) {
      const wantSolo = focusIds.has(t.id);
      if (Boolean(t.solo) !== wantSolo) {
        await abletonService.setSolo(t, wantSolo, false);
      }
    }

    this.stage.focusOnTracks(valid);

    if (this.focusBannerEl && this.focusTextEl) {
      const names = valid.length === 1 ? valid[0].name : `${valid.length} pistas`;
      this.focusTextEl.textContent = `🔍 Focus + Solo: ${names} · Clic der. en fondo o Esc para volver`;
      this.focusBannerEl.classList.remove("hidden");
    }
  }

  async exitFocusSolo() {
    if (!this._focusState) return false;
    const st = this._focusState;
    this._focusState = null;
    this.focusBannerEl?.classList.add("hidden");

    this.stage.animateCameraTo(st.camPos, st.camTarget, 260);
    for (const t of store.tracks) {
      const prev = st.prevSolos.get(t.id) ?? false;
      if (Boolean(t.solo) !== prev) {
        await abletonService.setSolo(t, prev, false);
      }
    }
    return true;
  }

  openContextMenu(item, clientX, clientY) {
    if (!item || !this.ctxMenuEl) return;
    this.ctxTargetItem = item;
    this.ctxMenuEl.innerHTML = "";

    const isVGroup = Boolean(item.isVirtualMacro);
    const isMacroBus = Boolean(item.isGroup && store.viewMode === "macro");
    const roleLabel = isVGroup
      ? `Grupo Virtual (${item.childCount || 0}p)`
      : ROLES[item.role]?.label || item.role || "";

    // Header
    const header = document.createElement("div");
    header.className = "orb-ctx-header";
    const swDot = document.createElement("span");
    swDot.className = "track-swatch";
    swDot.style.background = item.colorHex;
    const titleSpan = document.createElement("span");
    titleSpan.className = "orb-ctx-title";
    titleSpan.textContent = (item.locked ? "🔒 " : "") + (isVGroup ? `◈ ${item.name}` : item.name);
    const badge = document.createElement("span");
    badge.className = "pill-info";
    badge.textContent = roleLabel;
    header.append(swDot, titleSpan, badge);
    this.ctxMenuEl.appendChild(header);

    const sep = () => {
      const d = document.createElement("div");
      d.className = "dock-popover-sep";
      return d;
    };

    // 0. Entrar / Expandir Stem (Macro Bus o Grupo Virtual)
    if (isVGroup || isMacroBus || item.isGroup) {
      const macroId = isVGroup ? item.macroId : `bus:${item.id}`;
      const isExpandedHere = store.viewMode === "macro" && store.expandedMacroId === macroId;
      const btnExpand = document.createElement("button");
      btnExpand.type = "button";
      btnExpand.className = "menu-item-btn";
      btnExpand.innerHTML = isExpandedHere
        ? `<span>← Volver a Macro</span><kbd>Esc</kbd>`
        : `<span>🔍 Entrar / Expandir Stem</span><kbd>DblClic</kbd>`;
      btnExpand.addEventListener("click", () => {
        this.closeContextMenu();
        if (isExpandedHere) store.exitMacroDrillDown();
        else store.enterMacroBus(macroId);
      });
      this.ctxMenuEl.appendChild(btnExpand);
      this.ctxMenuEl.appendChild(sep());
    }

    // 1. Cambiar forma (solo pistas reales / buses)
    if (!isVGroup) {
      const btnShape = document.createElement("button");
      btnShape.type = "button";
      btnShape.className = "menu-item-btn";
      const nextShapeLabel = item.shape === "oblong" ? "Cambiar a Esfera (Mono)" : "Cambiar a Elipsoide (Estéreo)";
      btnShape.innerHTML = `<span>◎ ${nextShapeLabel}</span>`;
      btnShape.addEventListener("click", () => {
        store.pushHistory(store.captureSnapshot());
        item.shape = item.shape === "oblong" ? "sphere" : "oblong";
        this.stage.updateOrb(item);
        store.emit("track-changed", item);
        this.closeContextMenu();
      });
      this.ctxMenuEl.appendChild(btnShape);
    }

    // 2. Renombrar inline
    const btnRename = document.createElement("button");
    btnRename.type = "button";
    btnRename.className = "menu-item-btn";
    btnRename.innerHTML = `<span>✎ ${isVGroup ? "Renombrar grupo virtual" : "Renombrar pista"}</span>`;
    btnRename.addEventListener("click", () => {
      const wrap = document.createElement("div");
      wrap.className = "orb-ctx-rename-wrap";
      const inp = document.createElement("input");
      inp.type = "text";
      inp.className = "rename-input";
      inp.value = item.name;
      const btnOk = document.createElement("button");
      btnOk.type = "button";
      btnOk.className = "mini-btn primary";
      btnOk.textContent = "OK";
      wrap.append(inp, btnOk);
      btnRename.replaceWith(wrap);
      inp.focus();
      inp.select();

      const commit = async () => {
        const next = inp.value.trim();
        this.closeContextMenu();
        if (!next || next === item.name) return;
        if (isVGroup) {
          const vg = store.virtualGroups.find((g) => g.id === item.vGroupId);
          if (vg) {
            store.pushHistory(store.captureSnapshot());
            vg.name = next;
            item.name = next;
            this.stage.rebuildOrbLabel(item);
            store.emit("groups");
          }
        } else {
          await abletonService.renameTrack(item, next);
        }
      };
      inp.addEventListener("keydown", (ev) => {
        ev.stopPropagation();
        if (ev.key === "Enter") commit();
        if (ev.key === "Escape") this.closeContextMenu();
      });
      btnOk.addEventListener("click", commit);
    });
    this.ctxMenuEl.appendChild(btnRename);

    // 3. Quick EQ Gibson (solo pistas reales / buses con EQ)
    if (!isVGroup) {
      const hasEq = Boolean(item.eq?.hasDevice);
      const btnQuickEq = document.createElement("button");
      btnQuickEq.type = "button";
      btnQuickEq.className = "menu-item-btn";
      btnQuickEq.disabled = !hasEq || item.locked;
      btnQuickEq.innerHTML = `<span>⚡ Quick EQ Gibson</span><kbd>${hasEq ? (item.eq.adapterName || "EQ") : "Sin EQ"}</kbd>`;
      btnQuickEq.addEventListener("click", async () => {
        this.closeContextMenu();
        const presetBands = getGibsonQuickEqForRole(item.role);
        await abletonService.applyEqPreset(item, presetBands, true);
      });
      this.ctxMenuEl.appendChild(btnQuickEq);
    }

    this.ctxMenuEl.appendChild(sep());

    // 4. Mute / Solo / Bloquear
    const quickRow = document.createElement("div");
    quickRow.className = "orb-ctx-quick-row";
    const children = isVGroup ? (item.childTracks || []) : null;

    const btnM = document.createElement("button");
    btnM.type = "button";
    btnM.className = "mini-btn" + (item.mute ? " ctx-muted" : "");
    btnM.textContent = item.mute ? "M Muteado" : "M Mute";
    btnM.addEventListener("click", async () => {
      if (isVGroup && children.length > 0) {
        const nextMute = !item.mute;
        store.pushHistory(store.captureSnapshot());
        for (const ch of children) await abletonService.setMute(ch, nextMute, false);
      } else {
        await abletonService.setMute(item, !item.mute, true);
      }
      this.closeContextMenu();
    });

    const btnS = document.createElement("button");
    btnS.type = "button";
    btnS.className = "mini-btn" + (item.solo ? " ctx-soloed" : "");
    btnS.textContent = item.solo ? "S En Solo" : "S Solo";
    btnS.addEventListener("click", async () => {
      if (isVGroup && children.length > 0) {
        const nextSolo = !item.solo;
        store.pushHistory(store.captureSnapshot());
        for (const ch of children) await abletonService.setSolo(ch, nextSolo, false);
      } else {
        await abletonService.setSolo(item, !item.solo, true);
      }
      this.closeContextMenu();
    });

    const btnLock = document.createElement("button");
    btnLock.type = "button";
    btnLock.className = "mini-btn" + (item.locked ? " active-toggle" : "");
    btnLock.textContent = item.locked ? "🔓 Desbloquear" : "🔒 Bloquear";
    btnLock.addEventListener("click", () => {
      store.pushHistory(store.captureSnapshot());
      if (isVGroup && children.length > 0) {
        const nextLocked = !item.locked;
        children.forEach((ch) => {
          ch.locked = nextLocked;
          store.emit("track-lock-changed", ch);
        });
      } else {
        item.locked = !item.locked;
        store.emit("track-lock-changed", item);
      }
      this.closeContextMenu();
    });

    quickRow.append(btnM, btnS, btnLock);
    this.ctxMenuEl.appendChild(quickRow);

    this.ctxMenuEl.appendChild(sep());

    // 5. Color rápido
    const colorBlock = document.createElement("div");
    colorBlock.className = "orb-ctx-color-block";
    const colorLbl = document.createElement("div");
    colorLbl.className = "orb-ctx-sublabel";
    colorLbl.textContent = isVGroup ? "Color del Grupo Virtual (3D)" : "Cambiar color (Ableton + 3D)";
    const swatches = document.createElement("div");
    swatches.className = "orb-ctx-swatches";

    const applyColor = async (hex) => {
      if (isVGroup) {
        const vg = store.virtualGroups.find((g) => g.id === item.vGroupId);
        if (vg) {
          store.pushHistory(store.captureSnapshot());
          vg.color = hex;
          item.colorHex = hex;
          this.stage.updateOrbColor(item);
          store.emit("groups");
        }
      } else {
        await abletonService.setTrackColor(item, hex, true);
      }
      this.closeContextMenu();
    };

    ABLETON_QUICK_SWATCHES.slice(0, 12).forEach((hex) => {
      const sw = document.createElement("button");
      sw.type = "button";
      sw.className = "swatch-btn" + (hex.toLowerCase() === item.colorHex.toLowerCase() ? " active" : "");
      sw.style.background = hex;
      sw.title = hex;
      sw.addEventListener("click", () => applyColor(hex));
      swatches.appendChild(sw);
    });

    const customInp = document.createElement("input");
    customInp.type = "color";
    customInp.className = "custom-color-inp";
    customInp.title = "Color personalizado";
    customInp.value = /^#[0-9a-f]{6}$/i.test(item.colorHex) ? item.colorHex : "#3b82f6";
    customInp.addEventListener("change", () => applyColor(customInp.value));
    swatches.appendChild(customInp);

    colorBlock.append(colorLbl, swatches);
    this.ctxMenuEl.appendChild(colorBlock);

    this.ctxMenuEl.classList.remove("hidden");
    const mw = this.ctxMenuEl.offsetWidth || 242;
    const mh = this.ctxMenuEl.offsetHeight || 250;
    const left = clamp(clientX, 8, window.innerWidth - mw - 8);
    const top = clamp(clientY, 8, window.innerHeight - mh - 8);
    this.ctxMenuEl.style.left = `${left}px`;
    this.ctxMenuEl.style.top = `${top}px`;
  }

  updatePointer(e) {
    const rect = this.stage.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  }

  raycast(e, includeLocked = false) {
    this.updatePointer(e);
    this.raycaster.setFromCamera(this.pointer, this.stage.camera);
    const hits = this.raycaster.intersectObjects(this.stage.getPickableMeshes({ includeLocked }), false);
    return hits.length > 0 ? hits[0] : null;
  }

  raycastEq(e) {
    this.updatePointer(e);
    this.raycaster.setFromCamera(this.pointer, this.stage.camera);
    const hits = this.raycaster.intersectObjects(this.stage.eqWindow.getPickableStrips(), false);
    return hits.length > 0 ? hits[0] : null;
  }

  configureDragPlane(e, anchorPos, isYMode) {
    this.dragModeY = isYMode;
    if (isYMode) {
      const camDir = new THREE.Vector3();
      this.stage.camera.getWorldDirection(camDir);
      camDir.y = 0;
      if (camDir.lengthSq() < 1e-4) camDir.set(0, 0, -1);
      else camDir.normalize();
      this.dragPlane.setFromNormalAndCoplanarPoint(camDir, anchorPos);
    } else {
      this.dragPlane.setFromNormalAndCoplanarPoint(new THREE.Vector3(0, 1, 0), anchorPos);
    }

    this.updatePointer(e);
    this.raycaster.setFromCamera(this.pointer, this.stage.camera);
    if (this.raycaster.ray.intersectPlane(this.dragPlane, this.dragHit)) {
      this.dragStartWorld.copy(this.dragHit);
    }
  }

  snapshotDragBases(targets) {
    const zMode = store.settings.zMode;
    const decay = store.reverbInfo.decay;
    this.dragBaseStates = targets.map((tItem) => {
      tItem.isDragging = true;
      const logicalX = panToX(tItem.pan);
      const logicalZ = zMode === "spatial"
        ? sendToZ(tItem.sendA)
        : zMode === "depth"
          ? computeTrueDepthZ(tItem.vol, tItem.sendA, decay)
          : volToZ(tItem.vol);
      return {
        item: tItem,
        y: tItem.y,
        vol: tItem.vol,
        sendA: tItem.sendA,
        startPos: new THREE.Vector3(logicalX, tItem.y, logicalZ),
      };
    });
  }

  _getItemSelectionIds(item) {
    if (!item) return [];
    if (item.isVirtualMacro) {
      return (item.childTracks || []).filter((t) => !t.hidden).map((t) => t.id);
    }
    return [item.id];
  }

  _isItemSelected(item) {
    if (!item) return false;
    if (item.isVirtualMacro) {
      const children = (item.childTracks || []).filter((t) => !t.hidden);
      return children.length > 0 && children.some((c) => store.selectedIds.has(c.id));
    }
    return store.selectedIds.has(item.id);
  }

  _getDragTargetsForItem(item) {
    if (!item) return [];
    if (item.isVirtualMacro) {
      return (item.childTracks || []).filter((t) => !t.locked && !t.hidden && !t.isReference);
    }
    return store.getSelectedTracks().filter((t) => !t.locked && !t.hidden);
  }

  bindEvents() {
    const dom = this.stage.renderer.domElement;
    const viewport = this.stage.viewportEl;

    dom.addEventListener("contextmenu", (e) => {
      e.preventDefault();
    });
    viewport.addEventListener("contextmenu", (e) => {
      e.preventDefault();
    });

    document.addEventListener("pointerdown", (e) => {
      if (this.isContextMenuOpen() && !this.ctxMenuEl.contains(e.target)) {
        this.closeContextMenu();
      }
    });

    // Doble clic: en Macro raíz sobre Stem -> Drill-Down; en el resto -> Focus + Solo
    dom.addEventListener("dblclick", async (e) => {
      if (store.viewMode === "eq") return;
      const hit = this.raycast(e, true);
      if (!hit) return;

      const clickedItem = hit.object.userData.trackItem;
      if (!clickedItem) return;

      if (
        store.viewMode === "macro" &&
        !store.expandedMacroId &&
        (clickedItem.isGroup || clickedItem.isVirtualMacro)
      ) {
        const macroId = clickedItem.isVirtualMacro ? clickedItem.macroId : `bus:${clickedItem.id}`;
        store.enterMacroBus(macroId);
        return;
      }

      let targets;
      if (clickedItem.isVirtualMacro) {
        targets = (clickedItem.childTracks || []).filter((t) => !t.hidden);
        store.setSelection(targets.map((t) => t.id));
      } else if (store.selectedIds.has(clickedItem.id) && store.selectedIds.size > 1) {
        targets = store.getSelectedTracks().filter((t) => !t.hidden);
      } else {
        store.setSelection([clickedItem.id]);
        targets = [clickedItem];
      }
      await this.enterFocusSolo(targets);
    });

    // Capture en viewportEl: corre ANTES que OrbitControls cuando tocás una esfera/franja
    viewport.addEventListener("pointerdown", async (e) => {
      if (e.target !== dom) return;

      if (store.viewMode === "eq") {
        const hit = this.raycastEq(e);
        if (!hit) return;

        e.stopPropagation();

        const stripIdx = hit.object.userData.eqStripIndex;
        const item = store.getSelectedTracks()[0];
        if (!item || item.locked || !item.eq?.hasDevice) return;
        if (!item.eq.bound) {
          const ok = await abletonService.ensureEqBound(item);
          if (!ok) return;
        }

        const bandIdx = pickBandSlotForStrip(item.eq.bands, stripIdx);
        const band = item.eq.bands[bandIdx];
        const strip = GIBSON_EQ_STRIPS[stripIdx];

        if (e.button === 2) {
          e.preventDefault();
          const nextOn = !band.on;
          const patch = { on: nextOn };
          if (nextOn && !band.on) {
            patch.freqHz = strip.centerHz;
            patch.type = strip.defaultType;
          }
          if (bandIdx === 7) item._airEqManaged = false;
          await abletonService.setEqBand(item, bandIdx, patch, { immediate: true, recordHistory: true });
          this.stage.eqWindow.sync();
          return;
        }

        if (e.button !== 0) return;

        this.stage.controls.enabled = false;
        this.draggingEq = {
          item,
          bandIdx,
          stripIdx,
          beforeSnap: store.captureSnapshot(),
        };

        const gainDb = xToEqGain(hit.point.x, !e.ctrlKey);
        const patch = { gainDb };
        if (!band.on) {
          patch.on = true;
          patch.freqHz = strip.centerHz;
          patch.type = strip.defaultType;
        }
        if (bandIdx === 7) item._airEqManaged = false;
        await abletonService.setEqBand(item, bandIdx, patch, { immediate: false, recordHistory: false });
        this.stage.eqWindow.sync();
        return;
      }

      if (e.button === 2) {
        this._rightDown = { x: e.clientX, y: e.clientY };
        return;
      }

      if (e.button !== 0) return;

      const hit = this.raycast(e, true);
      if (!hit) {
        this._bgDown = { x: e.clientX, y: e.clientY };
        return;
      }

      const item = hit.object.userData.trackItem;
      if (!item) return;

      if (item.locked) {
        this._lockedDown = { item, x: e.clientX, y: e.clientY };
        return;
      }

      e.stopPropagation();

      if (e.ctrlKey) {
        e.preventDefault();
        if (item.isVirtualMacro && (item.childTracks || []).length > 0) {
          const nextMute = !item.mute;
          store.pushHistory(store.captureSnapshot());
          for (const ch of item.childTracks) abletonService.setMute(ch, nextMute, false);
        } else {
          abletonService.setMute(item, !item.mute, true);
        }
        return;
      }
      if (e.altKey) {
        e.preventDefault();
        if (item.isVirtualMacro && (item.childTracks || []).length > 0) {
          const nextSolo = !item.solo;
          store.pushHistory(store.captureSnapshot());
          for (const ch of item.childTracks) abletonService.setSolo(ch, nextSolo, false);
        } else {
          abletonService.setSolo(item, !item.solo, true);
        }
        return;
      }

      if (!this._isItemSelected(item)) {
        store.setSelection(this._getItemSelectionIds(item));
      }

      const targets = this._getDragTargetsForItem(item);
      if (targets.length === 0) return;

      this.draggingPrimary = item;
      this.dragMoved = false;
      this.dragBeforeSnapshot = store.captureSnapshot();
      this.stage.controls.enabled = false;

      this.configureDragPlane(e, hit.object.position, e.shiftKey);
      this.snapshotDragBases(targets);
      dom.style.cursor = this.dragModeY ? "ns-resize" : "grabbing";
    }, { capture: true });

    window.addEventListener("pointermove", (e) => {
      if (this.draggingEq) {
        dom.style.cursor = e.shiftKey ? "move" : "ew-resize";
        this.updatePointer(e);
        this.raycaster.setFromCamera(this.pointer, this.stage.camera);
        if (this.raycaster.ray.intersectPlane(this.eqPlane, this.dragHit)) {
          const patch = { gainDb: xToEqGain(this.dragHit.x, !e.ctrlKey) };
          if (e.shiftKey) patch.freqHz = eqYToFreq(this.dragHit.y);
          abletonService.setEqBand(this.draggingEq.item, this.draggingEq.bandIdx, patch);
          this.stage.eqWindow.sync();
          const b = this.draggingEq.item.eq.bands[this.draggingEq.bandIdx];
          this.showDragTooltip(
            `<b>[${b.bandNum}]</b> ${formatFreq(b.freqHz)} · ${b.gainDb > 0 ? "+" : ""}${b.gainDb.toFixed(1)} dB · Q ${b.q.toFixed(2)}`,
            e.clientX,
            e.clientY
          );
        }
        return;
      }

      if (store.viewMode === "eq") {
        const hit = this.raycastEq(e);
        this.stage.eqWindow.setHoveredStrip(hit ? hit.object.userData.eqStripIndex : -1);
        dom.style.cursor = hit ? "crosshair" : "default";
        return;
      }

      if (!this.draggingPrimary) {
        if (e.target === dom) {
          const hit = this.raycast(e, true);
          const item = hit?.object?.userData?.trackItem;
          dom.style.cursor = item
            ? (item.locked ? "not-allowed" : (e.shiftKey ? "ns-resize" : "grab"))
            : "default";
        }
        return;
      }

      if (e.shiftKey !== this.dragModeY) {
        const primaryOrb =
          this.stage.orbs.get(this.draggingPrimary.id) ||
          this.stage.virtualMacroOrbs.get(this.draggingPrimary.id);
        if (primaryOrb) {
          this.configureDragPlane(e, primaryOrb.mesh.position, e.shiftKey);
          this.snapshotDragBases(this.dragBaseStates.map((s) => s.item));
        }
      }

      dom.style.cursor = this.dragModeY ? "ns-resize" : "grabbing";
      this.updatePointer(e);
      this.raycaster.setFromCamera(this.pointer, this.stage.camera);

      if (this.raycaster.ray.intersectPlane(this.dragPlane, this.dragHit)) {
        const delta = this.dragHit.clone().sub(this.dragStartWorld);
        const zMode = store.settings.zMode;
        const decay = store.reverbInfo.decay;
        let anyApplied = false;

        for (const st of this.dragBaseStates) {
          if (this.dragModeY) {
            if (!st.item.eq?.hasDevice) continue;
            st.item.y = clamp(st.y + delta.y, -HALF_H + 0.3, HALF_H - 0.3);
            abletonService.applyYAxisTiltEq(st.item, { immediate: false });
            anyApplied = true;
          } else {
            const nx = st.startPos.x + delta.x;
            const nz = st.startPos.z + delta.z;
            st.item.pan = xToPan(nx);
            st.item._ableton.setPanLive(st.item.pan);

            if (zMode === "spatial") {
              st.item.sendA = zToSend(nz);
              st.item._ableton.setSendALive(st.item.sendA);
            } else if (zMode === "depth") {
              const solved = solveTrueDepthDrag(st.vol, st.sendA, delta.z, decay);
              st.item.vol = solved.vol;
              st.item.sendA = solved.sendA;
              st.item._ableton.setVolLive(st.item.vol);
              st.item._ableton.setSendALive(st.item.sendA);
            } else {
              st.item.vol = zToVol(nz);
              st.item._ableton.setVolLive(st.item.vol);
            }
            anyApplied = true;
          }
          this.stage.updateOrb(st.item);
        }

        if (this.draggingPrimary.isVirtualMacro) {
          this.stage.updateOrb(this.draggingPrimary);
        }

        if (anyApplied && delta.lengthSq() > 0.0004) this.dragMoved = true;
        if (anyApplied) {
          store.emit("track-changed", this.draggingPrimary.isVirtualMacro ? null : this.draggingPrimary);
        }
        this.showShadowTooltip(this.draggingPrimary, this.dragModeY);
      }
    });

    window.addEventListener("pointerup", async (e) => {
      if (e.button === 2 && this._rightDown) {
        const dist = Math.hypot(e.clientX - this._rightDown.x, e.clientY - this._rightDown.y);
        this._rightDown = null;
        if (dist < 5 && store.viewMode !== "eq" && e.target === dom) {
          const hit = this.raycast(e, true);
          if (hit) {
            const item = hit.object.userData.trackItem;
            if (item) {
              if (!this._isItemSelected(item)) store.setSelection(this._getItemSelectionIds(item));
              this.openContextMenu(item, e.clientX, e.clientY);
            }
          } else {
            this.closeContextMenu();
            if (this._focusState) {
              await this.exitFocusSolo();
            }
          }
        }
        return;
      }

      if (e.button === 0 && this._bgDown) {
        const dist = Math.hypot(e.clientX - this._bgDown.x, e.clientY - this._bgDown.y);
        this._bgDown = null;
        if (dist < 5 && e.target === dom && store.viewMode !== "eq" && store.selectedIds.size > 0) {
          store.setSelection([]);
        }
      }

      if (e.button === 0 && this._lockedDown) {
        const { item, x, y } = this._lockedDown;
        this._lockedDown = null;
        const dist = Math.hypot(e.clientX - x, e.clientY - y);
        if (dist < 5 && e.target === dom && item) {
          if (item.isVirtualMacro) store.setSelection(this._getItemSelectionIds(item));
          else if (e.shiftKey) store.toggleInSelection(item.id);
          else store.setSelection([item.id]);
        }
      }

      if (this.draggingEq) {
        const { item, bandIdx, beforeSnap } = this.draggingEq;
        const b = item.eq.bands[bandIdx];
        abletonService.setEqBand(item, bandIdx, { gainDb: b.gainDb, freqHz: b.freqHz }, { immediate: true });
        if (beforeSnap) store.pushHistory(beforeSnap);
        this.draggingEq = null;
        this.stage.controls.enabled = true;
        dom.style.cursor = "default";
        this.hideDragTooltip();
        return;
      }

      if (!this.draggingPrimary) return;
      for (const st of this.dragBaseStates) {
        st.item._ableton.setPanLive(st.item.pan, true);
        st.item._ableton.setVolLive(st.item.vol, true);
        st.item._ableton.setSendALive(st.item.sendA, true);
        if (this.dragMoved && this.dragModeY && st.item.eq?.hasDevice) {
          abletonService.applyYAxisTiltEq(st.item, { immediate: true });
        }
        st.item.isDragging = false;
      }

      if (this.dragMoved && !this.dragModeY && store.settings.zMode === "depth") {
        for (const st of this.dragBaseStates) {
          abletonService.applyTrueDepthAir(st.item);
        }
      }

      const didMove = this.dragMoved;
      if (didMove && this.dragBeforeSnapshot) {
        store.pushHistory(this.dragBeforeSnapshot);
      }
      this.dragBeforeSnapshot = null;
      this.dragBaseStates = [];
      this.draggingPrimary = null;
      this.stage.controls.enabled = true;
      dom.style.cursor = "default";
      this.hideDragTooltip();

      if (didMove) {
        store.emit("request-mix-analysis");
      }
    });

    dom.addEventListener("wheel", (e) => {
      this.closeContextMenu();

      if (store.viewMode === "eq") {
        const hit = this.raycastEq(e);
        if (!hit) return;
        const item = store.getSelectedTracks()[0];
        if (!item || item.locked || !item.eq?.bound) return;

        e.preventDefault();
        e.stopPropagation();

        if (!this.wheelBeforeSnapshot) this.wheelBeforeSnapshot = store.captureSnapshot();
        clearTimeout(this.wheelHistoryTimer);
          this.wheelHistoryTimer = setTimeout(() => {
          if (this.wheelBeforeSnapshot) {
            store.pushHistory(this.wheelBeforeSnapshot);
            this.wheelBeforeSnapshot = null;
          }
          store.emit("request-mix-analysis");
        }, 400);

        const stripIdx = hit.object.userData.eqStripIndex;
        const bandIdx = pickBandSlotForStrip(item.eq.bands, stripIdx);
        if (bandIdx === 7) item._airEqManaged = false;
        const band = item.eq.bands[bandIdx];
        const deltaQ = e.deltaY < 0 ? 0.04 : -0.04;
        abletonService.setEqBand(item, bandIdx, { q: clamp(band.q + deltaQ, 0, 1) });
        this.stage.eqWindow.sync();
        return;
      }

      const hit = this.raycast(e, true);
      if (!hit) return;

      const item = hit.object.userData.trackItem;
      if (!item || item.locked || !this._isItemSelected(item)) return;

      e.preventDefault();
      e.stopPropagation();

      const targets = this._getDragTargetsForItem(item);
      if (targets.length === 0) return;

      if (!this.wheelBeforeSnapshot) {
        this.wheelBeforeSnapshot = store.captureSnapshot();
      }
      clearTimeout(this.wheelHistoryTimer);
      this.wheelHistoryTimer = setTimeout(() => {
        if (this.wheelBeforeSnapshot) {
          store.pushHistory(this.wheelBeforeSnapshot);
          this.wheelBeforeSnapshot = null;
        }
      }, 400);

      const delta = e.deltaY < 0 ? 0.03 : -0.03;
      const isGibsonZ = store.settings.zMode !== "spatial";

      for (const tItem of targets) {
        if (isGibsonZ) {
          tItem.sendA = clamp(tItem.sendA + delta, 0, 1);
          tItem._ableton.setSendALive(tItem.sendA);
        } else {
          tItem.vol = clamp(tItem.vol + delta, 0, 1);
          tItem._ableton.setVolLive(tItem.vol);
        }
        this.stage.updateOrb(tItem);
      }
      if (item.isVirtualMacro) this.stage.updateOrb(item);

      store.emit("track-changed", item.isVirtualMacro ? null : item);
      this.showShadowTooltip(item, false);
      clearTimeout(this.wheelTooltipTimer);
      this.wheelTooltipTimer = setTimeout(() => this.hideDragTooltip(), 900);
    }, { passive: false, capture: true });

    window.addEventListener("keydown", async (e) => {
      const active = document.activeElement;
      const isTyping =
        active &&
        ((active.tagName === "INPUT" && ["text", "search", "number"].includes(active.type)) ||
          active.tagName === "TEXTAREA");
      if (isTyping) return;

      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === "z" && !e.shiftKey) { e.preventDefault(); this.onUndo?.(); return; }
        if (k === "y" || (k === "z" && e.shiftKey)) { e.preventDefault(); this.onRedo?.(); return; }
      }

      if (e.code === "Space") {
        e.preventDefault();
        abletonService.togglePlay(e.shiftKey);
        return;
      }

      if (e.key === "Escape") {
        this.onEscape?.();
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        document.body.classList.toggle("sidebar-hidden");
        document.getElementById("btn-toggle-sidebar")?.classList.toggle(
          "active",
          document.body.classList.contains("sidebar-hidden")
        );
        this.stage.resize();
        return;
      }

      if (active?.tagName === "SELECT") return;
      const key = e.key.toLowerCase();

      if (key === "e") {
        store.setViewMode(store.viewMode === "eq" ? (store.lastSpatialViewMode || "mix") : "eq");
        return;
      }

      const sel = store.getSelectedTracks();
      if (key === "m" && sel.length > 0) {
        store.pushHistory(store.captureSnapshot());
        const nextMute = !sel.every((i) => i.mute);
        for (const t of sel) await abletonService.setMute(t, nextMute, false);
      } else if (key === "s" && sel.length > 0) {
        store.pushHistory(store.captureSnapshot());
        const nextSolo = !sel.every((i) => i.solo);
        for (const t of sel) await abletonService.setSolo(t, nextSolo, false);
      } else if (key === "u") {
        const soloed = store.tracks.filter((t) => t.solo);
        if (store.isAbRefActive) store.clearAbRefState();
        if (soloed.length > 0) {
          store.pushHistory(store.captureSnapshot());
          for (const t of soloed) await abletonService.setSolo(t, false, false);
        }
      }
    });
  }

  showDragTooltip(html, screenX, screenY) {
    if (!this.dragTooltipEl) return;
    this.dragTooltipEl.innerHTML = html;
    this.dragTooltipEl.classList.remove("hidden");
    const rect = this.stage.viewportEl.getBoundingClientRect();
    const tw = this.dragTooltipEl.offsetWidth || 180;
    const th = this.dragTooltipEl.offsetHeight || 28;
    const lx = clamp(screenX - rect.left - tw / 2, 8, rect.width - tw - 8);
    const ly = clamp(screenY - rect.top - th - 14, 54, rect.height - th - 64);
    this.dragTooltipEl.style.left = `${lx}px`;
    this.dragTooltipEl.style.top = `${ly}px`;
  }

  showShadowTooltip(item, isYMode) {
    const orb = this.stage.orbs.get(item.id) || this.stage.virtualMacroOrbs.get(item.id);
    if (!orb) return;
    const p = orb.mesh.position.clone();
    p.y = -HALF_H;
    p.project(this.stage.camera);
    const r = this.stage.renderer.domElement.getBoundingClientRect();
    const sx = r.left + (p.x * 0.5 + 0.5) * r.width;
    const sy = r.top + (-p.y * 0.5 + 0.5) * r.height;

    let html;
    if (item.isVirtualMacro) {
      if (isYMode) {
        const eqCount = (item.childTracks || []).filter((c) => !c.locked && !c.isReference && c.eq?.hasDevice).length;
        html = eqCount > 0
          ? `<b>◈ ${item.name}</b> · ${formatFreq(yToFreq(item.y))} · Tilt EQ (${eqCount}p)`
          : `🔒 <b>◈ ${item.name}</b> · Sin pistas con EQ para mover Y`;
      } else {
        const lvl = getApparentVolumeLevel(abletonVolToDb(item.vol));
        html = `<b>◈ ${item.name} (${item.childCount || 0}p)</b> · ${formatPan(item.pan)} · ${formatVolume(item.vol, store.settings.volUnit)} (L${lvl.lvl}) · Rev ${Math.round(item.sendA * 100)}%`;
      }
    } else if (isYMode) {
      html = item.eq?.hasDevice
        ? `<b>${item.name}</b> · ${formatFreq(yToFreq(item.y))} · Tilt EQ`
        : `🔒 <b>${item.name}</b> · Eje Y solo lectura (agregá EQ Eight)`;
    } else {
      const lvl = getApparentVolumeLevel(abletonVolToDb(item.vol));
      const drrNote = store.settings.zMode === "depth"
        ? ` · DRR ${Math.round(directToReverbRatioDb(item.sendA, store.reverbInfo.decay))} dB`
        : "";
      html = `<b>${item.name}</b> · ${formatPan(item.pan)} · ${formatVolume(item.vol, store.settings.volUnit)} (L${lvl.lvl}) · Rev ${Math.round(item.sendA * 100)}%${drrNote}`;
    }
    this.showDragTooltip(html, sx, sy);
  }

  hideDragTooltip() {
    this.dragTooltipEl?.classList.add("hidden");
  }
}