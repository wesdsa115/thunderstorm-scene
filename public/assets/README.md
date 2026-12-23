# Storm assets

Drop the optional files below into this folder. Any missing file is replaced by a built-in fallback, so the scene still runs.

| File | Used for | Fallback when missing |
| --- | --- | --- |
| `rain.wav` | Looping rain bed (Web Audio `GainNode` fades) | Filtered noise rain |
| `thunder-1.wav` | Thunder crack/rumble clip | Synthesised low rumble |
| `thunder-2.wav` | Thunder crack/rumble clip | Synthesised low rumble |
| `thunder-3.wav` | Optional third thunder clip | Skipped |
| `ground-diffuse.jpg` | Wet ground colour texture | Matte dark ground material |
| `ground-roughness.jpg` | Wet ground roughness map | Ground without roughness map |
| `cloud.png` | Soft cloud sprite (transparent PNG) | Generated cloud puff texture |
| `tree.glb` | Lightweight tree silhouette | Low-poly procedural pines |
| `house.glb` | Lightweight house silhouette | Low-poly procedural house |

Notes:

- Thunder clips are picked at random. Each crack is delayed by 0.4–1.8 s after its flash.
- Keep `.glb` files small (a few thousand triangles, textures 512 px or less). Textures on loaded models are capped to 512 px and shadows stay off.
- Audio is fetched from `/assets/...` at load time. The browser only allows sound after a click, so press **Play** (or **Restart**) to unlock it.
