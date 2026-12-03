import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { SKINS } from "../data/skins.js";
import { store, HALF_W, HALF_H, HALF_D } from "../store.js";
import { TrackOrb, makeTextSprite, disposeUnusedOrbGeometryPools } from "./TrackOrb.js";
import { EqWindow3D } from "./EqWindow3D.js";

const CAM_VIEWS = {
  iso:   { pos: [0, 4.4, 13.8], target: [0, -0.1, 0] },
  front: { pos: [0, 0, 14.8],   target: [0, 0, 0] },
  top:   { pos: [0, 15.8, 0.1], target: [0, 0, 0] },
};

export const GRAPHICS_QUALITY_PRESETS = {
  performance: {
    label: "Rendimiento (30 FPS · Ligero)",
    maxDpr: 1,
    targetFps: 30,
    fog: false,
    backLight: false,
    rimLight: false,
    toneMapping: false,
    anisotropy: 1,
  },
  balanced: {
    label: "Balanceado (60 FPS · Recomendado)",
    maxDpr: 1.5,
    targetFps: 60,
    fog: true,
    backLight: true,
    rimLight: false,
    toneMapping: false,
    anisotropy: 4,
  },
  ultra: {
    label: "Studio Ultra (60 FPS · Alta definición)",
    maxDpr: 2,
    targetFps: 60,
    fog: true,
    backLight: true,
    rimLight: true,
    toneMapping: true,
    anisotropy: 16,
  },
};

export class Stage3D {
  constructor(viewportEl) {
    this.viewportEl = viewportEl;
    this.orbs = new Map();
    this.virtualMacroOrbs = new Map();
    this.stageTextures = [];
    this._activeQuality = null;
    this._frameIntervalMs = 0;
    this._lastFrameTime = 0;

    const skin = SKINS[store.settings.skin] || SKINS.gibson_dark;
    this._skinFogDensity = skin.scene.fogDensity;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(skin.scene.bg);
    this.scene.fog = new THREE.FogExp2(skin.scene.bg, skin.scene.fogDensity);

    this.camera = new THREE.PerspectiveCamera(48, viewportEl.clientWidth / viewportEl.clientHeight, 0.1, 100);
    this.camera.position.set(...CAM_VIEWS.iso.pos);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setSize(viewportEl.clientWidth, viewportEl.clientHeight);
    viewportEl.appendChild(this.renderer.domElement);

    this.onLiveMixTick = null;
    this.lastLiveAnalysis = 0;

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.target.set(...CAM_VIEWS.iso.target);

    this.ambientLight = new THREE.AmbientLight(0xffffff, 0.72);
    this.scene.add(this.ambientLight);

    this.dirLight = new THREE.DirectionalLight(0xffffff, 1.1);
    this.dirLight.position.set(6, 12, 10);
    this.scene.add(this.dirLight);

    this.backLight = new THREE.PointLight(skin.scene.accentLight, 0.85, 34);
    this.backLight.position.set(0, 2, -7);
    this.scene.add(this.backLight);

    // Luz de relleno de estudio (solo activa en Studio Ultra)
    this.rimLight = new THREE.HemisphereLight(0xc7dcff, 0x1e293b, 0.42);
    this.rimLight.visible = false;
    this.scene.add(this.rimLight);

    this.stageRefs = {};
    this.buildStage(skin.scene);
    this.buildRetro90sSkyRoom();
    this.buildClusterVisuals(skin.scene);

    this.savedMixCam = null;
    this._camAnim = null;
    this.controls.addEventListener("start", () => {
      this._camAnim = null;
    });
    this.eqWindow = new EqWindow3D(this.scene);

    // Dirty flags para coalescing de escena y render on-demand sin duplicados
    this._dirtyAllOrbs = true;
    this._dirtyMacro = false;
    this._dirtyCluster = true;
    this._dirtyEq = false;
    this._dirtyOrbIds = new Set();
    this._needsRender = true;
    this._renderUntil = performance.now() + 800;

    this.applyQuality(store.settings.graphicsQuality || "balanced");

    store.on("stage-needs-render", () => this.requestRender(250));
    store.on("audio-real-frame", () => {
      if (store.viewMode === "eq") this.requestRender(160);
    });

    window.addEventListener("resize", () => this.resize());
    this.startLoop();
  }

  requestRender(graceMs = 300) {
    this._needsRender = true;
    const target = performance.now() + graceMs;
    if (target > this._renderUntil) this._renderUntil = target;
  }

  applyQualityIfNeeded(qualityKey = "balanced") {
    const key = GRAPHICS_QUALITY_PRESETS[qualityKey] ? qualityKey : "balanced";
    if (key !== this._activeQuality) this.applyQuality(key);
  }

  markDirty({ allOrbs = false, macro = false, cluster = false, eq = false, orbId = null } = {}) {
    if (allOrbs) this._dirtyAllOrbs = true;
    if (macro) this._dirtyMacro = true;
    if (cluster) this._dirtyCluster = true;
    if (eq) this._dirtyEq = true;
    if (orbId !== null && orbId !== undefined) this._dirtyOrbIds.add(String(orbId));
    this.requestRender(350);
  }

