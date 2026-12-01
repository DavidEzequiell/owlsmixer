# 🦉 Owls 3D Mixer (`v0.0.94`)

Mezclador visual 3D en tiempo real para **Ableton Live** basado en los principios de *The Art of Mixing* de David Gibson. Corre en el navegador vía **AbletonJS** (y también incluye **Modo Demo / Sandbox** offline) sincronizando bidireccionalmente paneo, volumen, envíos, EQ, colores, nombres y transporte con tu sesión de Live, ahora con **análisis de audio real vía Web Audio API**.

---

## ✨ Novedades (`v0.0.93` → `v0.0.94`)

### `v0.0.94` — Audio Real, Comparativa REF y Auto-Scan Espectral
- **Captura de Audio Real (`audioAnalyzerService.js`):** Selector de entrada en **Opciones (`⚙`) → Audio Real** (Loopback de interfaz, VoiceMeeter B1, Stereo Mix o archivo de audio local para pruebas) con `echoCancellation / noiseSuppression / autoGainControl: false` y estéreo real L/R (`ChannelSplitterNode(2)` + `AnalyserNode` FFT 8192 + Mid/Side FFT 4096 + ponderación K).
- **Telemetría `🎙 LIVE` en tiempo real:** El HUD Master Meter y `Espacio & LUFS` priorizan **Short-Term / Momentary LUFS reales**, **True Peak**, **Crest Factor**, **Correlación**, **Ancho Mid/Side** y espectro RTA + **7 bandas de Gibson** cuando el Audio Real está conectado (con fallback automático a envolvente LOM cuando está desconectado).
- **Comparativa Real contra Pista de Referencia (`📸 Capturar REF`):** Captura y guarda la huella acústica promedio de tu `REF` (activando/restaurando `⇄ A/B Ref` automáticamente si tenés una pista marcada), superpone su **curva fantasma** en `Espacio & LUFS` y `EQ Window 3D`, ofrece igualación de nivel (`≈ Nivel: Igualado / Real`) y muestra diferencias en dB por las 7 bandas + Δ LUFS, Crest y ancho estéreo por banda.
- **Auto-Scan Espectral Real por Pista / Bus (`🎙 Escanear Pista` / `🎙 Auto-Scan Activo`):** Verifica reproducción, guarda/restaura Solos y Mutes sin ensuciar `Ctrl+Z`, solea pista por pista con ventana de asentamiento y captura real (ignorando pistas en silencio sin pisar mediciones previas) y persiste `measuredProfile` (centroide real en Y, dispersión en octavas, ancho M/S horizontal y Crest Factor real). Los ajustes posteriores de Tilt Y / EQ Eight / Pro-Q 3 / Pan / Fader se suman encima de esa base real (`🎙 Medido` vs `~ Estimado`).

### `v0.0.93` — Modo Macro (Buses & Stems)
- **Vista Macro (`Mix 3D` | `Macro` | `EQ Window`):** Muestra Buses reales de Ableton y Grupos Virtuales sintetizados por promedio ponderado en tiempo real, con control bidireccional, Drill-Down + fantasmas de contexto, coherencia psicoacústica Macro vs Micro y **`⇄ A/B Ref`**.

---

## 🎛️ Funcionalidades clave

- **Escenario 3D calibrado (X / Y / Z) + Modo Macro:**
  - **X:** Paneo (`L ↔ R`) + ancho horizontal real por Mid/Side medido.
  - **Y:** Frecuencia (`20 Hz – 20 kHz`) con base espectral real medida (`🎙 Medido`) y Tilt EQ en vivo sobre EQ Eight / FabFilter Pro-Q / EQ Three.
  - **Z:** 3 modos conmutables — *Gibson* (6 niveles logarítmicos en dB), *True Depth* (Volumen + Reverb inverso + Aire High-Shelf) y *Espacial* (Send A).
- **Audio Real & Comparativa `REF`:** Loopback en vivo sin Max for Live, analizador RTA + 7 bandas, captura de referencia con curva fantasma (en panel y EQ Window 3D) y Auto-Scan por pista, selección o Stem.
- **Interfaz DAW, Skins & Sidebar:** Menús superiores estilo DAW, Master Meter L/R (`🎙 LIVE`), 6 Skins (*Gibson Dark*, *Art of Mixing '97*, *Winamp 2.91*, *Ableton Live 12*, *Macintosh Classic*, *YouTube Classic*), bloques reordenables, buscador `Ctrl+F`, Focus + Solo temporal y menú contextual sobre esferas.
- **EQ Window 3D (`E`) & Quick EQ:** Edición visual de las 7 franjas de Gibson directamente sobre Ableton EQ Eight / FabFilter Pro-Q + superposición de espectro Live y `REF`.
- **Motor Psicoacústico (`Espacio & LUFS`):** Ocupación de la caja 3D, enmascaramiento (*Solar Eclipse* en escala Bark + BMLD + DRR) alimentado por dispersión real medida y carving quirúrgico en EQ / Pan / Sidechain Compressor.
- **Bancos `A / B / C / D`, `⇄ A/B Ref`, `DRY`, Escenas / Timeline & Snapshots `.json`:** Guardá hasta 4 mezclas, automatizá cambios por compás/Locators y exportá o cargá sesiones con autoguardado local.

---

## 🚀 Instalación rápida (AbletonJS), Loopback y Modo Demo

1. Instalá y activá el Remote Script **AbletonJS** en Ableton Live (`Preferencias → Link, Tempo & MIDI`).
2. Copiá esta carpeta dentro de `AbletonJS/static/owlsmixer/`.
3. Abrí tu proyecto en Ableton Live y entrá desde el navegador a la URL local servida por AbletonJS (ej. `http://localhost:9001/owlsmixer/`).
4. **Audio Real (opcional pero recomendado):** En **Opciones (`⚙`) → Audio Real**, elegí el canal **Loopback** de tu interfaz (o **`VoiceMeeter Out B1`** si usás ASIO en Windows con interfaces sin Loopback nativo) y tocá **Conectar**.
5. *(Sin Ableton)* Desde la pantalla de inicio o agregando `?demo=1` a la URL podés usar el **Modo Demo / Sandbox** completo (incluye prueba con archivo de audio local y Auto-Scan simulado).
6. *(Opcional)* Para usar las referencias de página de los Presets, colocá tu PDF en `owlsmixer/assets/art_of_mixing.pdf`.

---

## 🗺️ Rumbo a `v0.2.0`

- **`v0.2.0` — Puente nativo VST3 / C++ (JUCE):** Captura simultánea de audio PCM y FFT por pista en paralelo directamente desde el DAW sin necesidad de solear ni enrutar Loopback manual.