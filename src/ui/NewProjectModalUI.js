import { PROJECT_TEMPLATES, buildProjectTemplate } from "../data/presets.js";
import { COLOR_TEMPLATES } from "../data/colorTemplates.js";
import { ROLES } from "../data/roles.js";
import { store, formatPan, formatVolume } from "../store.js";
import { abletonService } from "../services/abletonService.js";

export class NewProjectModalUI {
  constructor({ onCreated, onOpenRemap } = {}) {
    this.onCreated = onCreated;
    this.onOpenRemap = onOpenRemap;
    this.lastSessionState = null;
    this._busy = false;
    this._buildModal();
  }

  _buildModal() {
    const el = document.createElement("div");
    el.id = "new-project-modal";
    el.className = "modal-backdrop hidden";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.innerHTML = `
      <div class="modal-card" style="width:min(760px, 95vw); max-height:90vh; display:flex; flex-direction:column;">
        <div class="modal-header">
          <h2>✨ Nuevo Proyecto desde Template</h2>
          <button type="button" id="btn-close-new-tpl" class="mini-btn">✕</button>
        </div>

        <div class="modal-body" style="overflow-y:auto; display:flex; flex-direction:column; gap:12px;">
          <div id="tpl-live-status-box" style="padding:10px 12px; border-radius:8px; border:1px solid rgba(148,163,184,0.28); background:rgba(15,23,42,0.45);">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
              <b id="tpl-status-title" style="font-size:12.5px;">Verificando sesión actual...</b>
              <button type="button" id="btn-tpl-recheck" class="mini-btn">↻ Re-verificar</button>
            </div>
            <div id="tpl-status-desc" class="muted-note" style="margin:5px 0 0;"></div>
            <ul id="tpl-status-reasons" style="margin:6px 0 0 18px; padding:0; font-size:11.5px; color:#fca5a5;"></ul>
            <div id="tpl-blocked-cta" class="hidden" style="margin-top:8px; display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
              <button type="button" id="btn-tpl-go-remap" class="mini-btn primary-soft">🛠 Remapear proyecto actual</button>
              <span class="muted-note" style="margin:0;">Asigna roles, grupos y referencia sobre tus pistas existentes sin borrar nada.</span>
            </div>
          </div>

          <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
            <div>
              <label for="sel-new-tpl" style="display:block; font-size:11.5px; font-weight:700; margin-bottom:4px;">Plantilla de mezcla</label>
              <select id="sel-new-tpl" style="width:100%;"></select>
            </div>
            <div>
              <label for="sel-new-tpl-colors" style="display:block; font-size:11.5px; font-weight:700; margin-bottom:4px;">Paleta de colores</label>
              <select id="sel-new-tpl-colors" style="width:100%;"></select>
            </div>
          </div>

          <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
            <p id="tpl-desc" class="muted-note" style="margin:0; flex:1;"></p>
            <span id="tpl-track-count-pill" class="pill-info">0 pistas</span>
          </div>

          <div>
            <div style="font-size:11.5px; font-weight:700; margin-bottom:5px; opacity:0.9;">Pistas incluidas y posición inicial</div>
            <div id="tpl-tracks-preview" style="display:grid; grid-template-columns:repeat(auto-fill, minmax(215px, 1fr)); gap:6px; max-height:210px; overflow-y:auto; padding-right:2px;"></div>
          </div>

          <div id="tpl-capabilities-note" style="padding:8px 10px; border-radius:6px; border:1px solid rgba(56,189,248,0.28); background:rgba(56,189,248,0.08); font-size:11.5px; line-height:1.45;"></div>

          <div id="tpl-result-box" class="hidden" style="padding:9px 11px; border-radius:7px; border:1px solid rgba(52,211,153,0.4); background:rgba(16,185,129,0.10); font-size:12px; line-height:1.45;"></div>
        </div>

        <div class="modal-footer" style="justify-content:space-between;">
          <button type="button" id="btn-tpl-cancel" class="mini-btn">Cerrar</button>
          <button type="button" id="btn-tpl-create" class="primary">✨ Crear pistas del template</button>
        </div>
      </div>
    `;
    document.body.appendChild(el);
    this.modalEl = el;

    this.selTpl = el.querySelector("#sel-new-tpl");
    this.selColors = el.querySelector("#sel-new-tpl-colors");
    this.descEl = el.querySelector("#tpl-desc");
    this.countPill = el.querySelector("#tpl-track-count-pill");
    this.previewEl = el.querySelector("#tpl-tracks-preview");
    this.statusBox = el.querySelector("#tpl-live-status-box");
    this.statusTitle = el.querySelector("#tpl-status-title");
    this.statusDesc = el.querySelector("#tpl-status-desc");
    this.statusReasons = el.querySelector("#tpl-status-reasons");
    this.blockedCta = el.querySelector("#tpl-blocked-cta");
    this.capNoteEl = el.querySelector("#tpl-capabilities-note");
    this.resultBox = el.querySelector("#tpl-result-box");
    this.btnCreate = el.querySelector("#btn-tpl-create");
    this.btnRecheck = el.querySelector("#btn-tpl-recheck");

    this._populateSelects();
    this._bindEvents();
  }

