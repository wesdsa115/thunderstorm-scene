# Thunderstorm — 2-Minute Three.js Scene

A modular React + TypeScript + Three.js scene: a 120-second thunderstorm with external assets, Web Audio thunder timing, a single-draw-call rain system, and a lightweight HUD.

No React Three Fiber. The raw `WebGLRenderer` is created inside one `useEffect` bound to a host `div` ref, and every GPU/audio resource is released in that effect's cleanup.

## Run it

```bash
npm install
npm run dev       # local dev server
npm run build     # type-check + production bundle
npm run preview   # serve the production build
```

Starting from an empty React + TypeScript + Vite project, the exact extra install commands are:

```bash
npm install three react react-dom
npm install -D @types/three typescript vite @vitejs/plugin-react @types/react @types/react-dom
```

If you only need the 3D dependency pair:

```bash
npm install three
npm install -D @types/three
```

## Folder structure

```text
public/
└── assets/                    # served at /assets/*
    ├── README.md              # asset notes
    ├── rain.wav               # optional: looping rain bed
    ├── thunder-1.wav          # optional: thunder clip
    ├── thunder-2.wav          # optional: thunder clip
    ├── thunder-3.wav          # optional: third thunder clip
    ├── ground-diffuse.jpg     # optional: wet asphalt colour
    ├── ground-roughness.jpg   # optional: wet asphalt roughness
    ├── cloud.png              # optional: soft cloud sprite
    ├── tree.glb               # optional: lightweight tree silhouette
    └── house.glb              # optional: lightweight house silhouette

src/
├── main.tsx                   # React root, wrapped in <StrictMode>
├── App.tsx                    # mounts <Thunderstorm /> full-screen
├── index.css                  # page reset + full-height host
└── components/
    └── Thunderstorm/
        ├── index.ts               # public export
        ├── Thunderstorm.tsx       # React shell, 2-minute timeline, cleanup
        ├── Thunderstorm.css       # scene shell, HUD, loading overlay
        ├── StormHud.tsx           # Play/Pause / Mute / Restart + timer readout
        ├── StormOverlay.tsx       # loading progress + WebGL error card
        ├── config.ts              # tuning constants (durations, palette, paths)
        ├── timeline.ts            # fade/timer/flash-strength helpers
        ├── types.ts               # shared phase union
        ├── assetLoader.ts         # parallel asset loading with fallbacks
        ├── audioEngine.ts         # AudioContext, GainNodes, thunder scheduler
        ├── environment.ts         # renderer, sky/fog, ground, clouds, props
        ├── rainSystem.ts          # one THREE.Points rain system
        ├── lightningSystem.ts     # jagged bolt + flicker lights
        └── disposal.ts            # safe scene-graph resource disposal
```

`Thunderstorm` fills its parent (`width/height: 100%`, `min-height: 480px`). The demo parent is `100dvh`.

## Asset contract and fallbacks

All external files are optional. The loader requests them in parallel from `/assets/` and never rejects because of one missing file. A missing or unreadable file increments the "missing" count and switches to a built-in fallback:

| Asset | Used by | Fallback |
| --- | --- | --- |
| `rain.wav` | Looping `AudioBufferSourceNode` → `GainNode` | Looping filtered noise with the same gain envelope |
| `thunder-1.wav`, `thunder-2.wav`, `thunder-3.wav` | Random delayed thunder clips | Brown-noise rumble with two swells |
| `ground-diffuse.jpg`, `ground-roughness.jpg` | Wet asphalt `MeshStandardMaterial` | Matte dark material (`#141b26`, roughness 0.97) |
| `cloud.png` | Shared cloud `SpriteMaterial` | Canvas-drawn soft cloud puff texture |
| `tree.glb` | Normalised, cloned tree silhouettes | Low-poly procedural pines |
| `house.glb` | Normalised house silhouette | Low-poly procedural cottage |

When any file is missing, a small note appears under the control dock ("Built-in fallbacks active…"); hover it to see the missing file names.

The third thunder clip and both `.glb` files are optional extras. If both GLBs are present, both are used.

