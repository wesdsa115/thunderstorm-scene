import {
  NoColorSpace,
  RepeatWrapping,
  SRGBColorSpace,
  Texture,
  TextureLoader,
} from 'three';
import { GLTF, GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { ASSET_FILES } from './config';
import { disposeObject3D } from './disposal';

export interface RawAudioAssets {
  rain: ArrayBuffer | null;
  /** Only the clips that downloaded successfully, in random-pick order. */
  thunders: ArrayBuffer[];
}

export interface StormAssetBundle {
  groundDiffuse: Texture | null;
  groundRoughness: Texture | null;
  cloud: Texture | null;
  tree: GLTF | null;
  house: GLTF | null;
  audio: RawAudioAssets;
  /** File names that were missing or could not be decoded later. */
  missing: string[];
  loadedCount: number;
  totalCount: number;
}

function assetUrl(base: string, file: string): string {
  return `${base.replace(/\/$/, '')}/${file}`;
}

/**
 * Fetch a same-origin asset as binary. Returns null on 404, network failure,
 * abort, or when a dev server answers a missing file with index.html.
 */
async function fetchBinary(url: string, signal: AbortSignal): Promise<ArrayBuffer | null> {
  const response = await fetch(url, { signal, cache: 'force-cache' });
  if (!response.ok) return null;
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('text/html')) return null;
  return response.arrayBuffer();
}

function loadTexture(
  url: string,
  options: { srgb: boolean; repeat: boolean },
  signal: AbortSignal,
): Promise<Texture | null> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(null);
      return;
    }

    const loader = new TextureLoader();
    loader.load(
      url,
      (texture) => {
        // The component may have unmounted while the image decoded.
        if (signal.aborted) {
          texture.dispose();
          resolve(null);
          return;
        }
        texture.colorSpace = options.srgb ? SRGBColorSpace : NoColorSpace;
        if (options.repeat) {
          texture.wrapS = RepeatWrapping;
          texture.wrapT = RepeatWrapping;
        }
        resolve(texture);
      },
      undefined,
      () => resolve(null),
    );
  });
}

/**
 * Load every external asset without rejecting for one bad file. Progress is
 * reported as completed tasks / total tasks so the loading bar never stalls.
 */
export async function loadStormAssets(
  base: string,
  onProgress: (ratio: number) => void,
  signal: AbortSignal,
): Promise<StormAssetBundle> {
  const filesToLoad = [
    ASSET_FILES.rain,
    ...ASSET_FILES.thunders,
    ASSET_FILES.groundDiffuse,
    ASSET_FILES.groundRoughness,
    ASSET_FILES.cloud,
    ASSET_FILES.tree,
    ASSET_FILES.house,
  ];
  const totalCount = filesToLoad.length;
  let done = 0;
  let loadedCount = 0;
  const missing: string[] = [];

  const report = () => onProgress(totalCount === 0 ? 1 : done / totalCount);
  report();

  /** Run one loader; any failure or null result becomes a logged missing file. */
  async function task<T>(file: string, run: () => Promise<T | null>): Promise<T | null> {
    try {
      if (signal.aborted) {
        missing.push(file);
        return null;
      }
      const value = await run();
      if (value === null) {
        missing.push(file);
        return null;
      }
      loadedCount += 1;
      return value;
    } catch {
      missing.push(file);
      return null;
    } finally {
      done += 1;
      if (!signal.aborted) report();
    }
  }

  const loadGltf = async (file: string): Promise<GLTF | null> => {
    const gltfLoader = new GLTFLoader();
    const gltf = await gltfLoader.loadAsync(assetUrl(base, file));
    if (signal.aborted) {
      disposeObject3D(gltf.scene);
      return null;
    }
    return gltf;
  };

  const [
    rain,
    thunder1,
    thunder2,
    thunder3,
    groundDiffuse,
    groundRoughness,
    cloud,
    tree,
    house,
  ] = await Promise.all([
    task(ASSET_FILES.rain, () => fetchBinary(assetUrl(base, ASSET_FILES.rain), signal)),
    task(ASSET_FILES.thunders[0], () => fetchBinary(assetUrl(base, ASSET_FILES.thunders[0]), signal)),
    task(ASSET_FILES.thunders[1], () => fetchBinary(assetUrl(base, ASSET_FILES.thunders[1]), signal)),
    task(ASSET_FILES.thunders[2], () => fetchBinary(assetUrl(base, ASSET_FILES.thunders[2]), signal)),
    task(ASSET_FILES.groundDiffuse, () =>
      loadTexture(assetUrl(base, ASSET_FILES.groundDiffuse), { srgb: true, repeat: true }, signal),
    ),
    task(ASSET_FILES.groundRoughness, () =>
      loadTexture(assetUrl(base, ASSET_FILES.groundRoughness), { srgb: false, repeat: true }, signal),
    ),
    task(ASSET_FILES.cloud, () =>
      loadTexture(assetUrl(base, ASSET_FILES.cloud), { srgb: true, repeat: false }, signal),
    ),
    task(ASSET_FILES.tree, () => loadGltf(ASSET_FILES.tree)),
    task(ASSET_FILES.house, () => loadGltf(ASSET_FILES.house)),
  ]);

  return {
    groundDiffuse,
    groundRoughness,
    cloud,
    tree,
    house,
    audio: {
      rain,
      thunders: [thunder1, thunder2, thunder3].filter((clip): clip is ArrayBuffer => clip !== null),
    },
    missing,
    loadedCount,
    totalCount,
  };
}

/**
 * Dispose GPU resources in a bundle that finished loading after the effect
 * that requested it was already cleaned up (StrictMode / fast unmount).
 */
export function disposeAssetBundle(bundle: StormAssetBundle): void {
  bundle.groundDiffuse?.dispose();
  bundle.groundRoughness?.dispose();
  bundle.cloud?.dispose();
  if (bundle.tree) disposeObject3D(bundle.tree.scene);
  if (bundle.house) disposeObject3D(bundle.house.scene);
}