  _populateSelects() {
    this.selTpl.innerHTML = "";
    Object.values(PROJECT_TEMPLATES).forEach((tpl) => {
      const opt = document.createElement("option");
      opt.value = tpl.id;
      opt.textContent = `${tpl.name} (${tpl.tracks.length} pistas)`;
      this.selTpl.appendChild(opt);
    });

    this.selColors.innerHTML = "";
    Object.entries(COLOR_TEMPLATES).forEach(([key, cfg]) => {
      const opt = document.createElement("option");
      opt.value = key;
      opt.textContent = cfg.name;
      this.selColors.appendChild(opt);
    });
    this.selColors.value = store.settings.colorTemplate || "art_of_mixing";
  }

  _bindEvents() {
    const close = () => this.close();
    this.modalEl.querySelector("#btn-close-new-tpl").addEventListener("click", close);
    this.modalEl.querySelector("#btn-tpl-cancel").addEventListener("click", close);
    this.modalEl.addEventListener("click", (e) => {
      if (e.target === this.modalEl && !this._busy) close();
    });

    this.selTpl.addEventListener("change", () => this.renderPreview());
    this.selColors.addEventListener("change", () => this.renderPreview());
    this.btnRecheck.addEventListener("click", () => this.refreshSessionStatus());

    this.modalEl.querySelector("#btn-tpl-go-remap").addEventListener("click", () => {
      this.close();
      this.onOpenRemap?.();
    });

    this.btnCreate.addEventListener("click", () => this.handleCreate());
  }

  isOpen() {
    return Boolean(this.modalEl && !this.modalEl.classList.contains("hidden"));
  }

  async open() {
    this.selColors.value = store.settings.colorTemplate || "art_of_mixing";
    this.resultBox.classList.add("hidden");
    this.resultBox.innerHTML = "";
    this.modalEl.classList.remove("hidden");
    this.renderPreview();
    await this.refreshSessionStatus();
  }

  close() {
    if (this._busy) return;
    this.modalEl?.classList.add("hidden");
  }

  renderPreview() {
    const tpl = buildProjectTemplate(
      this.selTpl.value,
      this.selColors.value,
      store.settings.customRoleColors
    );
    this.descEl.textContent = tpl.desc;
    this.countPill.textContent = `${tpl.tracks.length} pistas`;
    this.previewEl.innerHTML = "";

    const unit = store.settings.volUnit;
    for (const tr of tpl.tracks) {
      const card = document.createElement("div");
      card.style.cssText =
        "display:flex; align-items:center; gap:7px; padding:5px 8px; border-radius:6px; border:1px solid rgba(148,163,184,0.2); background:rgba(15,23,42,0.35); font-size:11.5px;";

      const dot = document.createElement("span");
      dot.className = "track-swatch";
      dot.style.background = tr.colorHex;
      dot.style.flexShrink = "0";

      const info = document.createElement("div");
      info.style.cssText = "min-width:0; flex:1;";
      const roleLabel = ROLES[tr.role]?.label || tr.role;
      const grpTag = tr.vGroupName ? ` · ${tr.vGroupName}` : "";
      info.innerHTML = `
        <div style="font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${tr.name}</div>
        <div style="font-size:10.5px; opacity:0.75; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
          ${roleLabel}${grpTag} · ${formatPan(tr.pan)} · ${formatVolume(tr.vol, unit)}
        </div>
      `;

      card.append(dot, info);
      this.previewEl.appendChild(card);
    }
  }