### Thunder loudness and spark

- `AUDIO_MIX.thunder` is `1.8` (about twice the first version) and the master level is `0.98`; the rain bed sits lower at `0.42`, so thunder stands out clearly.
- Every thunder hit gets a short **spark/crack layer** at its onset: two pre-generated noise buffers (one sharp crack, one longer string of snaps) run through a high-pass and low-pass filter with a fast decay. This applies to external clips and the fallback rumble alike.
- A `DynamicsCompressorNode` after the master gain acts as a limiter (threshold −4 dB, ratio 12:1), so the louder thunder and spark peaks stay loud without harsh clipping.
- Tune the balance in `AUDIO_MIX` inside `config.ts` (`master`, `rain`, `thunder`, `spark`).

### GLB handling

- Standard/Physical materials from GLTF are converted to `MeshLambertMaterial` (same colour/map/emissive data) to cut fragment cost.
- Any embedded texture larger than 512 px is redrawn to a 512 px-max canvas and re-uploaded; anisotropy is forced to 1.
- Meshes never cast or receive shadows.

## The 2-minute lifecycle

| Elapsed | What happens |
| --- | --- |
| 00:00 | **Play** is clicked. `audio.unlock()` creates/resumes the `AudioContext` synchronously inside the click. Rain particles and the audio rain bed start. |
| 00:00 → 00:03 | Rain audio fades in through `GainNode.linearRampToValueAtTime`. |
| Any time before 02:00 | **Pause** freezes the timer, stops the render loop, ends any active flash and suspends the `AudioContext`. Pending thunder delays are saved. **Play** resumes from the same elapsed time and re-arms those thunder delays. |
| ~00:01.2 → 01:42 | Lightning strikes at random gaps of 4.2–8.5 s. Each strike has 2–4 flicker pulses. |
| Flash + 0.4–1.8 s | A thunder timer fires. One decoded external clip (or the fallback rumble) is picked at random, faded in/out through its own gain, and layered with a short spark crack at onset. |
| 01:42 → 01:52 | Flash strength tapers from 1 to 0 (`flashEnergyAt`). No new strike starts at or after 01:52. |
| 01:48 → 02:00 | Rain particles thin out (draw range shrinks) and fade to zero opacity. At the same time the rain audio `GainNode` ramps from full to silence (scheduled from 01:48). |
| 02:00 | A `setTimeout` tied to wall clock (not rAF) ends the scene at exactly 120 s. Pending thunder timers are cleared, active rumbles fade over 1 s, the render loop stops, and the final static frame is drawn. HUD shows `02:00 / 02:00` and **Restart** becomes the way to run it again. |

Timer notes:

- Elapsed time uses `performance.now()` wall clock, so audio and visuals stay aligned.
- The HUD only calls `setElapsed` when the displayed whole second changes.
- Visual delta is capped at 50 ms per frame, so returning from a background tab cannot teleport rain drops or cause a burst of catch-up lightning.
- Paused time is not counted: `startMs` is shifted forward on resume, and the 120 s finish timeout is re-armed for the remaining time only.

## HUD

- **Play / Pause** — one primary toggle button. On ready it says **Play** and unlocks audio. While running it says **Pause**; pressing it freezes visuals, timer and audio. While paused it says **Play** again and resumes without losing progress. After 02:00 it becomes a disabled **Finished** button.
- **Mute / Unmute** — toggles `aria-pressed` and fades the master `GainNode` to 0 or back over ~0.4 s. Works while ready, running, paused or finished (the mute state is kept for when audio starts).
- **Restart** — resets the timer, clears pending thunder timers, stops prior sources, resets rain/bolt/lights and restarts from 00:00. It works while ready, running, paused or finished, and counts as a user gesture, so it resumes audio if the browser suspended it.
- Timer readout — `MM:SS / 02:00` with a thin progress bar.

## Performance choices (8 GB RAM, integrated GPU)