  flushDirty() {
    if (this._dirtyAllOrbs) {
      this._dirtyAllOrbs = false;
      this._dirtyMacro = false;
      this._dirtyOrbIds.clear();
      this.syncMacroSceneState();
      const anySolo = store.tracks.some((t) => t.solo);
      this._forEachOrb((orb) => orb.sync(this.camera, anySolo));
      this._dirtyCluster = true;
      if (store.viewMode === "eq") this._dirtyEq = true;
    } else {
      if (this._dirtyMacro) {
        this._dirtyMacro = false;
        this.syncMacroSceneState();
      }
      if (this._dirtyOrbIds.size > 0) {
        const anySolo = store.tracks.some((t) => t.solo);
        for (const id of this._dirtyOrbIds) {
          const orb = this.orbs.get(id) || this.virtualMacroOrbs.get(id);
          if (orb) orb.sync(this.camera, anySolo);
        }
        this._dirtyOrbIds.clear();
        if (store.viewMode === "macro") {
          this.virtualMacroOrbs.forEach((vOrb) => vOrb.sync(this.camera, anySolo));
        }
      }
    }

    if (this._dirtyCluster) {
      this._dirtyCluster = false;
      this.updateCluster();
    }
    if (this._dirtyEq) {
      this._dirtyEq = false;
      if (store.viewMode === "eq") this.eqWindow.sync();
    }
  }

  applyQuality(qualityKey = "balanced") {
    const key = GRAPHICS_QUALITY_PRESETS[qualityKey] ? qualityKey : "balanced";
    const preset = GRAPHICS_QUALITY_PRESETS[key];
    this._activeQuality = key;
    this._frameIntervalMs = preset.targetFps < 50 ? 1000 / preset.targetFps : 0;

    const dpr = Math.min(window.devicePixelRatio || 1, preset.maxDpr);
    this.renderer.setPixelRatio(dpr);
    this.renderer.toneMapping = preset.toneMapping ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
    this.renderer.toneMappingExposure = preset.toneMapping ? 1.08 : 1.0;

    this.backLight.visible = preset.backLight;
    this.rimLight.visible = preset.rimLight;
    this.ambientLight.intensity = preset.rimLight ? 0.56 : 0.72;
    this.scene.fog.density = preset.fog ? this._skinFogDensity : 0;

    const maxAniso = this.renderer.capabilities.getMaxAnisotropy?.() || 1;
    const targetAniso = Math.min(preset.anisotropy, maxAniso);
    for (const tex of this.stageTextures) {
      if (tex.anisotropy !== targetAniso) {
        tex.anisotropy = targetAniso;
        tex.needsUpdate = true;
      }
    }

    this._forEachOrb((orb) => orb.applyQuality(key));
    disposeUnusedOrbGeometryPools(key);
    this.resize();
  }
  _forEachOrb(fn) {
    this.orbs.forEach(fn);
    this.virtualMacroOrbs.forEach(fn);
  }

  // Genera textura procedural de nubes 90s estilo Silicon Graphics / The Art of Mixing
  createCloudsTexture(withYellowHorizon = false) {
    const canvas = document.createElement("canvas");
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext("2d");

    const grad = ctx.createLinearGradient(0, 0, 0, 512);
    if (withYellowHorizon) {
      grad.addColorStop(0.0, "#4ea5df");
      grad.addColorStop(0.55, "#8fd0f5");
      grad.addColorStop(0.84, "#dff4e8");
      grad.addColorStop(1.0, "#fff2a8");
    } else {
      grad.addColorStop(0.0, "#4ca1dc");
      grad.addColorStop(0.6, "#87c9f0");
      grad.addColorStop(1.0, "#c8eafb");
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 512);

    let seed = withYellowHorizon ? 42 : 17;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    for (let c = 0; c < 18; c++) {
      const cx = rand() * 512;
      const cy = rand() * (withYellowHorizon ? 330 : 440);
      const puffs = 4 + Math.floor(rand() * 5);
      for (let p = 0; p < puffs; p++) {
        const px = cx + (rand() - 0.5) * 110;
        const py = cy + (rand() - 0.5) * 40;
        const r = 28 + rand() * 48;
        const cg = ctx.createRadialGradient(px, py - r * 0.2, 4, px, py, r);
        cg.addColorStop(0, "rgba(255, 255, 255, 0.72)");
        cg.addColorStop(0.6, "rgba(240, 249, 255, 0.35)");
        cg.addColorStop(1, "rgba(255, 255, 255, 0)");
        ctx.fillStyle = cg;
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    this.stageTextures.push(tex);
    return tex;
  }

  // Cuarto clásico 1997 (Paredes con nubes, cielo arriba, horizonte amarillo atrás, piso azul)
  buildRetro90sSkyRoom() {
    const group = new THREE.Group();
    const sideTex = this.createCloudsTexture(false);
    const backTex = this.createCloudsTexture(true);

    const sideMat = new THREE.MeshBasicMaterial({ map: sideTex, side: THREE.FrontSide, transparent: true, opacity: 0.92 });
    const backMat = new THREE.MeshBasicMaterial({ map: backTex, side: THREE.FrontSide });

    const backWall = new THREE.Mesh(new THREE.PlaneGeometry(HALF_W * 2, HALF_H * 2), backMat);
    backWall.position.set(0, 0, -HALF_D - 0.03);
    group.add(backWall);

    const leftWall = new THREE.Mesh(new THREE.PlaneGeometry(HALF_D * 2, HALF_H * 2), sideMat);
    leftWall.rotation.y = Math.PI / 2;
    leftWall.position.set(-HALF_W - 0.02, 0, 0);
    group.add(leftWall);

    const rightWall = new THREE.Mesh(new THREE.PlaneGeometry(HALF_D * 2, HALF_H * 2), sideMat);
    rightWall.rotation.y = -Math.PI / 2;
    rightWall.position.set(HALF_W + 0.02, 0, 0);
    group.add(rightWall);

    const ceiling = new THREE.Mesh(new THREE.PlaneGeometry(HALF_W * 2, HALF_D * 2), sideMat);
    ceiling.rotation.x = Math.PI / 2;
    ceiling.position.set(0, HALF_H + 0.02, 0);
    group.add(ceiling);

    const fCanvas = document.createElement("canvas");
    fCanvas.width = 512;
    fCanvas.height = 512;
    const fctx = fCanvas.getContext("2d");
    const fGrad = fctx.createLinearGradient(0, 0, 0, 512);
    fGrad.addColorStop(0, "#7ea7e8");
    fGrad.addColorStop(0.5, "#4667bd");
    fGrad.addColorStop(1, "#2f4799");
    fctx.fillStyle = fGrad;
    fctx.fillRect(0, 0, 512, 512);

    const floorTex = new THREE.CanvasTexture(fCanvas);
    this.stageTextures.push(floorTex);
    const floorBase = new THREE.Mesh(
      new THREE.PlaneGeometry(HALF_W * 2, HALF_D * 2),
      new THREE.MeshBasicMaterial({ map: floorTex, side: THREE.FrontSide })
    );
    floorBase.rotation.x = -Math.PI / 2;
    floorBase.position.y = -HALF_H - 0.015;
    group.add(floorBase);

    group.visible = false;
    this.scene.add(group);
    this.stageRefs.retroRoom = group;
  }

  buildFloorLevelsOverlay() {
    const canvas = document.createElement("canvas");
    canvas.width = 1024;
    canvas.height = 1024;
    const ctx = canvas.getContext("2d");

    const levels = [
      "VOL LVL 6 (-36 a -29 dB) · Subliminal / Whispers",
      "VOL LVL 5 (-29 a -22 dB) · Distant FX / Fondo",
      "VOL LVL 4 (-22 a -15 dB) · Pads / Camas / Alt Vox",
      "VOL LVL 3 (-15 a -8 dB) · Base Rítmica / Rock Vox",
      "VOL LVL 2 (-8 a -1 dB) · Lead Vocals / Solos",
      "VOL LVL 1 (-1 a +6 dB) · Frente Extremo / 808",
    ];
    const rowH = canvas.height / 6;

    levels.forEach((txt, idx) => {
      const y = idx * rowH;
      ctx.fillStyle = idx % 2 === 0 ? "rgba(255, 255, 255, 0.05)" : "rgba(15, 23, 42, 0.04)";
      ctx.fillRect(0, y, canvas.width, rowH);
      ctx.strokeStyle = "rgba(226, 232, 240, 0.28)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(canvas.width, y);
      ctx.stroke();

      ctx.fillStyle = "rgba(241, 245, 249, 0.65)";
      ctx.font = "700 28px ui-sans-serif, system-ui, sans-serif";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText(txt, canvas.width - 28, y + rowH * 0.52);
    });

    const tex = new THREE.CanvasTexture(canvas);
    this.stageTextures.push(tex);
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(HALF_W * 2, HALF_D * 2),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false })
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = -HALF_H + 0.008;
    this.scene.add(mesh);
    return mesh;
  }