  async refreshSessionStatus() {
    this.btnCreate.disabled = true;
    this.btnRecheck.disabled = true;
    this.statusTitle.textContent = "Verificando Live Set actual...";
    this.statusDesc.textContent = "";
    this.statusReasons.innerHTML = "";
    this.blockedCta.classList.add("hidden");
    this.statusBox.style.borderColor = "rgba(148,163,184,0.28)";
    this.statusBox.style.background = "rgba(15,23,42,0.45)";

    try {
      const st = await abletonService.inspectSessionEmptyState();
      this.lastSessionState = st;

      if (st.mode === "demo") {
        this.statusTitle.textContent = "🎛 Modo Demo activo — listo para generar proyecto";
        this.statusDesc.textContent = "En Modo Demo se reemplazará la sesión sandbox en memoria con las pistas del template.";
        this.statusBox.style.borderColor = "rgba(56,189,248,0.45)";
        this.statusBox.style.background = "rgba(56,189,248,0.08)";
        this.capNoteEl.innerHTML =
          "<b>Alcance Demo:</b> se crean pistas, roles, grupos virtuales, colores y EQ Eight virtual listo para probar.";
        this.btnCreate.disabled = false;
        this.btnCreate.textContent = "✨ Crear proyecto en Modo Demo";
        return;
      }

      if (!st.isEmpty) {
        this.statusTitle.textContent = "⛔ La sesión de Ableton NO está vacía";
        this.statusDesc.textContent =
          "Para crear un proyecto desde template, abrí un Live Set vacío en Ableton (sin clips, plugins ni pistas renombradas).";
        this.statusBox.style.borderColor = "rgba(248,113,113,0.55)";
        this.statusBox.style.background = "rgba(239,68,68,0.10)";
        (st.blockingReasons || []).slice(0, 5).forEach((r) => {
          const li = document.createElement("li");
          li.textContent = r;
          this.statusReasons.appendChild(li);
        });
        this.blockedCta.classList.remove("hidden");
        this.capNoteEl.innerHTML =
          "<b>Tip:</b> si ya tenés pistas grabadas en Ableton, usá <b>Remapear proyecto actual</b> para asignar roles, grupos y pista de referencia sin tocar tu audio.";
        this.btnCreate.disabled = true;
        this.btnCreate.textContent = "✨ Crear pistas en Ableton";
        return;
      }

      if (!st.capabilities?.canCreateAudio) {
        this.statusTitle.textContent = "⚠ AbletonJS no soporta crear pistas";
        this.statusDesc.textContent = "La versión conectada de AbletonJS no expone createAudioTrack().";
        this.statusBox.style.borderColor = "rgba(251,191,36,0.55)";
        this.statusBox.style.background = "rgba(245,158,11,0.10)";
        this.btnCreate.disabled = true;
        return;
      }

      const defaultNote = st.defaultEmptyIndices?.length > 0
        ? ` Se reemplazarán automáticamente ${st.defaultEmptyIndices.length} pistas vacías por defecto de Live.`
        : "";
      this.statusTitle.textContent = "✅ Live Set vacío listo para crear el proyecto";
      this.statusDesc.textContent = `Se crearán las pistas con nombre, color Ableton, Pan, Volumen, Send A, roles y grupos virtuales.${defaultNote}`;
      this.statusBox.style.borderColor = "rgba(52,211,153,0.50)";
      this.statusBox.style.background = "rgba(16,185,129,0.10)";
      this.capNoteEl.innerHTML =
        "<b>Nota técnica (AbletonJS / LOM):</b> Live permite crear pistas Audio/MIDI, renombrar, colorear y ajustar mixer, pero <b>no permite insertar plugins automáticamente</b>. Agregá <i>EQ Eight</i> / <i>Pro-Q 3</i> y una <i>Reverb</i> en Return A manualmente cuando quieras ecualizar desde 3D.";
      this.btnCreate.disabled = false;
      this.btnCreate.textContent = "✨ Crear pistas en Ableton";
    } finally {
      this.btnRecheck.disabled = false;
    }
  }

  async handleCreate() {
    if (this._busy) return;
    const tpl = buildProjectTemplate(
      this.selTpl.value,
      this.selColors.value,
      store.settings.customRoleColors
    );

    this._busy = true;
    this.btnCreate.disabled = true;
    this.btnRecheck.disabled = true;
    const prevLabel = this.btnCreate.textContent;
    this.btnCreate.textContent = "Creando proyecto...";
    this.resultBox.classList.add("hidden");

    try {
      const res = await abletonService.createProjectFromTemplate(tpl);
      if (!res?.ok) {
        await this.refreshSessionStatus();
        this.resultBox.style.borderColor = "rgba(248,113,113,0.55)";
        this.resultBox.style.background = "rgba(239,68,68,0.10)";
        this.resultBox.innerHTML = `<b>No se pudo crear:</b> ${res?.reason || "Error desconocido"}`;
        this.resultBox.classList.remove("hidden");
        return;
      }

      this.resultBox.style.borderColor = "rgba(52,211,153,0.45)";
      this.resultBox.style.background = "rgba(16,185,129,0.10)";
      const lines = [
        `<b>✓ Proyecto "${tpl.name}" creado (${res.createdCount} pistas).</b>`,
      ];
      if (res.deletedDefaultCount > 0) {
        lines.push(`Se limpiaron ${res.deletedDefaultCount} pistas vacías iniciales de Live.`);
      }
      if (Array.isArray(res.warnings) && res.warnings.length > 0) {
        lines.push(`Avisos: ${res.warnings.join(" · ")}`);
      }
      if (Array.isArray(res.limitations) && res.limitations.length > 0) {
        lines.push(...res.limitations);
      }
      this.resultBox.innerHTML = lines.map((l) => `<div>${l}</div>`).join("");
      this.resultBox.classList.remove("hidden");

      this.onCreated?.(res);
    } finally {
      this._busy = false;
      this.btnCreate.textContent = prevLabel;
      this.btnRecheck.disabled = false;
      this.btnCreate.disabled = false;
    }
  }
}