| Choice | Why |
| --- | --- |
| `Math.min(window.devicePixelRatio, 1.5)` in `environment.ts` (`resize()` re-applies it if the window moves to another display) | Cuts fragment work by up to ~44% versus DPR 2 on phones and high-DPI laptops. |
| `WebGLRenderer({ antialias: false, stencil: false, alpha: false, powerPreference: 'low-power' })` | No MSAA resolve, no stencil buffer, asks the OS for the integrated GPU. |
| `renderer.shadowMap.enabled = false` | No shadow passes or shadow map memory; flash lights are unshadowed. |
| Rain: one `THREE.Points`, one `BufferGeometry`, one `PointsMaterial` | 4,000 drops in **1 draw call**. Positions are updated in place; no allocations per frame. Wrapping is modular so no respawn pass is needed. |
| Rain tail fade via `setDrawRange` + opacity | Thins both the visible particle count and brightness without rebuilding buffers. |
| One pooled `LineSegments` for all bolt channels/branches | 1 draw call per strike, fixed 288-float buffer rewritten in place; no geometry creation/disposal while running. |
| Two flash lights (one `PointLight`, one `DirectionalLight`) that stay in the scene at intensity 0 | No light-count change, so no shader recompilation hitch on the first strike. |
| Low-poly geometry only: 7-sided cones, dodecahedron rocks, boxes/planes, 18-segment puddles | Tiny vertex counts; no external model needed. |
| GLTF → Lambert conversion, 512 px texture cap, no shadows | Keeps optional props cheap even if the source file ships heavy PBR materials. |
| HUD without `backdrop-filter`, once-per-second React updates, static frame when not running | No full-screen CSS blur over live WebGL; no rAF loop before Play, while paused or after 02:00. |
| Lighting: 1 ambient + 1 low directional fill + 2 zero-based flash lights | Small, fixed shader light count. |
| Long tasks avoided: audio is decoded once per context, then reused | No per-strike decoding or buffer allocation. |

The bundle is about 840 kB minified / 230 kB gzip (Three.js dominates). A running frame issues 68–69 draw calls (measured in Chrome): 8 cloud sprites, 20 pine meshes, 13 fence meshes, the cottage, hills, rocks, puddles, ground, plus 1 rain draw call and 0–1 bolt draw calls. They are all tiny low-poly meshes; the rain and the bolt are each a single call.

## Cleanup and StrictMode safety

The whole runtime lives in the effect closure of `Thunderstorm.tsx`; nothing is stored in module-level singletons.

- **StrictMode double mount**: cleanup sets `disposed = true`, aborts in-flight fetches, removes listeners, cancels rAF and the finish timer, disposes WebGL objects, force-loses the old context, and closes the old `AudioContext`. If asset loading finishes after cleanup, `disposeAssetBundle()` frees the late results instead of attaching them.
- **Renderer/shaders/programs**: `renderer.dispose()` then `renderer.forceContextLoss()`; the canvas is removed from the host. The host ref is filled with a fresh canvas on the second mount.
- **Geometries/materials/textures**: `disposeObject3D()` walks the scene and uses `Set`s to dispose shared resources once. Sprite geometry is skipped because Three reuses one internal quad across all sprites; disposing it would break the next mount.
- **GLTF**: source materials/textures/geometries are shared by clones and are covered by the same scene walk; superseded Standard/Physical materials are disposed when converted.
- **Rain / lightning**: each system has its own `dispose()` for its buffers, materials and generated textures. Lightning also removes its group from the scene.
- **Resize**: both `window.resize` and a `ResizeObserver` on the host are removed on cleanup.
- **Audio**: active rumble and spark sources are stopped/disconnected, `onended` handlers are detached, pending thunder timers and saved pause delays are cleared, the limiter/master nodes are disconnected, and `AudioContext.close()` is called. Pausing only suspends the context; unmounting always closes it. Calling `dispose()` twice is harmless.
- **Timers**: the 120 s finish timeout is cleared on unmount and on restart.

## Customising

Most tuning lives in `src/components/Thunderstorm/config.ts`: scene duration, rain count, pixel-ratio cap, palette, fade windows, lightning timing, thunder delay range and mix levels. The `Thunderstorm` component takes no props, so it can be dropped into any sized container.
