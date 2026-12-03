# Owls 3D Mixer — Capacidades Reales (`v0.0.96`)

Mezclador espacial 3D en tiempo real para **Ableton Live** (Three.js + AbletonJS + Modo Demo) inspirado en *The Art of Mixing* y el *Virtual Mixer Concept* de David Gibson.

---

## 1. Vistas y Ejes 3D

| Vista | Uso |
| :--- | :--- |
| **Mix 3D** | Mapa espacial completo de pistas activas (excluye pistas `REF` del cálculo de colisiones/ocupación). |
| **Macro (Stems & Buses)** | Agrupa por Buses reales de Ableton y Grupos Virtuales de Owls. Doble clic o botón `⤢` entra en **Drill-Down** (hijas del Stem + fantasmas opcionales de contexto). `Esc` vuelve a Macro. |
| **EQ Window 3D** | Vista frontal de las 7 franjas de Gibson para editar `EQ Eight` / `Pro-Q 3` directamente en 3D (arrastrar X: Cut/Boost, `Shift+Drag`: Hz, Rueda: Q, Clic Der: On/Off). |

### Ejes Espaciales
* **Eje X (Izq ↔ Der):** Paneo estéreo real de Ableton Live (`-1..+1`).
* **Eje Y (Abajo ↔ Arriba, `20 Hz–20 kHz`):** Frecuencia dominante (medida con Auto-Scan o estimada por rol). Si la pista tiene `EQ Eight` / `Pro-Q 3`, mover en Y aplica **Tilt EQ** real en bandas `B6` (Low-Shelf `220 Hz`) y `B7` (High-Shelf `3.5 kHz`).
* **Eje Z (Frente ↔ Fondo):**
  * **Volumen (Gibson):** escala logarítmica real en dB (`-36 dB` a `+6 dB`, 6 Apparent Volume Levels).
  * **True Depth:** profundidad compuesta bidireccional (`Volumen + Send A / DRR`) + ajuste de aire en `B8` (`High-Shelf 8.5 kHz`).
  * **Reverb (Espacial):** eje Z mapeado directo a `Send A`.

---

## 2. Bancos, Escenas, Autoguardado y `.json`

* **Bancos rápidos `A / B / C / D`:**
  * Clic en banco vacío: guarda nueva versión sin pisar el banco actual.
  * Clic en otro banco guardado: preserva los cambios del banco saliente y carga el nuevo (protegiendo nombres, colores, grupos virtuales, locks y mediciones).
  * `Shift+Clic` o Clic Derecho: sobrescribe ese banco con la mezcla actual.
  * **`DRY`:** bypass instantáneo a mezcla neutra (`Pan C`, `0.0 dB`, `Send A 0%`, `EQ OFF`) con restauración exacta. Protege parámetros con automatización activa (`⚡Auto`) en Live.
* **Export / Import `.json`:** guarda y restaura los **4 bancos `A/B/C/D`**, `activeBank`, `snapshot`, `settings`, `reverb`, `scenes`, `scenesAutoEnabled`, `syncLocators`, `collapsedGroups`, `ignoredCollisions` y `refProfile`.
* **Autoguardado local por sesión:** huella determinista por nombres de pistas (con fallback >=70% similitud si renombrás/sumás pistas).
* **Mini-timeline de Escenas + `Sync Locators`:**
  * Cambia automáticamente entre bancos `A–D` según el compás durante Play (`Auto: ON`).
  * Sincronización bidireccional con `cue_points` (Locators) de Ableton Live (`🔗 Sync: ON`), con edición de compás por arrastre o teclado.

---

## 3. Sidebar, Grupos y Protección de Automatizaciones

