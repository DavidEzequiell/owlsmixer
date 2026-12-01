import * as THREE from "three";
import { HALF_W, HALF_H, clamp, formatFreq } from "../engine/psychoacoustics.js";
import {
  GIBSON_EQ_STRIPS,
  EQ_X_SPAN,
  STRIP_H,
  eqGainToX,
  freqToEqY,
  stripCenterY,
  findBandsInStrip,
} from "../data/eqBands.js";
import { store } from "../store.js";
import { makeTextSprite } from "./TrackOrb.js";

const FILTER_SHORT = ["HP48", "HP12", "LS", "BELL", "NOTCH", "HS", "LP12", "LP48"];
const CURVE_POINTS = 48;

export class EqWindow3D {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    this.group.visible = false;
    this.scene.add(this.group);

    this.stripMeshes = [];
    this.barsGroup = new THREE.Group();
    this.ghostGroup = new THREE.Group();
    this.overlayGroup = new THREE.Group();
    this.nodesGroup = new THREE.Group();
    this.group.add(this.ghostGroup, this.overlayGroup, this.barsGroup, this.nodesGroup);

    // Geometrías compartidas para evitar crear/destruir buffers WebGL en cada frame de arrastre
    this._unitBoxGeo = new THREE.BoxGeometry(1, 1, 0.08);
    this._nodeSphereGeo = new THREE.SphereGeometry(0.16, 20, 16);

    // Curvas reutilizables para Espectro Live y Fantasma REF (cero alocaciones por frame)
    this._lastOverlayAt = 0;
    this._smoothDeltaX = new Float32Array(CURVE_POINTS);
    this._refLegendSprite = null;
    this._lastLegendText = "";

    this._initAudioOverlay();
    this.buildBackdrop();
    this.buildInteractiveStrips();

