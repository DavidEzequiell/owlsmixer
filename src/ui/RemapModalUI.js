import { ROLES } from "../data/roles.js";
import { PRESETS, PROJECT_TEMPLATES } from "../data/presets.js";
import { COLOR_TEMPLATES, resolveColorTemplateMap } from "../data/colorTemplates.js";
import { store, clamp, HALF_H } from "../store.js";
import { abletonService } from "../services/abletonService.js";

const PARTIAL_ROLE_RULES = [
  { role: "sub_808",      re: /(808|sub[\s_-]*bass|sub[\s_-]*kick|\bsub\b|\bboom\b)/i },
  { role: "kick",         re: /(kick|bombo|\bbd\b|kck)/i },
  { role: "bass",         re: /(bass|bajo|pbass|jbass|reese|moog[\s_-]*bass|synth[\s_-]*bass)/i },
  { role: "floor_tom",    re: /(floor[\s_-]*tom|fl[\s_-]*tom|chancha|ftom)/i },
  { role: "tom",          re: /(\btom\b|toms|rack[\s_-]*tom)/i },
  { role: "snare",        re: /(snare|redobl|tacho|\bsd\b|clap|rimshot)/i },
  { role: "hihat",        re: /(hi[\s_-]*hat|hihat|\bhh\b|\bhat\b|charles|chh|ohh)/i },
  { role: "overhead",     re: /(overhead|\boh\b|cym|plat|ride|crash|shaker|tamb|splash)/i },
  { role: "drums",        re: /(drum|bata|bater|perc|conga|bongo|kit|loop)/i },
  { role: "rhythm_gtr_l", re: /(gtr|guitar|guit|acust|rhythm|ritm).*(left|\bl\b|izq)|(\bl\b|izq).*(gtr|guitar|guit)/i },
  { role: "rhythm_gtr_r", re: /(gtr|guitar|guit|acust|rhythm|ritm).*(right|\br\b|der)|(\br\b|der).*(gtr|guitar|guit)/i },
  { role: "lead_gtr",     re: /(lead|solo|punteo).*(gtr|guitar|guit)|(gtr|guitar|guit).*(lead|solo|punteo)/i },
  { role: "guitar",       re: /(gtr|guitar|guit|riff|strum|acust)/i },
  { role: "backing_vox",  re: /(bgv|backing|coro|harm|adlib|double|doble|whisper|susurr|vox.*(l|r))/i },
  { role: "lead_vox",     re: /(vox|voc|voz|voice|vocal|cant|singer|rap|hook|lead[\s_-]*v)/i },
  { role: "piano_keys",   re: /(piano|key|teclad|rhodes|wurli|organ|clav|\bep\b)/i },
  { role: "synth_pad",    re: /(synth|sinte|pad|string|atmos|drone|arp|pluck|brass)/i },
];

const REFERENCE_NAME_RE = /(^|[\s_-])(ref|reference|referencia|ref[\s_-]*track|master[\s_-]*ref)([\s_-]|$)/i;

function normalizeTokens(str) {
  return String(str || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[._-]+/g, " ")
    .trim();
}

