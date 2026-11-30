import { LUFS_TARGETS, formatFreq, computeCarvePlan } from "../engine/psychoacoustics.js";
import { store, clamp, formatPan } from "../store.js";
import { abletonService } from "../services/abletonService.js";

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

export class PsychoPanelUI {
  constructor() {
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
    const m = store.masterStats;
    const target = LUFS_TARGETS[store.settings.lufsTarget]?.targetLufs ?? -10;

    if (!m.connected || !Number.isFinite(m.shortTermLufs) || m.shortTermLufs < -55) {
      this.valMasterLufs.textContent = "-- LUFS";
      this.valMasterLufs.style.color = "";
      this.valMasterLufs.title = "Sin señal en el Master · Estimación por envolvente de Live (sin PCM)";
    } else {
      this.valMasterLufs.textContent = `~${m.shortTermLufs.toFixed(1)} LUFS`;
      const diff = m.shortTermLufs - target;
      this.valMasterLufs.style.color =
        diff > 3.5 ? "var(--danger)" : diff > 1.5 ? "var(--warn)" : "var(--ok)";

      const peakStr = Number.isFinite(m.peakDb) ? `${m.peakDb.toFixed(1)} dBFS` : "-∞ dBFS";
      const crestStr = typeof m.crestEstimateDb === "number" ? `${m.crestEstimateDb.toFixed(1)} dB` : "--";
      const sign = diff >= 0 ? "+" : "";
      this.valMasterLufs.title =
        `Estimación por envolvente Live (sin PCM)\n` +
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
      envNoteEl.textContent = a.contextLabel
        ? `${a.contextLabel} · ${a.activeCount} activos (REF excluida)`
        : "Medición estimada por envolvente Live (análisis PCM en futuro VST3)";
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

    if (allCollisions.length === 0 && lowStereo.length === 0) {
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
      headerBtn.title = "Clic para seleccionar ambas partes";

      const tags = [];
      if (c.isCrossStem) tags.push("vs Stem");
      if (c.isLowMud) tags.push("Barro");
      else if (c.isUpward) tags.push("Upward");
      if (c.involvesAmbience) tags.push("Amb/FX");
      const tagStr = tags.length > 0 ? ` · ${tags.join("/")}` : "";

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

      card.appendChild(btn);
      this.collisionList.appendChild(card);
    }
  }
}