    store.on("audio-real-frame", () => {
      if (!this.group.visible) return;
      const now = performance.now();
      if (now - this._lastOverlayAt < 50) return;
      this._lastOverlayAt = now;
      this.updateAudioOverlay();
    });
    store.on("audio-real-state", () => {
      if (this.group.visible) this.updateAudioOverlay();
    });
    store.on("ref-profile-changed", () => {
      if (this.group.visible) this.updateAudioOverlay();
    });
  }

  _initAudioOverlay() {
    this._refPositions = new Float32Array(CURVE_POINTS * 3);
    this._refLineGeo = new THREE.BufferGeometry();
    this._refLineGeo.setAttribute("position", new THREE.BufferAttribute(this._refPositions, 3));
    this._refLineMat = new THREE.LineDashedMaterial({
      color: 0xf59e0b,
      dashSize: 0.16,
      gapSize: 0.1,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    this._refLine = new THREE.Line(this._refLineGeo, this._refLineMat);
    this._refLine.visible = false;
    this.overlayGroup.add(this._refLine);

    this._livePositions = new Float32Array(CURVE_POINTS * 3);
    this._liveLineGeo = new THREE.BufferGeometry();
    this._liveLineGeo.setAttribute("position", new THREE.BufferAttribute(this._livePositions, 3));
    this._liveLineMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });
    this._liveLine = new THREE.Line(this._liveLineGeo, this._liveLineMat);
    this._liveLine.visible = false;
    this.overlayGroup.add(this._liveLine);
  }

  _setOverlayLegend(text, color = "#fde68a") {
    if (!text) {
      if (this._refLegendSprite) this._refLegendSprite.visible = false;
      this._lastLegendText = "";
      return;
    }
    if (this._lastLegendText === text && this._refLegendSprite) {
      this._refLegendSprite.visible = true;
      return;
    }
    if (this._refLegendSprite) {
      this._refLegendSprite.material.map?.dispose();
      this._refLegendSprite.material.dispose();
      this.overlayGroup.remove(this._refLegendSprite);
    }
    this._lastLegendText = text;
    const sp = makeTextSprite(text, color, 17, true);
    sp.scale.set(2.9, 0.52, 1);
    sp.position.set(HALF_W - 1.55, HALF_H - 0.34, 0.24);
    this._refLegendSprite = sp;
    this.overlayGroup.add(sp);
  }

  updateAudioOverlay() {
    if (!this.group.visible) return;
    const ref = store.refProfile;
    const refPts = ref?.spectrumLog;
    const hasRef = Array.isArray(refPts) && refPts.length >= 2;
    const isLive = store.isAudioRealLive();
    const livePts = isLive ? store.audioReal.metrics?.spectrumLog : null;
    const hasLive = Array.isArray(livePts) && livePts.length >= 2;

    if (!hasRef && !hasLive) {
      this._refLine.visible = false;
      this._liveLine.visible = false;
      this._setOverlayLegend("");
      return;
    }

    const computeMeanDb = (pts) => {
      let acc = 0;
      let cnt = 0;
      for (let i = 4; i < pts.length - 4; i++) {
        if (pts[i].db > -80) {
          acc += pts[i].db;
          cnt += 1;
        }
      }
      return cnt > 0 ? acc / cnt : -36;
    };

    if (hasRef && hasLive) {
      // Modo comparativo directo:
      // Línea naranja (REF) muestra la forma tonal de referencia y la línea cian muestra Δ(Mezcla - REF) en dB sobre la grilla ±15 dB
      const refMean = computeMeanDb(refPts);
      const liveMean = computeMeanDb(livePts);
      const len = Math.min(CURVE_POINTS, refPts.length, livePts.length);

      for (let i = 0; i < len; i++) {
        const y = freqToEqY(refPts[i].freqHz);
        const refRelDb = clamp((refPts[i].db - refMean) * 0.45, -12, 12);
        this._refPositions[i * 3] = eqGainToX(refRelDb);
        this._refPositions[i * 3 + 1] = y;
        this._refPositions[i * 3 + 2] = -0.08;

        const deltaDb = clamp((livePts[i].db - liveMean) - (refPts[i].db - refMean), -14, 14);
        const targetX = eqGainToX(deltaDb);
        this._smoothDeltaX[i] = this._smoothDeltaX[i] * 0.65 + targetX * 0.35;
        this._livePositions[i * 3] = this._smoothDeltaX[i];
        this._livePositions[i * 3 + 1] = y;
        this._livePositions[i * 3 + 2] = -0.05;
      }

      this._refLineGeo.setDrawRange(0, len);
      this._refLineGeo.attributes.position.needsUpdate = true;
      this._refLine.computeLineDistances();
      this._refLine.visible = true;

      this._liveLineGeo.setDrawRange(0, len);
      this._liveLineGeo.attributes.position.needsUpdate = true;
      this._liveLine.visible = true;

      this._setOverlayLegend(`🎙 LIVE Δ vs REF (${ref.name})`, "#fde68a");
      return;
    }

    if (hasRef) {
      // Solo REF guardada: dibuja la silueta tonal fantasma de REF centrada en 0 dB
      const refMean = computeMeanDb(refPts);
      const len = Math.min(CURVE_POINTS, refPts.length);
      for (let i = 0; i < len; i++) {
        const y = freqToEqY(refPts[i].freqHz);
        const refRelDb = clamp((refPts[i].db - refMean) * 0.55, -13, 13);
        this._refPositions[i * 3] = eqGainToX(refRelDb);
        this._refPositions[i * 3 + 1] = y;
        this._refPositions[i * 3 + 2] = -0.06;
      }
      this._refLineGeo.setDrawRange(0, len);
      this._refLineGeo.attributes.position.needsUpdate = true;
      this._refLine.computeLineDistances();
      this._refLine.visible = true;
      this._liveLine.visible = false;
      this._setOverlayLegend(`--- REF: ${ref.name}`, "#fde68a");
      return;
    }

    // Solo Audio Real LIVE (sin REF): muestra balance tonal en vivo alrededor del promedio
    const liveMean = computeMeanDb(livePts);
    const len = Math.min(CURVE_POINTS, livePts.length);
    for (let i = 0; i < len; i++) {
      const y = freqToEqY(livePts[i].freqHz);
      const relDb = clamp((livePts[i].db - liveMean) * 0.55, -13, 13);
      const targetX = eqGainToX(relDb);
      this._smoothDeltaX[i] = this._smoothDeltaX[i] * 0.65 + targetX * 0.35;
      this._livePositions[i * 3] = this._smoothDeltaX[i];
      this._livePositions[i * 3 + 1] = y;
      this._livePositions[i * 3 + 2] = -0.05;
    }
    this._liveLineGeo.setDrawRange(0, len);
    this._liveLineGeo.attributes.position.needsUpdate = true;
    this._liveLine.visible = true;
    this._refLine.visible = false;
    this._setOverlayLegend("🎙 Espectro LIVE", "#7dd3fc");
  }

  buildBackdrop() {
    const canvas = document.createElement("canvas");
    canvas.width = 1280;
    canvas.height = 768;
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = "rgba(8, 12, 22, 0.88)";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const rowH = canvas.height / GIBSON_EQ_STRIPS.length;

    // De arriba hacia abajo en canvas (6 -> 0)
    for (let i = 0; i < GIBSON_EQ_STRIPS.length; i++) {
      const strip = GIBSON_EQ_STRIPS[GIBSON_EQ_STRIPS.length - 1 - i];
      const y = i * rowH;

      ctx.fillStyle = i % 2 === 0 ? "rgba(255, 255, 255, 0.035)" : "rgba(15, 23, 42, 0.25)";
      ctx.fillRect(0, y, canvas.width, rowH);

      // Acento de color al borde izquierdo
      ctx.fillStyle = strip.color;
      ctx.fillRect(0, y + 4, 8, rowH - 8);

      // Línea divisoria horizontal
      ctx.strokeStyle = "rgba(148, 163, 184, 0.25)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(canvas.width, y);
      ctx.stroke();

      // Etiqueta de frecuencia (Izquierda) y sub-banda (Derecha)
      ctx.fillStyle = "rgba(241, 245, 249, 0.86)";
      ctx.font = "700 26px ui-sans-serif, system-ui, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(strip.label, 24, y + rowH * 0.5);

      ctx.fillStyle = "rgba(148, 163, 184, 0.52)";
      ctx.font = "600 18px ui-sans-serif, system-ui, sans-serif";
      ctx.textAlign = "right";
      ctx.fillText(strip.sub.toUpperCase(), canvas.width - 22, y + rowH * 0.5);
    }

    // Marcas de dB verticales (-15, -10, -5, 0, +5, +10, +15)
    const cx = canvas.width / 2;
    const spanPx = (EQ_X_SPAN / HALF_W) * (canvas.width / 2);
    [-15, -10, -5, 0, 5, 10, 15].forEach((db) => {
      const x = cx + (db / 15) * spanPx;
      ctx.strokeStyle = db === 0 ? "rgba(96, 165, 250, 0.8)" : "rgba(148, 163, 184, 0.16)";
      ctx.lineWidth = db === 0 ? 3 : 1.5;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, canvas.height);
      ctx.stroke();

      ctx.fillStyle = db === 0 ? "#93c5fd" : db < 0 ? "rgba(248, 113, 113, 0.72)" : "rgba(74, 222, 128, 0.72)";
      ctx.font = "700 18px ui-sans-serif, system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(db === 0 ? "0 dB" : `${db > 0 ? "+" : ""}${db}`, x, 20);
    });

    // Encabezados Cut / Boost
    ctx.font = "800 20px ui-sans-serif, system-ui, sans-serif";
    ctx.fillStyle = "rgba(248, 113, 113, 0.65)";
    ctx.textAlign = "left";
    ctx.fillText("◀ CUT (-)", 240, 22);
    ctx.fillStyle = "rgba(74, 222, 128, 0.65)";
    ctx.textAlign = "right";
    ctx.fillText("(+) BOOST ▶", canvas.width - 240, 22);

    const tex = new THREE.CanvasTexture(canvas);
    const bgPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(HALF_W * 2, HALF_H * 2),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false })
    );
    bgPlane.position.z = -0.35;
    this.group.add(bgPlane);
  }

  buildInteractiveStrips() {
    const geo = new THREE.PlaneGeometry(HALF_W * 2, STRIP_H * 0.94);
    for (let i = 0; i < GIBSON_EQ_STRIPS.length; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(GIBSON_EQ_STRIPS[i].color),
        transparent: true,
        opacity: 0.0,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(0, stripCenterY(i), 0.02);
      mesh.userData.eqStripIndex = i;
      this.group.add(mesh);
      this.stripMeshes.push(mesh);
    }
  }

  setHoveredStrip(idx) {
    this.stripMeshes.forEach((m, i) => {
      m.material.opacity = i === idx ? 0.11 : 0.0;
    });
  }

  clearGroup(grp) {
    while (grp.children.length > 0) {
      const c = grp.children[0];
      // Nunca disponer las geometrías compartidas (_unitBoxGeo / _nodeSphereGeo)
      if (c.geometry && c.geometry !== this._unitBoxGeo && c.geometry !== this._nodeSphereGeo) {
        c.geometry.dispose();
      }
      c.material?.map?.dispose();
      c.material?.dispose();
      grp.remove(c);
    }
  }

  clearDynamic() {
    this.clearGroup(this.barsGroup);
    this.clearGroup(this.ghostGroup);
    this.clearGroup(this.nodesGroup);
    this._refLine.visible = false;
    this._liveLine.visible = false;
    this._setOverlayLegend("");
    this.setHoveredStrip(-1);
  }

  drawGainBar(targetGroup, stripIdx, gainDb, colorHex, opacity, zPos, barScaleY = 0.56) {
    if (Math.abs(gainDb) < 0.1) return;
    const xEnd = eqGainToX(gainDb);
    const width = Math.max(0.06, Math.abs(xEnd));
    const mesh = new THREE.Mesh(
      this._unitBoxGeo,
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(colorHex),
        transparent: true,
        opacity,
      })
    );
    mesh.scale.set(width, STRIP_H * barScaleY, 1);
    mesh.position.set(xEnd / 2, stripCenterY(stripIdx), zPos);
    targetGroup.add(mesh);
  }

  sync() {
    if (!this.group.visible) return;
    this.clearGroup(this.barsGroup);
    this.clearGroup(this.ghostGroup);
    this.clearGroup(this.nodesGroup);
    this.updateAudioOverlay();

    const sel = store.getSelectedTracks();
    const item = sel[0];
    if (!item || !item.eq?.bound) return;

    const bandLimit = item._ableton?.eqBinding?.bands?.length || item.eq.bands.length;
    const activeBands = item.eq.bands.slice(0, bandLimit);

    // 1. Fantasmas de pistas en colisión ("Solar Eclipse" espectral)
    const collisions = store.mixAnalysis?.collisions || [];
    const rivalIds = new Set();
    collisions.forEach((c) => {
      if (c.a.id === item.id) rivalIds.add(c.b.id);
      if (c.b.id === item.id) rivalIds.add(c.a.id);
    });

    rivalIds.forEach((rid) => {
      const rival = store.getTrackById(rid);
      if (!rival || !rival.eq?.bound) return;
      const rLimit = rival._ableton?.eqBinding?.bands?.length || rival.eq.bands.length;
      const rivalBands = rival.eq.bands.slice(0, rLimit);
      for (let i = 0; i < GIBSON_EQ_STRIPS.length; i++) {
        const hits = findBandsInStrip(rivalBands, i);
        hits.forEach(({ band }) => {
          this.drawGainBar(this.ghostGroup, i, band.gainDb, rival.colorHex, 0.28, -0.18, 0.72);
        });
      }
    });

    // 2. Barras por cada una de las 7 franjas de la pista seleccionada
    for (let i = 0; i < GIBSON_EQ_STRIPS.length; i++) {
      const hits = findBandsInStrip(activeBands, i);
      hits.forEach(({ band }) => {
        const barCol = band.gainDb >= 0 ? "#22c55e" : "#ef4444";
        this.drawGainBar(this.barsGroup, i, band.gainDb, barCol, 0.65, 0.06, 0.48);
      });
    }

    // 3. Nodos reales de las bandas activas del EQ (con anti-solapamiento de etiquetas)
    const placedLabels = [];
    activeBands.forEach((b) => {
      if (!b.on) return;
      const isCutFilter = b.type <= 1 || b.type >= 6 || b.type === 4;
      const x = isCutFilter ? 0 : eqGainToX(b.gainDb);
      const y = freqToEqY(b.freqHz);

      const nodeCol = isCutFilter ? "#f59e0b" : b.gainDb >= 0 ? "#4ade80" : "#f87171";
      const sphere = new THREE.Mesh(
        this._nodeSphereGeo,
        new THREE.MeshStandardMaterial({
          color: new THREE.Color(nodeCol),
          emissive: new THREE.Color(nodeCol),
          emissiveIntensity: 0.45,
          roughness: 0.25,
        })
      );
      sphere.position.set(x, y, 0.22);
      this.nodesGroup.add(sphere);

      const fName = FILTER_SHORT[b.type] || "EQ";
      const valText = isCutFilter
        ? `[${b.bandNum}] ${fName} ${formatFreq(b.freqHz)}`
        : `[${b.bandNum}] ${formatFreq(b.freqHz)} (${b.gainDb > 0 ? "+" : ""}${b.gainDb.toFixed(1)}dB)`;

      const lbl = makeTextSprite(valText, "#ffffff", 18, true);
      lbl.scale.set(2.35, 0.56, 1);

      const lx = clamp(x + (x >= 0 ? 0.95 : -0.95), -HALF_W + 1.15, HALF_W - 1.15);
      let ly = clamp(y + 0.18, -HALF_H + 0.35, HALF_H - 0.35);
      for (const prev of placedLabels) {
        if (Math.abs(prev.x - lx) < 2.0 && Math.abs(prev.y - ly) < 0.42) {
          ly = clamp(ly + (ly <= prev.y ? -0.44 : 0.44), -HALF_H + 0.35, HALF_H - 0.35);
        }
      }
      placedLabels.push({ x: lx, y: ly });
      lbl.position.set(lx, ly, 0.28);
      this.nodesGroup.add(lbl);
    });
  }

  getPickableStrips() {
    return this.group.visible ? this.stripMeshes : [];
  }
}