* **Checkbox en cabecera de Grupo (`1-Group`):** selecciona/opera **únicamente el Bus/Grupo**, sin mezclar pistas hijas en la multi-selección.
* **Doble clic en el `div` del Grupo (real o virtual):** despliega y selecciona todas sus pistas hijas.
* **Mute (`M`) y Solo (`S`) en lote:** si tenés 2+ pistas seleccionadas, tocar `M` o `S` en cualquiera de ellas aplica a **toda la selección** al mismo tiempo (con un único paso de Undo). Además, en el Inspector tenés **`🔇 Mutear otras del grupo`** para aislar capas dentro de un mismo Bus/Grupo.
* **Renombrar Grupos y Pistas:** botón `✎` en Buses reales (renombra en Live) y Grupos Virtuales; doble clic en nombre de pista normal.
* **Clic derecho en zona vacía de Sidebar:** deselecciona la selección actual sin abrir menú contextual del navegador.
* **Protección `⚡Auto` (`automation_state`):** detecta y escucha en tiempo real automatizaciones activas en Live (`Volumen`, `Paneo`, `Send A`). Muestra el badge `⚡Auto` y evita que `Presets` o `DRY` pisen esos parámetros sin confirmación.

---

## 4. Audio Real, Auto-Scan, Alertas y Diagnóstico vs `REF`

* **Audio Real (Web Audio API):** captura vía Loopback del sistema o archivo local (LUFS Momentary/Short-Term K-weighted, True Peak, Crest Factor, Correlación, Ancho M/S, RTA 48 pts y 7 bandas Gibson).
* **Auto-Scan espectral sin sangrado:** solea pista por pista (`settleMs: 280 ms` + flush completo de `smoothingTimeConstant` y buffers entre pistas), detecta pistas en silencio (`Re-escanear pendientes` y `🔁 Loop`) y actualiza la huella real de cada pista.
* **Mini-RTA de 7 bandas en Inspector:** muestra la huella medida `SUB` a `AIR` de la pista seleccionada sin re-solear.
* **Alertas Psicoacústicas Reales (1-Clic):**
  * **Colisiones / Enmascaramiento (Solar Eclipse 7 bandas):** carve quirúrgico en `EQ Eight`/`Pro-Q` (protegiendo siempre `B6/B7` de `Tilt Y` y `B8` de `Air Z`), separación en Pan (BMLD) o ducking con `Compressor`.
  * **Fase / Cancelación Mono (`correlation < 0.05`):** botón 1-clic para reducir `Stereo Width` vía `Utility` nativo.
  * **Sub inesperado (`<150 Hz` en roles agudos/medios):** botón 1-clic para insertar `HPF` limpio en `B1`.
  * **Clipping (`peakDb >= -0.2 dBFS`):** botón 1-clic `⬇ −2.0 dB` (respetando `⚡Auto` y `locked`).
* **Botón `MONO` en Master/HUD:** alterna escucha mono en 1 clic controlando el botón `Mono` de un `Utility` nativo en el Master Track de Live.
* **Captura y Diagnóstico vs `REF` (1-Clic):** captura la curva y métricas de tu pista de referencia y señala los desvíos en dB por banda junto a las pistas responsables exactas con acción 1-clic.

---

## 5. Matriz de Plugins Soportados

| Categoría | Plugin | Nivel de Soporte en `v0.0.96` |
| :--- | :--- | :--- |
| **EQ (Nativo)** | **Ableton `EQ Eight`** | **Completo** (`B1–B5` Carve/HPF/Quick EQ, `B6–B7` Tilt Y protegidas, `B8` Air Z, EQ Window 3D). |
| **EQ (Nativo)** | **Ableton `EQ Three`** | **Soportado** (Low/Mid/High gain + Tilt Y básico). |
| **EQ (Externo)** | **FabFilter `Pro-Q 3`** | **Soportado** (requiere mapear Bandas 1–8 con *Configure* en Live). |
| **Dinámica (Nativo)** | **Ableton `Compressor`** | **Completo** (Slider *Fijar plano Z / Threshold*, Ducking, lectura `S/C On` y ajuste `S/C Mix`/`S/C Gain` si SC está activo). |
| **Dinámica (Nativo)** | **Ableton `Glue Compressor`** | **Completo** (Slider *Fijar plano Z / Threshold en dB*, Ducking, lectura `S/C On` y ajuste SC si está activo). |
| **Utilidad (Nativo)** | **Ableton `Utility`** | **Completo** (`Stereo Width` por pista para alertas de fase + `MONO Check` en Master Track). |
| **Reverb (Nativo)** | **Ableton `Reverb` / `Hybrid Reverb`** | **Completo** en Returns (`Decay` + `Pre-Delay`, selector multi-Return). |
| **Reverb (Externo)** | **FabFilter `Pro-R / Pro-R 2`**, **Valhalla** | **Soportado** en Returns (`Decay/Space` + `Pre-Delay`). |
| **Solo lectura** | `Multiband Dynamics`, `Limiter`, externos sin adapter (ej. `Pro-C`) | **Solo lectura / manual** (no promete control automático). |