function hexDistance(hexA, hexB) {
  const toRgb = (h) => {
    const clean = String(h || "#000000").replace(/^#+/, "");
    const n = parseInt(clean.length === 6 ? clean : "000000", 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const [r1, g1, b1] = toRgb(hexA);
  const [r2, g2, b2] = toRgb(hexB);
  return Math.sqrt((r1 - r2) ** 2 * 0.30 + (g1 - g2) ** 2 * 0.59 + (b1 - b2) ** 2 * 0.11);
}

export class RemapModalUI {
  constructor({ onApplied } = {}) {
    this.onApplied = onApplied;
    this.drafts = new Map(); // trackId -> { role, vGroupValue, isReference, reason, origRole, origVGroupValue, origIsReference }
    this._busy = false;
    this._buildModal();
  }

  _buildModal() {
    const el = document.createElement("div");
    el.id = "remap-modal";
    el.className = "modal-backdrop hidden";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.innerHTML = `
      <div class="modal-card remap-modal-card">
        <div class="modal-header">
          <div style="display:flex; align-items:center; gap:8px; min-width:0;">
            <h2>🛠 Remapear Pistas del Proyecto</h2>
            <span id="remap-reverb-pill" class="pill-info">Reverb: --</span>
          </div>
          <button type="button" id="btn-close-remap" class="mini-btn">✕</button>
        </div>

        <div class="modal-body remap-modal-body">
          <div class="remap-toolbar">
            <div class="remap-toolbar-field">
              <label for="sel-remap-tpl">Template guía (para sugerencias / posiciones)</label>
              <select id="sel-remap-tpl"></select>
            </div>
            <div class="remap-toolbar-field">
              <label for="sel-remap-colors">Paleta para matching por color</label>
              <select id="sel-remap-colors"></select>
            </div>
            <div class="remap-toolbar-actions">
              <button type="button" id="btn-remap-suggest" class="primary-soft">✨ Sugerir mapeo</button>
              <button type="button" id="btn-remap-reset" class="mini-btn" title="Descartar cambios del borrador">↺ Restablecer</button>
            </div>
          </div>

          <div class="remap-filter-row">
            <span id="remap-summary-pill" class="muted-note" style="margin:0;">0 pistas detectadas</span>
            <label class="group-toggle-label">
              <input type="checkbox" id="chk-remap-show-empty" checked />
              <span>Incluir pistas vacías</span>
            </label>
          </div>

          <div class="remap-table-wrap">
            <table class="remap-table">
              <thead>
                <tr>
                  <th>Pista &amp; Plugins</th>
                  <th>Rol asignado</th>
                  <th>Grupo virtual</th>
                  <th style="text-align:center;" title="Excluye la pista de colisiones, métricas LUFS y presets">Ref</th>
                  <th>Sugerencia</th>
                </tr>
              </thead>
              <tbody id="remap-tbody"></tbody>
            </table>
          </div>

          <div class="remap-mode-box">
            <div class="remap-mode-title">Modo de aplicación</div>
            <label class="remap-radio-row">
              <input type="radio" name="remap-apply-mode" value="identity" checked />
              <span><b>Solo remapear roles, grupos e identidad visual</b> (no toca Pan, Volumen ni Reverb actuales)</span>
            </label>
            <label class="remap-radio-row">
              <input type="radio" name="remap-apply-mode" value="positions" />
              <span><b>Aplicar también posiciones iniciales sugeridas del template</b> (Pan / Vol / Send A a pistas desbloqueadas, excepto Referencias)</span>
            </label>
            <label class="remap-color-opt">
              <input type="checkbox" id="chk-remap-apply-colors" />
              <span>Actualizar también colores de pista según la paleta del rol (Ableton + 3D)</span>
            </label>
          </div>
        </div>

        <div class="modal-footer" style="justify-content:space-between;">
          <span id="remap-pending-note" class="muted-note" style="margin:0;"></span>
          <div style="display:flex; gap:8px;">
            <button type="button" id="btn-remap-cancel" class="mini-btn">Cancelar</button>
            <button type="button" id="btn-remap-apply" class="primary">✓ Aplicar cambios</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(el);
    this.modalEl = el;

    this.reverbPill = el.querySelector("#remap-reverb-pill");
    this.selTpl = el.querySelector("#sel-remap-tpl");
    this.selColors = el.querySelector("#sel-remap-colors");
    this.btnSuggest = el.querySelector("#btn-remap-suggest");
    this.btnReset = el.querySelector("#btn-remap-reset");
    this.summaryPill = el.querySelector("#remap-summary-pill");
    this.chkShowEmpty = el.querySelector("#chk-remap-show-empty");
    this.tbody = el.querySelector("#remap-tbody");
    this.chkApplyColors = el.querySelector("#chk-remap-apply-colors");
    this.pendingNote = el.querySelector("#remap-pending-note");
    this.btnApply = el.querySelector("#btn-remap-apply");

    this._populateSelects();
    this._bindEvents();
  }

  _populateSelects() {
    this.selTpl.innerHTML = "";
    Object.values(PROJECT_TEMPLATES).forEach((tpl) => {
      const opt = document.createElement("option");
      opt.value = tpl.id;
      opt.textContent = tpl.name;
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
    this.modalEl.querySelector("#btn-close-remap").addEventListener("click", close);
    this.modalEl.querySelector("#btn-remap-cancel").addEventListener("click", close);
    this.modalEl.addEventListener("click", (e) => {
      if (e.target === this.modalEl && !this._busy) close();
    });

    this.btnSuggest.addEventListener("click", () => this.generateSuggestions());
    this.btnReset.addEventListener("click", () => {
      this._initDraftsFromStore();
      this.renderTable();
    });
    this.chkShowEmpty.addEventListener("change", () => this.renderTable());
    this.selTpl.addEventListener("change", () => this.renderTable());
    this.modalEl.querySelectorAll('input[name="remap-apply-mode"]').forEach((r) => {
      r.addEventListener("change", () => this._updatePendingNote());
    });
    this.chkApplyColors.addEventListener("change", () => this._updatePendingNote());
    this.btnApply.addEventListener("click", () => this.applyChanges());
  }

  isOpen() {
    return Boolean(this.modalEl && !this.modalEl.classList.contains("hidden"));
  }

  open() {
    this.selColors.value = store.settings.colorTemplate || "art_of_mixing";
    this.chkShowEmpty.checked = !store.settings.hideEmptyTracks;
    this.chkApplyColors.checked = false;
    const modeIdentity = this.modalEl.querySelector('input[name="remap-apply-mode"][value="identity"]');
    if (modeIdentity) modeIdentity.checked = true;

    this._initDraftsFromStore();
    this._updateReverbBadge();
    this.modalEl.classList.remove("hidden");
    this.renderTable();
  }

  close() {
    if (this._busy) return;
    this.modalEl?.classList.add("hidden");
  }

  _updateReverbBadge() {
    const returns = store.reverbReturns || [];
    const connected = returns.filter((r) => r.connected);
    if (connected.length > 0) {
      this.reverbPill.textContent = connected
        .map((r) => `Ret ${r.letter}: ${r.adapterName || r.deviceName}`)
        .join(" · ");
    } else if (store.reverbInfo?.connected) {
      this.reverbPill.textContent = `${store.reverbInfo.returnLetter}: ${store.reverbInfo.adapterName || store.reverbInfo.deviceName}`;
    } else {
      this.reverbPill.textContent = "Sin Reverb en Returns";
    }
  }

  _initDraftsFromStore() {
    this.drafts.clear();
    for (const t of store.tracks) {
      const vgVal = t.vGroupId ? `id:${t.vGroupId}` : "";
      this.drafts.set(t.id, {
        role: t.role || "other",
        vGroupValue: vgVal,
        isReference: Boolean(t.isReference),
        reason: "",
        origRole: t.role || "other",
        origVGroupValue: vgVal,
        origIsReference: Boolean(t.isReference),
      });
    }
  }

  _getTemplateGroupOptions() {
    const tpl = PROJECT_TEMPLATES[this.selTpl.value] || PROJECT_TEMPLATES.rock_alt;
    const existingNames = new Set(store.virtualGroups.map((g) => g.name.trim().toLowerCase()));
    const tplGroups = new Set();
    for (const tr of tpl.tracks) {
      if (tr.vGroupName && !existingNames.has(tr.vGroupName.trim().toLowerCase())) {
        tplGroups.add(tr.vGroupName.trim());
      }
    }
    return {
      existing: store.virtualGroups,
      templateNew: Array.from(tplGroups),
      roleToGroupName: new Map(
        tpl.tracks.filter((x) => x.vGroupName).map((x) => [x.role, x.vGroupName.trim()])
      ),
    };
  }

  _resolveGroupValueForName(groupName) {
    if (!groupName) return "";
    const lower = groupName.trim().toLowerCase();
    const existing = store.virtualGroups.find((g) => g.name.trim().toLowerCase() === lower);
    if (existing) return `id:${existing.id}`;
    return `new:${groupName.trim()}`;
  }

  generateSuggestions() {
    const tpl = PROJECT_TEMPLATES[this.selTpl.value] || PROJECT_TEMPLATES.rock_alt;
    const tplRoles = new Set(tpl.tracks.map((x) => x.role));
    const colorMap = resolveColorTemplateMap(this.selColors.value, store.settings.customRoleColors);
    const { roleToGroupName } = this._getTemplateGroupOptions();

    for (const t of store.tracks) {
      const d = this.drafts.get(t.id);
      if (!d) continue;

      if (t.isGroup) {
        d.role = "bus";
        d.isReference = false;
        d.vGroupValue = "";
        d.reason = d.role !== d.origRole ? "Bus Ableton" : "";
        continue;
      }

      const normName = normalizeTokens(t.name);
      const busTrack = t.groupId ? store.getTrackById(t.groupId) : null;
      const busNorm = busTrack ? normalizeTokens(busTrack.name) : "";
      const reasons = [];

      // 1) Detectar Pista de Referencia
      if (REFERENCE_NAME_RE.test(normName)) {
        d.isReference = true;
        d.role = "other";
        d.vGroupValue = "";
        d.reason = "Nombre sugiere Referencia";
        continue;
      }

      // 2) Detectar Rol por nombre parcial (pista + contexto de Bus padre)
      let matchedRole = null;
      for (const rule of PARTIAL_ROLE_RULES) {
        if (rule.re.test(normName)) {
          matchedRole = rule.role;
          reasons.push("Nombre parcial");
          break;
        }
      }

      // Contexto adicional si el nombre tenía "L"/"R" y el Bus dice "Guitars"
      if (!matchedRole && busNorm) {
        if (/(gtr|guitar|guit)/i.test(busNorm)) {
          if (/\b(l|left|izq)\b/i.test(normName)) matchedRole = "rhythm_gtr_l";
          else if (/\b(r|right|der)\b/i.test(normName)) matchedRole = "rhythm_gtr_r";
          else matchedRole = "guitar";
          reasons.push("Bus padre");
        } else if (/(vox|vocal|voz|coro)/i.test(busNorm)) {
          matchedRole = /(back|bgv|coro|harm)/i.test(normName) ? "backing_vox" : "lead_vox";
          reasons.push("Bus padre");
        } else if (/(drum|bata|perc)/i.test(busNorm)) {
          matchedRole = "drums";
          reasons.push("Bus padre");
        }
      }

      // 3) Fallback por cercanía de color contra la paleta (priorizando roles del template guía)
      if (!matchedRole && t.colorHex) {
        let bestRole = null;
        let bestDist = Infinity;
        for (const [roleKey, roleHex] of Object.entries(colorMap)) {
          if (roleKey === "bus" || roleKey === "other") continue;
          const dist = hexDistance(t.colorHex, roleHex);
          const weighted = tplRoles.has(roleKey) ? dist * 0.85 : dist;
          if (weighted < bestDist) {
            bestDist = weighted;
            bestRole = roleKey;
          }
        }
        if (bestRole && bestDist < 72) {
          matchedRole = bestRole;
          reasons.push("Color similar");
        }
      }

      if (matchedRole && ROLES[matchedRole]) {
        d.role = matchedRole;
      }

      // 4) Sugerir Grupo Virtual del Template guía si la pista no tiene grupo aún
      if (!d.vGroupValue && !d.isReference) {
        const suggestedGroup = roleToGroupName.get(d.role);
        if (suggestedGroup) {
          d.vGroupValue = this._resolveGroupValueForName(suggestedGroup);
          if (!reasons.includes("Template")) reasons.push("Grupo del template");
        }
      }

      const changed =
        d.role !== d.origRole ||
        d.vGroupValue !== d.origVGroupValue ||
        d.isReference !== d.origIsReference;
      d.reason = changed ? reasons.join(" + ") || "Sugerido" : "";
    }

    this.renderTable();
  }

  renderTable() {
    this.tbody.innerHTML = "";
    const showEmpty = Boolean(this.chkShowEmpty.checked);
    const visibleTracks = store.tracks.filter((t) => showEmpty || !t.isEmpty);
    const { existing, templateNew } = this._getTemplateGroupOptions();

    if (visibleTracks.length === 0) {
      const tr = document.createElement("tr");
      tr.innerHTML = `<td colspan="5" style="text-align:center; padding:18px; opacity:0.75;">No hay pistas visibles para remapear.</td>`;
      this.tbody.appendChild(tr);
      this.summaryPill.textContent = "0 pistas";
      this._updatePendingNote();
      return;
    }

    for (const t of visibleTracks) {
      const d = this.drafts.get(t.id);
      if (!d) continue;

      const isChanged =
        d.role !== d.origRole ||
        d.vGroupValue !== d.origVGroupValue ||
        d.isReference !== d.origIsReference;

      const tr = document.createElement("tr");
      if (isChanged) tr.classList.add("remap-row-changed");
      if (d.isReference) tr.classList.add("remap-row-ref");

      // Columna 1: Pista + dispositivos detectados
      const tdTrack = document.createElement("td");
      const busParent = t.groupId ? store.getTrackById(t.groupId) : null;
      const eqLabel = t.eq?.hasDevice ? (t.eq.adapterName || t.eq.deviceName || "EQ") : null;
      const dynLabel = t.dynamics?.hasDevice ? (t.dynamics.adapterName || t.dynamics.deviceName || "CMP") : null;

      const topLine = document.createElement("div");
      topLine.className = "remap-track-main";
      const sw = document.createElement("span");
      sw.className = "track-swatch";
      sw.style.background = t.colorHex;
      const nm = document.createElement("span");
      nm.className = "remap-track-name";
      nm.textContent = (t.isGroup ? "📁 " : "") + t.name;
      topLine.append(sw, nm);

      const metaLine = document.createElement("div");
      metaLine.className = "remap-track-meta";
      if (busParent) {
        const b = document.createElement("span");
        b.className = "remap-tag";
        b.textContent = `📁 ${busParent.name}`;
        metaLine.appendChild(b);
      }
      if (eqLabel) {
        const b = document.createElement("span");
        b.className = "eq-badge";
        b.textContent = eqLabel;
        metaLine.appendChild(b);
      }
      if (dynLabel) {
        const b = document.createElement("span");
        b.className = "dyn-badge" + (t.dynamics?.hasSidechain ? " is-sc" : "");
        b.textContent = dynLabel + (t.dynamics?.hasSidechain ? " SC" : "");
        metaLine.appendChild(b);
      }
      if (t.isEmpty) {
        const b = document.createElement("span");
        b.className = "remap-tag";
        b.textContent = "vacía";
        metaLine.appendChild(b);
      }
      tdTrack.append(topLine, metaLine);

      // Columna 2: Rol
      const tdRole = document.createElement("td");
      const selRole = document.createElement("select");
      selRole.className = "remap-select";
      selRole.disabled = t.isGroup;
      Object.entries(ROLES).forEach(([k, cfg]) => {
        const opt = document.createElement("option");
        opt.value = k;
        opt.textContent = cfg.label;
        if (k === d.role) opt.selected = true;
        selRole.appendChild(opt);
      });
      selRole.addEventListener("change", () => {
        d.role = selRole.value;
        d.reason =
          d.role !== d.origRole || d.vGroupValue !== d.origVGroupValue || d.isReference !== d.origIsReference
            ? "Manual"
            : "";
        this.renderTable();
      });
      tdRole.appendChild(selRole);

      // Columna 3: Grupo Virtual
      const tdGroup = document.createElement("td");
      if (t.isGroup) {
        tdGroup.innerHTML = `<span class="remap-tag">Bus Ableton</span>`;
      } else {
        const selGrp = document.createElement("select");
        selGrp.className = "remap-select";
        const optNone = document.createElement("option");
        optNone.value = "";
        optNone.textContent = "— Sin grupo —";
        selGrp.appendChild(optNone);

        existing.forEach((g) => {
          const opt = document.createElement("option");
          opt.value = `id:${g.id}`;
          opt.textContent = `◈ ${g.name}`;
          if (d.vGroupValue === opt.value) opt.selected = true;
          selGrp.appendChild(opt);
        });

        templateNew.forEach((name) => {
          const opt = document.createElement("option");
          opt.value = `new:${name}`;
          opt.textContent = `+ Crear "${name}"`;
          if (d.vGroupValue === opt.value) opt.selected = true;
          selGrp.appendChild(opt);
        });

        selGrp.addEventListener("change", () => {
          d.vGroupValue = selGrp.value;
          d.reason =
            d.role !== d.origRole || d.vGroupValue !== d.origVGroupValue || d.isReference !== d.origIsReference
              ? "Manual"
              : "";
          this.renderTable();
        });
        tdGroup.appendChild(selGrp);
      }

      // Columna 4: Pista de Referencia
      const tdRef = document.createElement("td");
      tdRef.style.textAlign = "center";
      const chkRef = document.createElement("input");
      chkRef.type = "checkbox";
      chkRef.checked = Boolean(d.isReference);
      chkRef.disabled = t.isGroup;
      chkRef.title = "Marcar como Pista de Referencia (excluida de colisiones y métricas de mezcla)";
      chkRef.addEventListener("change", () => {
        d.isReference = chkRef.checked;
        d.reason =
          d.role !== d.origRole || d.vGroupValue !== d.origVGroupValue || d.isReference !== d.origIsReference
            ? (d.isReference ? "Marcada Referencia" : "Manual")
            : "";
        this.renderTable();
      });
      tdRef.appendChild(chkRef);

      // Columna 5: Sugerencia / Revertir
      const tdInfo = document.createElement("td");
      const infoWrap = document.createElement("div");
      infoWrap.className = "remap-info-cell";
      if (d.reason) {
        const pill = document.createElement("span");
        pill.className = "remap-suggest-pill";
        pill.textContent = d.reason;
        infoWrap.appendChild(pill);
      } else if (d.isReference) {
        const pill = document.createElement("span");
        pill.className = "ref-badge";
        pill.textContent = "REF";
        infoWrap.appendChild(pill);
      } else {
        const ok = document.createElement("span");
        ok.className = "muted-note";
        ok.style.margin = "0";
        ok.textContent = "—";
        infoWrap.appendChild(ok);
      }
      if (isChanged) {
        const rev = document.createElement("button");
        rev.type = "button";
        rev.className = "icon-btn";
        rev.textContent = "↺";
        rev.title = "Deshacer cambio en esta fila";
        rev.addEventListener("click", () => {
          d.role = d.origRole;
          d.vGroupValue = d.origVGroupValue;
          d.isReference = d.origIsReference;
          d.reason = "";
          this.renderTable();
        });
        infoWrap.appendChild(rev);
      }
      tdInfo.appendChild(infoWrap);

      tr.append(tdTrack, tdRole, tdGroup, tdRef, tdInfo);
      this.tbody.appendChild(tr);
    }

    const eqCount = visibleTracks.filter((t) => t.eq?.hasDevice).length;
    this.summaryPill.textContent = `${visibleTracks.length} pistas mostradas (${eqCount} con EQ)`;
    this._updatePendingNote();
  }

  _getSelectedMode() {
    return this.modalEl.querySelector('input[name="remap-apply-mode"]:checked')?.value || "identity";
  }

  _updatePendingNote() {
    let changedCount = 0;
    let refCount = 0;
    for (const d of this.drafts.values()) {
      if (d.role !== d.origRole || d.vGroupValue !== d.origVGroupValue || d.isReference !== d.origIsReference) {
        changedCount++;
      }
      if (d.isReference) refCount++;
    }
    const mode = this._getSelectedMode();
    const colorTag = this.chkApplyColors.checked ? " + Colores" : "";
    const modeTag = mode === "positions" ? " + Pan/Vol/Send del template" : " (solo identidad)";
    this.pendingNote.textContent = `${changedCount} cambio(s) pendiente(s) · ${refCount} Ref${modeTag}${colorTag}`;
  }

  async applyChanges() {
    if (this._busy) return;
    this._busy = true;
    this.btnApply.disabled = true;
    const prevText = this.btnApply.textContent;
    this.btnApply.textContent = "Aplicando...";

    try {
      const mode = this._getSelectedMode();
      const applyColors = Boolean(this.chkApplyColors.checked);
      const tpl = PROJECT_TEMPLATES[this.selTpl.value] || PROJECT_TEMPLATES.rock_alt;
      const preset = PRESETS[tpl.presetKey] || PRESETS.visual_g_alt_rock;
      const colorMap = resolveColorTemplateMap(this.selColors.value, store.settings.customRoleColors);

      store.pushHistory(store.captureSnapshot());

      // Resolver o crear grupos virtuales elegidos
      const createdGroupIds = new Map();
      const resolveDraftVGroupId = (val) => {
        if (!val) return null;
        if (val.startsWith("id:")) return val.slice(3);
        if (val.startsWith("new:")) {
          const name = val.slice(4).trim();
          const key = name.toLowerCase();
          if (createdGroupIds.has(key)) return createdGroupIds.get(key);
          const existing = store.virtualGroups.find((g) => g.name.trim().toLowerCase() === key);
          if (existing) {
            createdGroupIds.set(key, existing.id);
            return existing.id;
          }
          const created = store.createVirtualGroup(name);
          createdGroupIds.set(key, created.id);
          return created.id;
        }
        return null;
      };

      if (mode === "positions") {
        const snap = store.captureSnapshot();
        snap.tracks = snap.tracks.map((entry) => {
          const live = store.getTrackById(entry.id);
          const d = this.drafts.get(entry.id);
          if (!live || !d) return entry;

          const nextRole = ROLES[d.role] ? d.role : entry.role;
          const roleCfg = ROLES[nextRole] || ROLES.other;
          const nextVGroup = live.isGroup ? null : resolveDraftVGroupId(d.vGroupValue);
          const nextRef = live.isGroup ? false : Boolean(d.isReference);
          const nextColor = applyColors && !live.isGroup && !nextRef && colorMap[nextRole]
            ? colorMap[nextRole]
            : entry.colorHex;

          if (live.locked || live.isGroup || nextRef) {
            return {
              ...entry,
              role: nextRole,
              vGroupId: nextVGroup,
              isReference: nextRef,
              colorHex: nextColor,
            };
          }

          const presetRoleCfg = preset.roles?.[nextRole];
          return {
            ...entry,
            role: nextRole,
            vGroupId: nextVGroup,
            isReference: nextRef,
            colorHex: nextColor,
            pan: presetRoleCfg ? presetRoleCfg.pan : entry.pan,
            vol: presetRoleCfg ? presetRoleCfg.vol : entry.vol,
            sendA: presetRoleCfg ? presetRoleCfg.sendA : entry.sendA,
            y: presetRoleCfg ? presetRoleCfg.y : roleCfg.defaultY,
            shape: presetRoleCfg?.shape || roleCfg.shape || entry.shape,
          };
        });

        await abletonService.applySnapshot(snap, {
          label: "Remapeando y aplicando template...",
          preserveMeta: !applyColors,
        });
      } else {
        for (const t of store.tracks) {
          const d = this.drafts.get(t.id);
          if (!d) continue;

          if (!t.isGroup) {
            const nextRole = ROLES[d.role] ? d.role : t.role;
            const roleCfg = ROLES[nextRole] || ROLES.other;
            if (nextRole !== t.role) {
              t.role = nextRole;
              t.y = clamp(roleCfg.defaultY + (t._lastEqYShift || 0), -HALF_H + 0.3, HALF_H - 0.3);
              t.shape = roleCfg.shape || "sphere";
            }
            t.vGroupId = resolveDraftVGroupId(d.vGroupValue);
            t.isReference = Boolean(d.isReference);
          }
        }

        if (applyColors) {
          for (const t of store.tracks) {
            if (t.locked || t.isGroup || t.isReference) continue;
            const hex = colorMap[t.role];
            if (hex) await abletonService.setTrackColor(t, hex, false);
          }
        }

        store.emit("groups");
        store.emit("snapshot-applied");
        store.emit("request-mix-analysis");
      }

      store.saveSessionNow();
      this.onApplied?.();
      this.close();
    } finally {
      this._busy = false;
      this.btnApply.disabled = false;
      this.btnApply.textContent = prevText;
    }
  }
}