  buildFreqBandsOverlay() {
    const canvas = document.createElement("canvas");
    canvas.width = 1024;
    canvas.height = 640;
    const ctx = canvas.getContext("2d");

    const bands = [
      { label: "HI-HIGHS  > 8,000 Hz",   color: "rgba(250, 204, 21, 0.08)" },
      { label: "HIGHS  5,000 – 8,000 Hz", color: "rgba(74, 222, 128, 0.07)" },
      { label: "MIDRANGE  800 – 5,000 Hz", color: "rgba(56, 189, 248, 0.07)" },
      { label: "LOW MIDS (Oohzone)  100 – 800 Hz", color: "rgba(168, 85, 247, 0.07)" },
      { label: "BASS  40 – 100 Hz",       color: "rgba(244, 63, 94, 0.08)" },
      { label: "LOW BASS  < 40 Hz",       color: "rgba(239, 68, 68, 0.10)" },
    ];
    const rowH = canvas.height / bands.length;

    bands.forEach((b, idx) => {
      const y = idx * rowH;
      ctx.fillStyle = b.color;
      ctx.fillRect(0, y, canvas.width, rowH);
      ctx.strokeStyle = "rgba(148, 163, 184, 0.22)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(canvas.width, y);
      ctx.stroke();

      ctx.fillStyle = "rgba(241, 245, 249, 0.68)";
      ctx.font = "700 22px ui-sans-serif, system-ui, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(b.label, 22, y + rowH * 0.52);
    });

    const tex = new THREE.CanvasTexture(canvas);
    this.stageTextures.push(tex);
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(HALF_W * 2, HALF_H * 2),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false })
    );
    mesh.position.z = -HALF_D + 0.01;
    this.scene.add(mesh);
    return mesh;
  }

  rebuildGrids(s) {
    const disposeHelper = (obj) => {
      if (!obj) return;
      this.scene.remove(obj);
      obj.geometry?.dispose();
      if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
      else obj.material?.dispose();
    };
    disposeHelper(this.stageRefs.floorGrid);
    disposeHelper(this.stageRefs.backGrid);

    const floorGrid = new THREE.GridHelper(HALF_W * 2, 10, s.floorMain, s.floorSub);
    floorGrid.scale.z = HALF_D / HALF_W;
    floorGrid.position.y = -HALF_H;
    this.scene.add(floorGrid);
    this.stageRefs.floorGrid = floorGrid;

    const backGrid = new THREE.GridHelper(HALF_W * 2, 10, s.backMain, s.backSub);
    backGrid.rotation.x = Math.PI / 2;
    backGrid.scale.z = HALF_H / HALF_W;
    backGrid.position.z = -HALF_D;
    this.scene.add(backGrid);
    this.stageRefs.backGrid = backGrid;
  }

  buildStage(s) {
    const boxGeo = new THREE.BoxGeometry(HALF_W * 2, HALF_H * 2, HALF_D * 2);
    this.stageRefs.boxLinesMat = new THREE.LineBasicMaterial({ color: s.boxLines, transparent: true, opacity: 0.75 });
    this.scene.add(new THREE.LineSegments(new THREE.EdgesGeometry(boxGeo), this.stageRefs.boxLinesMat));
    boxGeo.dispose();

    this.rebuildGrids(s);
    this.stageRefs.floorLevels = this.buildFloorLevelsOverlay();
    this.stageRefs.freqBands = this.buildFreqBandsOverlay();

    const centerGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, -HALF_H, HALF_D),
      new THREE.Vector3(0, -HALF_H, -HALF_D),
    ]);
    this.stageRefs.centerLineMat = new THREE.LineBasicMaterial({ color: s.centerLine, opacity: 0.5, transparent: true });
    this.stageRefs.centerLine = new THREE.Line(centerGeo, this.stageRefs.centerLineMat);
    this.scene.add(this.stageRefs.centerLine);

    this.stageRefs.spkCabMat = new THREE.MeshStandardMaterial({ color: s.spkCab, roughness: 0.55, metalness: 0.25 });
    this.stageRefs.spkConeMat = new THREE.MeshStandardMaterial({ color: s.spkCone, roughness: 0.4 });
    this.stageRefs.spkRimMat = new THREE.MeshBasicMaterial({ color: s.spkRim });

    const spkBoxGeo = new THREE.BoxGeometry(1.1, 2.2, 0.9);
    const wooferGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.08, 24);
    const tweeterGeo = new THREE.CylinderGeometry(0.18, 0.18, 0.08, 24);

    [-HALF_W - 0.85, HALF_W + 0.85].forEach((xPos, idx) => {
      const grp = new THREE.Group();
      grp.add(new THREE.Mesh(spkBoxGeo, this.stageRefs.spkCabMat));

      const woofer = new THREE.Mesh(wooferGeo, this.stageRefs.spkConeMat);
      woofer.rotation.x = Math.PI / 2;
      woofer.position.set(0, -0.38, 0.45);
      grp.add(woofer);

      const tweeter = new THREE.Mesh(tweeterGeo, this.stageRefs.spkRimMat);
      tweeter.rotation.x = Math.PI / 2;
      tweeter.position.set(0, 0.48, 0.45);
      grp.add(tweeter);

      grp.position.set(xPos, 1.35, HALF_D + 0.15);
      grp.rotation.y = idx === 0 ? 0.22 : -0.22;
      this.scene.add(grp);
    });

    const addAxisLabel = (txt, pos, col) => {
      const spr = makeTextSprite(txt, col, 22, false);
      spr.position.copy(pos);
      this.scene.add(spr);
    };
    addAxisLabel("LEFT", new THREE.Vector3(-HALF_W - 0.8, 2.8, HALF_D + 0.15), "#93c5fd");
    addAxisLabel("RIGHT", new THREE.Vector3(HALF_W + 0.8, 2.8, HALF_D + 0.15), "#93c5fd");
  }

  buildClusterVisuals(s) {
    this._clusterMaxTracks = 64;
    this._clusterBuf = new Float32Array(this._clusterMaxTracks * 2 * 3);
    const clusterGeo = new THREE.BufferGeometry();
    clusterGeo.setAttribute("position", new THREE.BufferAttribute(this._clusterBuf, 3));
    clusterGeo.setDrawRange(0, 0);
    this.clusterLineMat = new THREE.LineBasicMaterial({ color: s.clusterLine, transparent: true, opacity: 0.72 });
    this.clusterLines = new THREE.LineSegments(clusterGeo, this.clusterLineMat);
    this.clusterLines.frustumCulled = false;
    this.clusterLines.visible = false;
    this.scene.add(this.clusterLines);

    this.centroidMarker = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.18, 0),
      new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true })
    );
    this.centroidMarker.visible = false;
    this.scene.add(this.centroidMarker);

    // Detector visual de colisiones / enmascaramiento (buffers y geometría reutilizados Zero-GC)
    this._colMaxPairs = 16;
    this._colBuf = new Float32Array(this._colMaxPairs * 2 * 3);
    const colGeo = new THREE.BufferGeometry();
    colGeo.setAttribute("position", new THREE.BufferAttribute(this._colBuf, 3));
    colGeo.setDrawRange(0, 0);
    this.collisionLineMat = new THREE.LineBasicMaterial({ color: 0xff4d4d, transparent: true, opacity: 0.85 });
    this.collisionLines = new THREE.LineSegments(colGeo, this.collisionLineMat);
    this.collisionLines.frustumCulled = false;
    this.collisionLines.visible = false;
    this.scene.add(this.collisionLines);

    this._colMarkerGeo = new THREE.OctahedronGeometry(1, 0);
    this._colMatMud = new THREE.MeshBasicMaterial({ color: 0xef4444, wireframe: true, transparent: true, opacity: 0.9 });
    this._colMatWarn = new THREE.MeshBasicMaterial({ color: 0xf59e0b, wireframe: true, transparent: true, opacity: 0.9 });

    this.collisionMarkers = new THREE.Group();
    this.scene.add(this.collisionMarkers);
  }

  applySkin(skinKey) {
    const skin = SKINS[skinKey];
    if (!skin) return;

    document.body.dataset.skin = skinKey;
    Object.entries(skin.ui).forEach(([k, v]) => document.documentElement.style.setProperty(k, v));

    const s = skin.scene;
    const preset = GRAPHICS_QUALITY_PRESETS[this._activeQuality] || GRAPHICS_QUALITY_PRESETS.balanced;
    this._skinFogDensity = s.fogDensity;

    this.scene.background.setHex(s.bg);
    this.scene.fog.color.setHex(s.bg);
    this.scene.fog.density = preset.fog ? s.fogDensity : 0;
    this.backLight.color.setHex(s.accentLight);
    this.stageRefs.boxLinesMat.color.setHex(s.boxLines);
    this.stageRefs.centerLineMat.color.setHex(s.centerLine);
    this.stageRefs.spkCabMat.color.setHex(s.spkCab);
    this.stageRefs.spkConeMat.color.setHex(s.spkCone);
    this.stageRefs.spkRimMat.color.setHex(s.spkRim);
    this.clusterLineMat.color.setHex(s.clusterLine);
    this.stageRefs.retroRoom.visible = Boolean(s.skyClouds);
    this.rebuildGrids(s);

    this._forEachOrb((orb) => orb.applySkin(s));
    this.requestRender(300);
  }

  applyStageSettings() {
    const isSpatial = store.viewMode === "mix" || store.viewMode === "macro";
    this.stageRefs.floorLevels.visible = isSpatial && store.settings.showVolLevels;
    this.stageRefs.freqBands.visible = isSpatial && store.settings.showFreqBands;
    if (this.stageRefs.centerLine) this.stageRefs.centerLine.visible = isSpatial;
    this.updateAllOrbs();
  }

  applyViewMode(mode) {
    const isEq = mode === "eq";
    const wasEq = this.eqWindow.group.visible;
    this.eqWindow.group.visible = isEq;

    if (isEq) {
      if (!wasEq) {
        this.savedMixCam = {
          pos: this.camera.position.clone(),
          target: this.controls.target.clone(),
        };
      }
      this.camera.position.set(0, 0, 12.6);
      this.controls.target.set(0, 0, 0);
      this.controls.enableRotate = false;
      this.controls.update();
    } else {
      this.eqWindow.clearDynamic();
      this.controls.enableRotate = true;
      if (wasEq && this.savedMixCam) {
        this.camera.position.copy(this.savedMixCam.pos);
        this.controls.target.copy(this.savedMixCam.target);
        this.controls.update();
      }
    }

    this.applyStageSettings();
    this.updateCollisions(store.mixAnalysis?.collisions || []);
    if (isEq) this.eqWindow.sync();
  }

  rebuildOrbs() {
    this.orbs.forEach((orb) => {
      this.scene.remove(orb.group);
      orb.dispose();
    });
    this.orbs.clear();

    this.virtualMacroOrbs.forEach((orb) => {
      this.scene.remove(orb.group);
      orb.dispose();
    });
    this.virtualMacroOrbs.clear();

    const skinScene = (SKINS[store.settings.skin] || SKINS.gibson_dark).scene;
    const qualityKey = this._activeQuality || store.settings.graphicsQuality || "balanced";
    store.tracks.forEach((item) => {
      const orb = new TrackOrb(item, skinScene, qualityKey);
      this.scene.add(orb.group);
      this.orbs.set(item.id, orb);
    });
    this.updateAllOrbs();
  }

  syncMacroSceneState() {
    if (store.viewMode !== "macro") {
      this.orbs.forEach((orb) => orb.setMacroState(null));
      this.virtualMacroOrbs.forEach((orb) => {
        orb.setMacroState({ visible: false, isGhost: false, isMacro: true, childCount: 0 });
      });
      return;
    }

    const { nodes, looseTracks } = store.getMacroNodes();
    const vgNodes = nodes.filter((n) => n.kind === "vgroup");
    const activeVgIds = new Set(vgNodes.map((n) => n.macroId));

    // Limpiar Macro-esferas virtuales eliminadas
    for (const [macroId, vOrb] of this.virtualMacroOrbs.entries()) {
      if (!activeVgIds.has(macroId)) {
        this.scene.remove(vOrb.group);
        vOrb.dispose();
        this.virtualMacroOrbs.delete(macroId);
      }
    }

    const skinScene = (SKINS[store.settings.skin] || SKINS.gibson_dark).scene;
    const qualityKey = this._activeQuality || store.settings.graphicsQuality || "balanced";

    // Sincronizar o crear Macro-esferas de Grupos Virtuales
    for (const node of vgNodes) {
      let vOrb = this.virtualMacroOrbs.get(node.macroId);
      if (!vOrb) {
        const virtualItem = {
          id: node.macroId,
          macroId: node.macroId,
          vGroupId: node.id,
          isMacroNode: true,
          isVirtualMacro: true,
          isGroup: false,
          isReference: false,
          name: node.name,
          colorHex: node.colorHex,
          role: node.role,
          pan: node.pan,
          vol: node.vol,
          sendA: node.sendA,
          y: node.y,
          shape: "sphere",
          sizeScale: node.sizeScale,
          meter: node.meter,
          smoothMeter: node.meter,
          crestScale: 1.0,
          mute: node.mute,
          solo: node.solo,
          locked: node.locked,
          hidden: false,
          childCount: node.activeChildCount,
          childTracks: node.childTracks,
        };
        vOrb = new TrackOrb(virtualItem, skinScene, qualityKey);
        this.scene.add(vOrb.group);
        this.virtualMacroOrbs.set(node.macroId, vOrb);
      } else {
        const it = vOrb.item;
        const colorChanged = it.colorHex !== node.colorHex;
        it.name = node.name;
        it.colorHex = node.colorHex;
        it.role = node.role;
        it.pan = node.pan;
        it.vol = node.vol;
        it.sendA = node.sendA;
        it.y = node.y;
        it.sizeScale = node.sizeScale;
        it.meter = node.meter;
        it.mute = node.mute;
        it.solo = node.solo;
        it.locked = node.locked;
        it.childCount = node.activeChildCount;
        it.childTracks = node.childTracks;
        if (colorChanged) vOrb.updateColor(node.colorHex);
      }
    }

    const expandedId = store.expandedMacroId;
    if (!expandedId) {
      // MACRO RAÍZ: Buses reales + Grupos Virtuales + Pistas sueltas / REF
      const busNodeMap = new Map(nodes.filter((n) => n.kind === "bus").map((n) => [String(n.id), n]));
      const looseSet = new Set(looseTracks.map((t) => String(t.id)));

      this.orbs.forEach((orb, id) => {
        const busNode = busNodeMap.get(String(id));
        if (busNode) {
          orb.setMacroState({
            visible: true,
            isGhost: false,
            isMacro: true,
            childCount: busNode.activeChildCount,
          });
        } else if (looseSet.has(String(id))) {
          orb.setMacroState({
            visible: true,
            isGhost: false,
            isMacro: false,
            childCount: 0,
          });
        } else {
          orb.setMacroState({
            visible: false,
            isGhost: false,
            isMacro: false,
            childCount: 0,
          });
        }
      });

      this.virtualMacroOrbs.forEach((vOrb) => {
        vOrb.setMacroState({
          visible: true,
          isGhost: false,
          isMacro: true,
          childCount: vOrb.item.childCount,
        });
      });
      return;
    }

    // DRILL-DOWN: solo pistas hijas del Stem expandido + fantasmas de contexto
    const childIds = store.getMacroChildTrackIds(expandedId);
    const showGhosts = store.settings.macroContextGhosts !== false;
    const busNodeMap = new Map(nodes.filter((n) => n.kind === "bus").map((n) => [String(n.id), n]));

    this.orbs.forEach((orb, id) => {
      const sid = String(id);
      const item = orb.item;
      const hiddenOrEmpty = Boolean(item.hidden || (store.settings.hideEmptyTracks && item.isEmpty));

      if (childIds.has(sid)) {
        orb.setMacroState({
          visible: !hiddenOrEmpty,
          isGhost: false,
          isMacro: false,
          childCount: 0,
        });
      } else if (showGhosts && item.isGroup && expandedId !== `bus:${sid}`) {
        const busNode = busNodeMap.get(sid);
        orb.setMacroState({
          visible: Boolean(busNode),
          isGhost: true,
          isMacro: true,
          childCount: busNode?.activeChildCount || 0,
        });
      } else if (showGhosts && item.isReference && !item.hidden) {
        orb.setMacroState({
          visible: true,
          isGhost: true,
          isMacro: false,
          childCount: 0,
        });
      } else {
        orb.setMacroState({
          visible: false,
          isGhost: false,
          isMacro: false,
          childCount: 0,
        });
      }
    });

    this.virtualMacroOrbs.forEach((vOrb, macroId) => {
      const isGhostVisible = showGhosts && macroId !== expandedId;
      vOrb.setMacroState({
        visible: isGhostVisible,
        isGhost: isGhostVisible,
        isMacro: true,
        childCount: vOrb.item.childCount,
      });
    });
  }

  updateOrb(item) {
    if (!item) {
      this.markDirty({ allOrbs: true });
      return;
    }
    if (store.viewMode === "macro") {
      this.syncMacroSceneState();
    }
    const orb = this.orbs.get(item.id) || this.virtualMacroOrbs.get(item.id);
    if (orb) orb.sync(this.camera);
    if (store.viewMode === "macro") {
      this.virtualMacroOrbs.forEach((vOrb) => vOrb.sync(this.camera));
    }
    this._dirtyCluster = true;
    this.requestRender(300);
  }

  rebuildOrbLabel(item) {
    const orb = this.orbs.get(item.id) || this.virtualMacroOrbs.get(item.id);
    if (orb) {
      orb.rebuildLabel();
      orb.invalidateCache();
      this._dirtyOrbIds.add(String(item.id));
      this.requestRender(350);
    }
  }

  updateOrbColor(item) {
    const orb = this.orbs.get(item.id) || this.virtualMacroOrbs.get(item.id);
    if (orb) {
      orb.updateColor(item.colorHex);
      this.requestRender(250);
    }
  }

  updateAllOrbs() {
    this.markDirty({ allOrbs: true });
  }

  updateCluster() {
    const isSpatial = store.viewMode === "mix" || store.viewMode === "macro";
    if (!isSpatial) {
      this.clusterLines.visible = false;
      this.centroidMarker.visible = false;
      return;
    }

    const selOrbs = store
      .getSelectedTracks()
      .map((t) => this.orbs.get(t.id))
      .filter((o) => o && o.group.visible && !o.isGhost);

    if (selOrbs.length < 2) {
      this.clusterLines.visible = false;
      this.centroidMarker.visible = false;
      return;
    }

    if (selOrbs.length > this._clusterMaxTracks) {
      this._clusterMaxTracks = selOrbs.length + 16;
      this._clusterBuf = new Float32Array(this._clusterMaxTracks * 2 * 3);
      this.clusterLines.geometry.setAttribute("position", new THREE.BufferAttribute(this._clusterBuf, 3));
    }

    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < selOrbs.length; i++) {
      const p = selOrbs[i].mesh.position;
      cx += p.x;
      cy += p.y;
      cz += p.z;
    }
    cx /= selOrbs.length;
    cy /= selOrbs.length;
    cz /= selOrbs.length;

    const buf = this._clusterBuf;
    let ptr = 0;
    for (let i = 0; i < selOrbs.length; i++) {
      const p = selOrbs[i].mesh.position;
      buf[ptr++] = cx;  buf[ptr++] = cy;  buf[ptr++] = cz;
      buf[ptr++] = p.x; buf[ptr++] = p.y; buf[ptr++] = p.z;
    }

    const posAttr = this.clusterLines.geometry.attributes.position;
    posAttr.needsUpdate = true;
    this.clusterLines.geometry.setDrawRange(0, selOrbs.length * 2);
    this.clusterLines.visible = true;

    this.centroidMarker.position.set(cx, cy, cz);
    this.centroidMarker.visible = true;
  }

  updateCollisions(collisions = []) {
    while (this.collisionMarkers.children.length > 0) {
      this.collisionMarkers.remove(this.collisionMarkers.children[0]);
    }

    const isSpatial = store.viewMode === "mix" || store.viewMode === "macro";
    if (!isSpatial || !store.settings.showCollisions || collisions.length === 0) {
      this.collisionLines.visible = false;
      this.collisionMarkers.visible = false;
      this.requestRender(160);
      return;
    }

    if (collisions.length > this._colMaxPairs) {
      this._colMaxPairs = collisions.length + 8;
      this._colBuf = new Float32Array(this._colMaxPairs * 2 * 3);
      this.collisionLines.geometry.setAttribute("position", new THREE.BufferAttribute(this._colBuf, 3));
    }

    const buf = this._colBuf;
    let ptr = 0;
    for (let i = 0; i < collisions.length; i++) {
      const c = collisions[i];
      buf[ptr++] = c.posA.x; buf[ptr++] = c.posA.y; buf[ptr++] = c.posA.z;
      buf[ptr++] = c.posB.x; buf[ptr++] = c.posB.y; buf[ptr++] = c.posB.z;

      const baseScale = 0.14 + c.severity * 0.14;
      const marker = new THREE.Mesh(
        this._colMarkerGeo,
        c.isLowMud ? this._colMatMud : this._colMatWarn
      );
      marker.position.set(
        (c.posA.x + c.posB.x) * 0.5,
        (c.posA.y + c.posB.y) * 0.5,
        (c.posA.z + c.posB.z) * 0.5
      );
      marker.userData.baseScale = baseScale;
      marker.scale.setScalar(baseScale);
      this.collisionMarkers.add(marker);
    }

    const posAttr = this.collisionLines.geometry.attributes.position;
    posAttr.needsUpdate = true;
    this.collisionLines.geometry.setDrawRange(0, collisions.length * 2);
    this.collisionLines.visible = true;
    this.collisionMarkers.visible = true;
    this.requestRender(300);
  }

  getPickableMeshes({ includeLocked = false } = {}) {
    const list = [];
    this._forEachOrb((orb) => {
      if (orb.group.visible && !orb.isGhost && (includeLocked || !orb.item.locked)) {
        list.push(orb.mesh);
      }
    });
    return list;
  }

  animateCameraTo(targetPos, targetLook, durationMs = 260) {
    this._camAnim = {
      startTime: performance.now(),
      durationMs,
      fromPos: this.camera.position.clone(),
      toPos: targetPos.clone(),
      fromTarget: this.controls.target.clone(),
      toTarget: targetLook.clone(),
    };
    this.requestRender(300);
  }

  focusOnTracks(items = []) {
    const positions = [];
    let maxRadius = 0.6;
    for (const item of items) {
      const orb = this.orbs.get(item.id) || this.virtualMacroOrbs.get(item.id);
      if (!orb || !orb.group.visible || orb.isGhost) continue;
      positions.push(orb.mesh.position.clone());
      maxRadius = Math.max(maxRadius, orb.mesh.scale.x || 0.6);
    }
    if (positions.length === 0) return;

    const centroid = new THREE.Vector3();
    positions.forEach((p) => centroid.add(p));
    centroid.divideScalar(positions.length);

    let spread = 0;
    for (const p of positions) {
      spread = Math.max(spread, p.distanceTo(centroid));
    }

    const dir = this.camera.position.clone().sub(this.controls.target);
    if (dir.lengthSq() < 1e-4) dir.set(0, 0.35, 1);
    dir.normalize();

    const dist = Math.max(4.6, Math.min(16.5, (spread + maxRadius) * 2.8 + 3.4));
    const toPos = centroid.clone().addScaledVector(dir, dist);
    this.animateCameraTo(toPos, centroid, 280);
  }

  setCameraView(viewKey) {
    const v = CAM_VIEWS[viewKey];
    if (!v) return;
    this._camAnim = null;
    if (store.viewMode === "eq") {
      this.savedMixCam = {
        pos: new THREE.Vector3(...v.pos),
        target: new THREE.Vector3(...v.target),
      };
      store.setViewMode(store.lastSpatialViewMode || "mix");
      return;
    }
    this.camera.position.set(...v.pos);
    this.controls.target.set(...v.target);
    this.controls.update();
    this.requestRender(300);
  }

  attachContextLossHandler(onLost) {
    this.contextLost = false;
    this.renderer.domElement.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      this.contextLost = true;
      onLost?.(new Error("Se perdió el contexto WebGL de la tarjeta gráfica."));
    });
    this.renderer.domElement.addEventListener("webglcontextrestored", () => {
      this.contextLost = false;
      this.resize();
    });
  }

  resize() {
    const w = this.viewportEl.clientWidth;
    const h = this.viewportEl.clientHeight;
    if (w < 2 || h < 2) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.requestRender(300);
  }

  startLoop() {
    this._lastCamPos = this.camera.position.clone();
    this._lastCamTarget = this.controls.target.clone();

    const tick = (now = performance.now()) => {
      requestAnimationFrame(tick);
      if (this.contextLost || document.hidden) return;

      if (this._frameIntervalMs > 0) {
        if (now - this._lastFrameTime < this._frameIntervalMs) return;
        this._lastFrameTime = now;
      }

      let sceneChanged = this._needsRender || now < this._renderUntil;
      this._needsRender = false;

      if (this._camAnim) {
        const t = Math.min(1, (now - this._camAnim.startTime) / this._camAnim.durationMs);
        const ease = 1 - Math.pow(1 - t, 3);
        this.camera.position.lerpVectors(this._camAnim.fromPos, this._camAnim.toPos, ease);
        this.controls.target.lerpVectors(this._camAnim.fromTarget, this._camAnim.toTarget, ease);
        if (t >= 1) this._camAnim = null;
        sceneChanged = true;
      }

      this.controls.update();
      const camMoved =
        this._lastCamPos.distanceToSquared(this.camera.position) > 1e-6 ||
        this._lastCamTarget.distanceToSquared(this.controls.target) > 1e-6;
      if (camMoved) {
        this._lastCamPos.copy(this.camera.position);
        this._lastCamTarget.copy(this.controls.target);
        sceneChanged = true;
      }

      const hadDirty =
        this._dirtyAllOrbs ||
        this._dirtyMacro ||
        this._dirtyCluster ||
        this._dirtyEq ||
        this._dirtyOrbIds.size > 0;
      if (hadDirty) {
        this.flushDirty();
        sceneChanged = true;
      }

      const isSpatial = store.viewMode === "mix" || store.viewMode === "macro";
      if (isSpatial) {
        const isPlaying = Boolean(store.isPlaying);
        const animateMarkers = isPlaying || now < this._renderUntil;

        if (this.centroidMarker.visible && animateMarkers) {
          this.centroidMarker.rotation.y += 0.02;
          sceneChanged = true;
        }

        if (this.collisionMarkers.visible && this.collisionMarkers.children.length > 0 && animateMarkers) {
          const pulse = 1 + Math.sin(now * 0.007) * 0.18;
          for (let i = 0; i < this.collisionMarkers.children.length; i++) {
            const m = this.collisionMarkers.children[i];
            m.rotation.y -= 0.03;
            m.scale.setScalar((m.userData.baseScale || 0.18) * pulse);
          }
          sceneChanged = true;
        }

        let anyMoving = false;
        const anySolo = store.tracks.some((t) => t.solo);
        const liveSilenceFade = Boolean(store.settings.autoFadeSilent && isPlaying);
        const trackMasking = store.mixAnalysis?.trackMasking;

        for (let i = 0; i < store.tracks.length; i++) {
          const item = store.tracks[i];
          if (!store.flashFreeze) {
            const m = item.meter || 0;
            item.smoothMeter += (m - item.smoothMeter) * 0.25;
            if (item.smoothMeter < 0.0005 && m === 0) item.smoothMeter = 0;
            item.peakEnv = m > (item.peakEnv || 0)
              ? item.peakEnv + (m - item.peakEnv) * 0.60
              : (item.peakEnv || 0) * 0.94;
            item.rmsEnv = (item.rmsEnv || 0) + (m - (item.rmsEnv || 0)) * 0.05;

            const crestRatio = item.rmsEnv > 0.015 ? Math.max(1, Math.min(5, item.peakEnv / item.rmsEnv)) : 2.0;
            const targetCrest = item.peakEnv > 0.04
              ? Math.max(0.80, Math.min(1.32, 1.34 - Math.log2(crestRatio) * 0.24))
              : 1.0;
            item.crestScale = (item.crestScale ?? 1.0) + (targetCrest - (item.crestScale ?? 1.0)) * 0.08;
          }

          const hasFreshCarve = Boolean(item._lastCarve && now - item._lastCarve.at < 2400);
          const hasPulsingAura = isPlaying && Boolean(trackMasking?.[item.id]?.severity >= 0.34);
          const needsSync =
            camMoved ||
            liveSilenceFade ||
            hasFreshCarve ||
            hasPulsingAura ||
            item._isSilentHidden ||
            item.smoothMeter > 0.002 ||
            item.meter > 0.002 ||
            Math.abs((item.crestScale ?? 1) - 1) > 0.01;

          if (needsSync) {
            const orb = this.orbs.get(item.id);
            if (orb && (orb.group.visible || item._isSilentHidden)) {
              if (orb.sync(this.camera, anySolo)) sceneChanged = true;
            }
          }
          if (item.meter > 0.01) anyMoving = true;
        }

        if (store.viewMode === "macro" && this.virtualMacroOrbs.size > 0) {
          if (anyMoving || camMoved) this.syncMacroSceneState();
          this.virtualMacroOrbs.forEach((vOrb) => {
            if (!vOrb.group.visible) return;
            const it = vOrb.item;
            if (!store.flashFreeze) {
              it.smoothMeter += ((it.meter || 0) - (it.smoothMeter || 0)) * 0.25;
              if (it.smoothMeter < 0.0005 && !it.meter) it.smoothMeter = 0;
            }
            if (camMoved || (it.smoothMeter || 0) > 0.002 || (it.meter || 0) > 0.002) {
              if (vOrb.sync(this.camera, anySolo)) sceneChanged = true;
            }
          });
        }

        if (
          (anyMoving || liveSilenceFade) &&
          (store.settings.autoSize || liveSilenceFade) &&
          !store.flashFreeze &&
          now - this.lastLiveAnalysis > 1500
        ) {
          this.lastLiveAnalysis = now;
          this.onLiveMixTick?.();
        }
      }

      if (sceneChanged) {
        this.renderer.render(this.scene, this.camera);
      }
    };
    tick();
  }
}