---

## 6. Buenas Prácticas en Ableton Live

1. **Fade-ins y automatizaciones de volumen con `Utility`:** si automatizás el fader principal de una pista, Owls la marcará como `⚡Auto` y la protegerá. Si querés automatizar fade-ins o rides y **a la vez** seguir moviendo la pista libremente en el eje Z de Owls, poné un `Utility` al final de la cadena y automatizá su `Gain` dejando el fader del track libre.
2. **Sidechain en `Compressor` / `Glue Compressor`:** el Live Object Model (LOM) no expone el selector `Audio From` para rutear sidechain desde afuera. Activá `Sidechain` y elegí la pista disparadora una sola vez en Ableton; Owls detectará automáticamente el estado `SC` en vivo y habilitará el control de cantidad/Threshold.
3. **`MONO Check` instantáneo:** agregá un `Utility` nativo al **Master Track** de tu plantilla de Live (con `Mono` apagado) y tocá `↻`. El botón `MONO` del HUD quedará vinculado en ambos sentidos.

---

## 7. Atajos Principales

* **Viewport 3D:** Arrastrar esfera `X/Z` · `Shift+Drag` eje `Y` (Tilt EQ) · Rueda sobre esfera: `Send A` · Doble clic en esfera: Focus+Solo · `1 / 2 / 3`: cámaras Iso/Front/Top · `Espacio`: Play/Pause · `Ctrl+Z` / `Ctrl+Y`: Undo/Redo · `Esc`: cerrar/salir de Drill-Down/deseleccionar.
* **Sidebar:** `Ctrl+F`: buscar pista · Clic derecho en vacío: deseleccionar · Doble clic en Grupo: seleccionar hijas · Checkbox en Grupo: solo el Bus · Doble clic en slider: valor neutro.
* **Skins incluidas (`⚙ Opciones`):** Gibson Dark, Art of Mixing '97 (Win98/SGI), Winamp 2.91 Classic, Ableton Live 12 Dark, Macintosh Classic (OS 8), YouTube Classic (2011–2013) y **Ubuntu Desktop (Yaru Dark)**.

---

## 8. Checklist Pre-`v0.1.0`

- [x] Bancos `A/B/C/D` + `DRY` + `.json` íntegro y switch sin pérdida de metadata.
- [x] Timeline de Escenas + `Sync Locators` (`cue_points`) estable tras `scanAll()`.
- [x] Auto-Scan espectral sin sangrado (`280 ms` + flush FFT) y `roles.js` priorizado.
- [x] Protección de `Tilt Y` (`B6/B7`) en `EQ Eight` + consola sin 404.
- [x] UX Sidebar completa (Bus exclusivo, doble clic hijas, `M`/`S` en lote, renombrar grupos, clic derecho deseleccionar, protección `⚡Auto`).
- [x] Alertas reales (Fase/Mono, Sub inesperado + HPF, Clipping), `MONO Check` Master, Mini-RTA Inspector y Diagnóstico vs `REF` en 1 clic.
- [x] Foco 100% nativo en dinámica (`Compressor` / `Glue Compressor` + indicador `Crest Factor` + lectura/ajuste SC).
- [ ] Prueba de sesión completa de principio a fin en `v0.0.96` (Live 11/12 + Modo Demo + 7 skins) antes de etiquetar `v0.1.0`.