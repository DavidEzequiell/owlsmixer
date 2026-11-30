# 🦉 Owls 3D Mixer (`v0.0.93`)

Mezclador visual 3D en tiempo real para **Ableton Live** basado en los principios de *The Art of Mixing* de David Gibson. Corre en el navegador vía **AbletonJS** (y también incluye **Modo Demo / Sandbox** offline) sincronizando bidireccionalmente paneo, volumen, envíos, EQ, colores, nombres y transporte con tu sesión de Live.

---

## ✨ Novedades (`v0.0.92` → `v0.0.93`)

### `v0.0.93` — Modo Macro (Buses & Stems)
- **Vista Macro (`Mix 3D` | `Macro` | `EQ Window`):** En **Macro**, colapsa pistas hijas y muestra en el escenario 3D únicamente **Buses reales de Ableton** (con anillo orbital y conteo de pistas), **Grupos Virtuales** sintetizados por promedio ponderado en tiempo real, pistas sueltas y la pista **`REF`** diferenciada.
- **Control bidireccional en Macro:** Mover/editar un **Bus real** controla directo el Bus en Live preservando el balance interno de sus hijas; mover un **Grupo Virtual** aplica un **delta proporcional/relativo** a sus pistas hijas desbloqueadas (respetando `🔒` e `isReference`) con soporte completo de **`Ctrl+Z` / `Ctrl+Y`**.
- **Drill-Down + Fantasmas de Contexto:** Doble clic sobre una Macro-esfera (o botón `⤢` / `Entrar / Expandir Stem` desde Sidebar, Inspector o menú contextual) abre ese Stem puntual en el cubo 3D con barra breadcrumb (`← Volver a Macro` / `Esc`) y opción de ver el resto de los Stems como **fantasmas semitransparentes no interactivos** de fondo.
- **Coherencia Psicoacústica Macro vs Micro:** `Espacio & LUFS` evita el doble conteo entre Buses e hijas; en **Macro** analiza colisiones y balance entre Stems/Buses, y en **Drill-Down** analiza las pistas hijas del Stem con alertas cruzadas (`vs Stem`) contra los demás Buses.
- **Quick `⇄ A/B Ref`:** Botón rápido junto a los Bancos `A–D` (visible cuando existe una pista `🎯 Ref`) para alternar en 1 clic entre escuchar la mezcla o la Referencia en Solo sin perder tus Solos/Mutes previos.

### `v0.0.92` — Templates, Remap, Referencia (`REF`) & Adapters
- **Nuevo Proyecto desde Template:** Creación guiada de pistas Audio/MIDI en Live sets vacíos (con desvío a Remap si ya hay contenido) y equivalencia en Modo Demo.
- **Asistente Remapear Pistas:** Tabla editable con plugins detectados (`EQ` / `Pro-Q` / `EQ3` / `CMP` / `SC` / `Reverb`), sugerencias inteligentes y modo seguro (solo identidad visual/roles) u opt-in para aplicar posiciones del template.
- **Pista de Referencia (`🎯 Ref`):** Badge `REF`, persistencia en autoguardado/snapshots y exclusión estricta de colisiones, ocupación 3D, presets y `DRY`.
- **Adapters & Coherencia 3D:** Soporte bidireccional en **FabFilter Pro-Q 3** (`Used + Enabled` y 9 shapes), **Pro-R / Pro-R 2**, **EQ Three**, detección de VSTs sin `Configure`, separación real entre `Aire Z` y `Tilt Y`, y slots seguros para `Carve`.

---

## 🎛️ Funcionalidades clave

- **Escenario 3D calibrado (X / Y / Z) + Modo Macro:**
  - **X:** Paneo (`L ↔ R`).
  - **Y:** Frecuencia (`20 Hz – 20 kHz`) con Tilt EQ en vivo sobre EQ Eight / FabFilter Pro-Q / EQ Three.
  - **Z:** 3 modos conmutables — *Gibson* (6 niveles logarítmicos en dB), *True Depth* (Volumen + Reverb inverso + Aire High-Shelf) y *Espacial* (Send A).
  - **Macro & Drill-Down:** Navegación por Stems/Buses en sesiones grandes con fantasmas de contexto y edición granular por Bus.
- **Interfaz DAW, Skins & Sidebar:** Menús superiores estilo DAW, Master Meter L/R, 6 Skins (*Gibson Dark*, *Art of Mixing '97*, *Winamp 2.91*, *Ableton Live 12*, *Macintosh Classic*, *YouTube Classic*), bloques reordenables, buscador `Ctrl+F`, Focus + Solo temporal (doble clic) y menú contextual sobre esferas.
- **EQ Window 3D (`E`) & Quick EQ:** Edición visual de las 7 franjas de Gibson directamente sobre Ableton EQ Eight / FabFilter Pro-Q + recetas base por rol.
- **Motor Psicoacústico (`Espacio & LUFS`):** Estimador Short-Term LUFS del Master por envolvente, ocupación de la caja 3D, detección de enmascaramiento (*Solar Eclipse* en escala Bark + BMLD + DRR) y carving quirúrgico en EQ / Pan / Sidechain Compressor.
- **Bancos `A / B / C / D`, `⇄ A/B Ref`, `DRY`, Escenas / Timeline & Snapshots `.json`:** Guardá hasta 4 mezclas, compará contra tu referencia, automatizá cambios por compás/Locators de Ableton y exportá o cargá sesiones con autoguardado local por proyecto.
- **Auto-Size & Modo Demo:** Escala dinámica por Crest Factor + cortes `<300 Hz`, más sesión Sandbox interactiva para probar todo sin Ableton abierto.

---

## 🚀 Instalación rápida (AbletonJS) y Modo Demo

1. Instalá y activá el Remote Script **AbletonJS** en Ableton Live (`Preferencias → Link, Tempo & MIDI`).
2. Copiá esta carpeta dentro de `AbletonJS/static/owlsmixer/`.
3. Abrí tu proyecto en Ableton Live y entrá desde el navegador a la URL local servida por AbletonJS (ej. `http://localhost:9001/owlsmixer/`).
4. *(Sin Ableton)* Desde la pantalla de inicio o agregando `?demo=1` a la URL podés usar el **Modo Demo / Sandbox** completo.
5. *(Opcional)* Si querés usar las referencias de página de los Presets, colocá tu PDF en `owlsmixer/assets/art_of_mixing.pdf`.

---

## 🗺️ Rumbo a `v0.0.94` & `v0.2.0`

- **`v0.0.94` — Captura de audio real (Web Audio Loopback):** Análisis espectral/FFT y medición LUFS real sobre señal capturada en el navegador, comparación espectral contra Pista de Referencia (`REF`) y Auto-Scan.
- **`v0.2.0` — Puente VST3 / C++ (JUCE):** Medición real de audio PCM y espectro FFT por pista directamente desde el DAW para reemplazar las estimaciones por envolvente de `output_meter` de AbletonJS.