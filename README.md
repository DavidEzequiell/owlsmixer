# 🦉 Owls 3D Mixer (`v0.0.91`)

Mezclador visual 3D en tiempo real para **Ableton Live** basado en los principios de *The Art of Mixing* de David Gibson. Corre en el navegador vía **AbletonJS** (y también incluye **Modo Demo / Sandbox** offline) sincronizando bidireccionalmente paneo, volumen, envíos, EQ, colores, nombres y transporte con tu sesión de Live.

---

## ✨ Novedades principales (`v0.0.8` → `v0.0.91`)

- **Interfaz estilo DAW, Master Meter L/R & Dock limpio:** Menús superiores organizados (*Archivo* con perfiles recientes y `.json`, *Edición*, *Ventanas*, *⚙ Opciones* categorizadas, *Ayuda* / *Acerca de* con homenaje VHS '97), popover compacto `? Atajos`, vúmetro **Master L/R** en barra superior, `DRY` en el dock inferior y `❄ Congelar pulso meters` dentro de `👁 Capas ▾`.
- **Interacción 3D fina:** La rueda del mouse solo edita parámetros de una esfera si **ya está seleccionada** (si no, hace zoom normal); clic en el fondo vacío deselecciona; **doble clic** en una o varias esferas activa **Focus + Solo temporal** (clic derecho en el fondo o `Esc` restaura cámara y Solos previos); **menú contextual** con clic derecho sobre cualquier esfera; y jaula visual `🔒` para pistas bloqueadas.
- **Sidebar reordenable, Buses unificados & Pistas vacías:** Bloques arrastrables (`⋮⋮`) con orden persistente, cabecera unificada Bus/Grupo, **grupos virtuales no destructivos** (las pistas permanecen también en su Bus real de Ableton), buscador `Ctrl+F`, feedback detallado en `⚡ Quick EQ Gibson` y opción en Preferencias para **ocultar pistas vacías automáticamente**.
- **Panel `Espacio & LUFS` rediseñado (anti-loop):** Separación entre métricas/balance espectral en 4 bandas y el asistente de colisiones, con preview explícita de acciones (`✂ EQ`, `↔ Pan origen → destino`, `⬇ Duck`), botón `⇄ Invertir` prioridad, atenuación para pistas de ambiente/reverb y botón `✕` para ignorar choques intencionales.
- **Escenas / Timeline & Reverb Multi-Return:** Compás editable/arrastrable (`C.40`), mini-timeline visual con cabezal en vivo, toggle **`🔗 Sync` de Locators** con Ableton Live, soporte para **FabFilter Pro-R / Pro-R 2** y selector de **múltiples Return Tracks**.
- **SVGs por rol adaptados por Skin & 6 Skins completos:** Iconos vectoriales en la cara frontal de cada esfera adaptados al estilo de cada skin (*Gibson Dark*, *Art of Mixing '97*, *Winamp 2.91 Classic*, *Ableton Live 12*, *Macintosh Classic* y *YouTube Classic 2011–2013*), templates de color sincronizados con `color_index` de Live, presets relativos, calidad gráfica 3D (*Rendimiento / Balanceado / Studio Ultra*) y autoguardado por sesión.

---

## 🎛️ Funcionalidades clave

- **Escenario 3D calibrado (X / Y / Z):**
  - **X:** Paneo (`L ↔ R`).
  - **Y:** Frecuencia (`20 Hz – 20 kHz`) con Tilt EQ en vivo sobre EQ Eight / Pro-Q / EQ Three.
  - **Z:** 3 modos conmutables — *Gibson* (6 niveles logarítmicos en dB), *True Depth* (Volumen + Reverb inverso + Aire High-Shelf) y *Espacial* (Send A).
- **EQ Window 3D (`E`) & Quick EQ:** Edición visual de las 7 franjas de Gibson directamente sobre Ableton EQ Eight / FabFilter Pro-Q + recetas base por rol.
- **Motor Psicoacústico (`Espacio & LUFS`):** Estimador Short-Term LUFS del Master por envolvente, ocupación de la caja 3D, detección de enmascaramiento (*Solar Eclipse* en escala Bark + BMLD + DRR) y carving quirúrgico en EQ / Pan / Sidechain Compressor.
- **Bancos `A / B / C / D`, Escenas / Timeline y Snapshots `.json`:** Guardá hasta 4 mezclas, automatizá cambios por compás/Locators de Ableton y exportá o cargá sesiones completas.
- **Auto-Size & Modo Demo:** Escala dinámica por Crest Factor + cortes `<300 Hz`, más sesión Sandbox interactiva para probar todo sin Ableton abierto.

---

## 🚀 Instalación rápida (AbletonJS) y Modo Demo

1. Instalá y activá el Remote Script **AbletonJS** en Ableton Live (`Preferencias → Link, Tempo & MIDI`).
2. Copiá esta carpeta dentro de `AbletonJS/static/owlsmixer/`.
3. Abrí tu proyecto en Ableton Live y entrá desde el navegador a la URL local servida por AbletonJS (ej. `http://localhost:9001/owlsmixer/`).
4. *(Sin Ableton)* Desde la pantalla de inicio o agregando `?demo=1` a la URL podés usar el **Modo Demo / Sandbox** completo.
5. *(Opcional)* Si querés usar las referencias de página de los Presets, colocá tu PDF en `owlsmixer/assets/art_of_mixing.pdf`.

---

## 🗺️ Rumbo a `v0.1.0` & `v0.2.0`

- **`v0.0.92` *(si aplica)*:** Ajustes puntuales tras testing de `v0.0.91` en mezcla real con Ableton Live.
- **`v0.1.0` — Modo Macro (Buses & Stems en 3D):** Vista Macro para posicionar Buses/Stems principales en 3D con *drill-down* / expansión de sub-pistas sin saturar sesiones grandes y detección de colisiones Macro vs Micro.
- **`v0.2.0` — Puente VST3 / C++ (JUCE):** Medición real de audio PCM y espectro FFT por pista para reemplazar las estimaciones por envolvente de `output_meter` de AbletonJS.
