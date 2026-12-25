import {
  ACESFilmicToneMapping,
  AmbientLight,
  Box3,
  BoxGeometry,
  CanvasTexture,
  CircleGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DirectionalLight,
  DodecahedronGeometry,
  FogExp2,
  Group,
  MathUtils,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Object3D,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  Texture,
  Vector3,
  WebGLRenderer,
  type Material,
} from 'three';
import type { StormAssetBundle } from './assetLoader';
import {
  MAX_GLB_TEXTURE_SIZE,
  MAX_PIXEL_RATIO,
  PALETTE,
} from './config';
import { disposeObject3D } from './disposal';

export interface StormEnvironment {
  readonly scene: Scene;
  readonly camera: PerspectiveCamera;
  readonly renderer: WebGLRenderer;
  /** Resize renderer + camera to the host element. */
  resize(): void;
  /** Tint sky, fog and clouds to match the current lightning level. */
  applyFlash(level: number): void;
  /** Advance ambient animation (cloud drift). */
  update(deltaSeconds: number): void;
  render(): void;
  /** Drag-to-look offset in degrees (yaw, pitch), clamped by caller. */
  setLookOffset(yawDeg: number, pitchDeg: number): void;
  /** Capture current frame as PNG data URL (for screenshot download). */
  captureFrame(): string;
  dispose(): void;
}

/** Base vertical FOV for landscape screens. */
const CAMERA_BASE_FOV = 52;
/** Below this aspect ratio the vertical FOV widens to keep the set in frame. */
const CAMERA_NARROW_ASPECT = 1.35;
const CAMERA_MAX_FOV = 80;

/**
 * Owns the renderer, camera, sky/fog, ground, cloud sprites and low-poly props.
 * Returns a small handle; the React shell drives render / resize / flash.
 */
export function createStormEnvironment(
  host: HTMLElement,
  assets: StormAssetBundle,
): StormEnvironment {
  // --- Renderer: tuned for integrated GPUs ---------------------------------
  // No MSAA, no stencil, low-power preference, pixel ratio capped at 1.5.
  const renderer = new WebGLRenderer({
    antialias: false,
    alpha: false,
    stencil: false,
    powerPreference: 'low-power',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
  // Real-time shadow maps are the most expensive part of a lit scene and add
  // little during lightning; keep them off explicitly.
  renderer.shadowMap.enabled = false;
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const canvas = renderer.domElement;
  canvas.style.display = 'block';
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.setAttribute('aria-hidden', 'true');
  host.appendChild(canvas);

  // --- Scene, sky and fog ---------------------------------------------------
  const scene = new Scene();
  const baseSky = new Color(PALETTE.sky); // #0a0f1a
  const flashSky = new Color(PALETTE.flashSky);
  const baseCloud = new Color(PALETTE.cloudBase);
  const flashCloud = new Color(PALETTE.cloudFlash);

  scene.background = baseSky.clone();
  const fog = new FogExp2(PALETTE.sky, PALETTE.fogDensity);
  scene.fog = fog;

  const camera = new PerspectiveCamera(CAMERA_BASE_FOV, 1, 0.1, 180);
  const CAMERA_POS = new Vector3(0, 4.6, 16.5);
  const CAMERA_TARGET = new Vector3(0, 6.3, -6);
  camera.position.copy(CAMERA_POS);
  camera.lookAt(CAMERA_TARGET);
  let lookYaw = 0;
  let lookPitch = 0;
  const applyLook = () => {
    camera.position.copy(CAMERA_POS);
    camera.lookAt(CAMERA_TARGET);
    if (lookYaw !== 0 || lookPitch !== 0) {
      camera.rotateY(-lookYaw * Math.PI / 180);
      camera.rotateX(-lookPitch * Math.PI / 180);
    }
  };

  const resize = () => {
    const rect = host.getBoundingClientRect();
    const width = Math.max(1, Math.round(rect.width));
    const height = Math.max(1, Math.round(rect.height));
    const aspect = width / height;

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
    renderer.setSize(width, height, false);
    camera.aspect = aspect;

    // Portrait screens (phones) lose horizontal view if the vertical FOV is
    // fixed, which pushes the house and pines off-screen. Widen the vertical
    // FOV below 1.35:1 (capped at 80 deg to avoid heavy distortion).
    if (aspect < CAMERA_NARROW_ASPECT) {
      const baseHalf = MathUtils.degToRad(CAMERA_BASE_FOV / 2);
      const widened = 2 * Math.atan(Math.tan(baseHalf) * (CAMERA_NARROW_ASPECT / Math.max(aspect, 0.3)));
      camera.fov = Math.min(CAMERA_MAX_FOV, MathUtils.radToDeg(widened));
    } else {
      camera.fov = CAMERA_BASE_FOV;
    }
    camera.updateProjectionMatrix();
  };
  resize();

  // External textures are tracked here because not all of them end up bound
  // to a material (for example a roughness map without a diffuse map).
  const trackedTextures = new Set<Texture>();
  if (assets.groundDiffuse) trackedTextures.add(assets.groundDiffuse);
  if (assets.groundRoughness) trackedTextures.add(assets.groundRoughness);
  if (assets.cloud) trackedTextures.add(assets.cloud);

  // --- Base lighting: dim, cool ambient so flashes have contrast -----------
  const ambient = new AmbientLight(PALETTE.ambient, PALETTE.ambientIntensity);
  scene.add(ambient);

  const fill = new DirectionalLight(PALETTE.fill, PALETTE.fillIntensity);
  fill.position.set(-8, 12, 10);
  scene.add(fill);
  scene.add(fill.target);

  // --- Clouds: billboard sprites sharing one material -----------------------
  const cloudTexture = assets.cloud ?? createFallbackCloudTexture();
  if (!assets.cloud) trackedTextures.add(cloudTexture);

  const cloudMaterial = new SpriteMaterial({
    map: cloudTexture,
    color: baseCloud.clone(),
    transparent: true,
    opacity: 0.62,
    depthWrite: false,
    fog: false,
  });

  const cloudPlacements: Array<[number, number, number, number, number]> = [
    [-27, 22, -48, 34, 19],
    [-7, 24, -56, 42, 23],
    [13, 23, -51, 36, 19],
    [31, 21, -47, 31, 17],
    [-34, 17, -39, 25, 14],
    [27, 16, -39, 25, 14],
    [2, 19, -64, 50, 25],
    [-13, 14, -42, 22, 12],
  ];
  const cloudGroup = new Group();
  cloudGroup.name = 'Clouds';
  for (const [x, y, z, width, height] of cloudPlacements) {
    const sprite = new Sprite(cloudMaterial);
    sprite.position.set(x, y, z);
    sprite.scale.set(width, height, 1);
    cloudGroup.add(sprite);
  }
  scene.add(cloudGroup);

  // --- Ground: external wet asphalt or matte-dark fallback ------------------
  const groundGeometry = new PlaneGeometry(220, 220, 1, 1);
  let groundMaterial: MeshStandardMaterial;

  if (assets.groundDiffuse) {
    const anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    assets.groundDiffuse.repeat.set(6, 6);
    assets.groundDiffuse.anisotropy = anisotropy;
    if (assets.groundRoughness) {
      assets.groundRoughness.repeat.set(6, 6);
      assets.groundRoughness.anisotropy = anisotropy;
    }

    groundMaterial = new MeshStandardMaterial({
      color: 0xb9c4d6,
      map: assets.groundDiffuse,
      roughnessMap: assets.groundRoughness,
      // With a roughness map, white base roughness lets the map drive wetness.
      roughness: assets.groundRoughness ? 1 : 0.5,
      metalness: assets.groundRoughness ? 0.18 : 0.08,
    });
  } else {
    // Fallback: matte dark material with no maps and no specular cost.
    groundMaterial = new MeshStandardMaterial({
      color: PALETTE.groundFallback,
      roughness: 0.97,
      metalness: 0,
    });
  }

  const ground = new Mesh(groundGeometry, groundMaterial);
  ground.name = 'Ground';
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(0, 0, -14);
  scene.add(ground);

  // A few cheap puddles give the fallback ground a wet look under PointLight.
  const puddleGeometry = new CircleGeometry(1, 18);
  const puddleMaterial = new MeshStandardMaterial({
    color: 0x0a111c,
    roughness: 0.12,
    metalness: 0.55,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
  });
  const puddlePlacements: Array<[number, number, number, number]> = [
    [2.8, 2.4, 2.6, 1.3],
    [-4.2, -1.2, 3.0, 1.4],
    [6.6, -5.4, 2.0, 1.0],
    [-0.8, -9.4, 3.5, 1.6],
    [-9.5, 3.0, 2.2, 1.1],
  ];
  for (const [x, z, scaleX, scaleZ] of puddlePlacements) {
    const puddle = new Mesh(puddleGeometry, puddleMaterial);
    puddle.rotation.x = -Math.PI / 2;
    puddle.position.set(x, 0.02, z);
    puddle.scale.set(scaleX, scaleZ, 1);
    puddle.renderOrder = 1;
    scene.add(puddle);
  }

  // --- Distant low-poly hills: readable silhouettes when the sky flashes ----
  const hillGeometry = new ConeGeometry(1, 1, 7, 1);
  const hillMaterial = new MeshLambertMaterial({ color: 0x0d1521, flatShading: true });
  const hillPlacements: Array<[number, number, number, number, number, number]> = [
    [-34, 4.2, -55, 36, 14, 18],
    [6, 4.8, -66, 42, 16, 20],
    [40, 3.6, -52, 32, 12, 16],
  ];
  for (const [x, y, z, sx, sy, sz] of hillPlacements) {
    const hill = new Mesh(hillGeometry, hillMaterial);
    hill.position.set(x, y, z);
    hill.scale.set(sx, sy, sz);
    scene.add(hill);
  }

  // --- Props: external GLB silhouettes, else procedural low-poly fallbacks ---
  const props = new Group();
  props.name = 'Props';
  scene.add(props);

  // Optional GLBs are simplified once, then cloned for each placement.
  const treeSource = assets.tree ? prepareGltfSource(assets.tree.scene) : null;
  const houseSource = assets.house ? prepareGltfSource(assets.house.scene) : null;

  // Keep the built-in cottage; place the external GLB house beside it when present.
  props.add(createFallbackHouse());
  if (houseSource) {
    const glbHouse = instantiateProp(houseSource, 4.3, -1.0, -8.2, 0.3);
    props.add(glbHouse);
  }

  const treePlacements: Array<[number, number, number, number]> = [
    [8.2, -6.2, 6.0, 0.4],
    [11.8, -12.0, 6.8, 1.9],
    [-13.0, -11.5, 5.6, 2.7],
    [14.8, -17.5, 6.2, 0.9],
    [-16.2, -18.5, 6.4, 4.1],
  ];
  if (treeSource) {
    for (const [x, z, height, rotation] of treePlacements) {
      props.add(instantiateProp(treeSource, height, x, z, rotation));
    }
  } else {
    const basePine = createBasePine();
    for (const [x, z, height, rotation] of treePlacements) {
      const pine = basePine.clone(true);
      pine.position.set(x, 0, z);
      pine.rotation.y = rotation;
      pine.scale.setScalar(height);
      props.add(pine);
    }
  }

  // Low-poly boulders + a crooked fence frame the foreground and catch flashes.
  const rockGeometry = new DodecahedronGeometry(1, 0);
  const rockMaterial = new MeshLambertMaterial({ color: 0x273243, flatShading: true });
  const rockPlacements: Array<[number, number, number, number, number, number]> = [
    [-4.2, 0.25, 4.8, 1.2, 0.55, 0.9],
    [5.4, 0.18, 3.4, 0.85, 0.45, 0.7],
    [-10.8, 0.3, 0.6, 1.5, 0.7, 1.1],
    [1.0, 0.12, -3.2, 0.55, 0.32, 0.45],
    [9.2, 0.28, -1.6, 1.3, 0.65, 1.0],
    [-2.4, 0.2, -13.6, 1.1, 0.6, 1.0],
  ];
  for (const [x, y, z, sx, sy, sz] of rockPlacements) {
    const rock = new Mesh(rockGeometry, rockMaterial);
    rock.position.set(x, y, z);
    rock.scale.set(sx, sy, sz);
    rock.rotation.y = x * 1.37;
    props.add(rock);
  }

  buildFence(props, 11.6, 2.6, 6.0, -3.6);

  // --- Flash tinting --------------------------------------------------------
  const applyFlash = (level: number) => {
    const value = MathUtils.clamp(level, 0, 1);
    // Keep the base sky at #0a0f1a; only a lightning burst lifts it briefly.
    (scene.background as Color).copy(baseSky).lerp(flashSky, value * 0.42);
    fog.color.copy(baseSky).lerp(flashSky, value * 0.5);
    cloudMaterial.color.copy(baseCloud).lerp(flashCloud, Math.min(1, value * 1.2));
  };

  const update = (deltaSeconds: number) => {
    // Slowly drift the cloud sprites so the sky feels alive; wrap them
    // around so the set never runs out of clouds.
    cloudGroup.children.forEach((child, index) => {
      const speed = 0.35 + (index % 3) * 0.12;
      child.position.x += speed * deltaSeconds;
      if (child.position.x > 46) child.position.x = -46;
    });
  };

  const render = () => {
    renderer.render(scene, camera);
  };

  const setLookOffset = (yawDeg: number, pitchDeg: number) => {
    lookYaw = MathUtils.clamp(yawDeg, -35, 35);
    lookPitch = MathUtils.clamp(pitchDeg, -16, 20);
    applyLook();
  };

  const captureFrame = () => {
    render();
    return renderer.domElement.toDataURL('image/png');
  };

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    disposeObject3D(scene); // geometries, materials and their textures
    trackedTextures.forEach((texture) => texture.dispose());
    trackedTextures.clear();
    scene.clear();
    renderer.dispose();
    // The canvas is ours (appended above), so force-losing the context is safe
    // and frees the WebGL slot immediately for a StrictMode remount.
    renderer.forceContextLoss();
    canvas.remove();
  };

  return { scene, camera, renderer, resize, applyFlash, update, render, setLookOffset, captureFrame, dispose };
}

// ---------------------------------------------------------------------------
// Loaded .glb helpers
// ---------------------------------------------------------------------------

/**
 * Cap optional GLB textures to 512 px, force one-sample anisotropy and turn
 * Standard/Physical materials into cheaper Lambert materials. Meshes are
 * marked as never casting or receiving shadows.
 */
function prepareGltfSource(source: Object3D): Object3D {
  const simplified = new Map<Material, Material>();
  const textures = new Set<Texture>();
  source.updateMatrixWorld(true);

  const simplify = (material: Material): Material => {
    const cached = simplified.get(material);
    if (cached) return cached;

    let result: Material = material;
    if (material instanceof MeshStandardMaterial || material instanceof MeshPhysicalMaterial) {
      result = new MeshLambertMaterial({
        color: material.color.clone(),
        map: material.map,
        emissive: material.emissive.clone(),
        emissiveMap: material.emissiveMap,
        emissiveIntensity: material.emissiveIntensity,
        transparent: material.transparent,
        opacity: material.opacity,
        side: material.side,
        alphaTest: material.alphaTest,
        vertexColors: material.vertexColors,
        flatShading: true,
        fog: material.fog,
        depthWrite: material.depthWrite,
        depthTest: material.depthTest,
        name: material.name,
      });
      // Textures are shared with the new material, so only the old material
      // object is disposed here.
      material.dispose();
    }
    simplified.set(material, result);
    return result;
  };

  source.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    object.castShadow = false;
    object.receiveShadow = false;

    const apply = (material: Material): Material => {
      const next = simplify(material);
      for (const value of Object.values(next as unknown as Record<string, unknown>)) {
        if (value instanceof Texture) textures.add(value);
      }
      return next;
    };

    object.material = Array.isArray(object.material)
      ? object.material.map(apply)
      : apply(object.material);
  });

  textures.forEach((texture) => capTexture(texture, MAX_GLB_TEXTURE_SIZE));
  return source;
}

/** Shrink oversized images with a canvas; GLB files often ship 2K/4K maps. */
function capTexture(texture: Texture, maxSize: number): void {
  texture.anisotropy = 1;
  const image = texture.image as { width?: number; height?: number } | null | undefined;
  if (!image || typeof image.width !== 'number' || typeof image.height !== 'number') return;
  if (image.width <= maxSize && image.height <= maxSize) return;

  const ratio = Math.min(maxSize / image.width, maxSize / image.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * ratio));
  canvas.height = Math.max(1, Math.round(image.height * ratio));
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  try {
    ctx.drawImage(image as CanvasImageSource, 0, 0, canvas.width, canvas.height);
  } catch {
    return; // e.g. compressed GPU textures that cannot be drawn to a 2D canvas
  }
  texture.image = canvas;
  texture.needsUpdate = true;
}

/** Clone a prepared source, normalise it to `height` and sit it on the ground. */
function instantiateProp(source: Object3D, height: number, x: number, z: number, rotationY: number): Object3D {
  const model = source.clone(true);
  model.updateMatrixWorld(true);

  const bounds = new Box3().setFromObject(model);
  const size = new Vector3();
  const center = new Vector3();
  bounds.getSize(size);
  bounds.getCenter(center);

  const scale = height / Math.max(0.0001, size.y);

  // Scale a holder group around the model instead of overwriting the model's
  // own root transform, so GLBs with baked rotations or offsets still fit.
  const holder = new Group();
  holder.scale.setScalar(scale);
  holder.position.set(-center.x * scale, -bounds.min.y * scale, -center.z * scale);
  holder.add(model);

  const wrapper = new Group();
  wrapper.position.set(x, 0, z);
  wrapper.rotation.y = rotationY;
  wrapper.add(holder);
  return wrapper;
}

// ---------------------------------------------------------------------------
// Procedural fallbacks (used only when the matching external asset is absent)
// ---------------------------------------------------------------------------

function createFallbackCloudTexture(): CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    // Soft overlapping puffs biased along a wide, slightly domed band.
    for (let i = 0; i < 30; i += 1) {
      const x = 128 + (Math.random() - 0.5) * 190;
      const dome = 1 - Math.pow((x - 128) / 100, 2);
      const y = 156 - Math.max(0, dome) * 34 + (Math.random() - 0.5) * 58;
      const radius = 22 + Math.random() * 34;

      const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
      gradient.addColorStop(0, 'rgba(255,255,255,0.42)');
      gradient.addColorStop(0.5, 'rgba(255,255,255,0.2)');
      gradient.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

function addBox(
  parent: Object3D,
  width: number,
  height: number,
  depth: number,
  material: Material,
  x: number,
  y: number,
  z: number,
): Mesh {
  const mesh = new Mesh(new BoxGeometry(width, height, depth), material);
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

/** Low-poly cottage with two dim, unlit windows as a warm focal point. */
function createFallbackHouse(): Group {
  const house = new Group();
  house.name = 'FallbackHouse';
  house.position.set(-6.6, 0, -8.2);
  house.rotation.y = 0.3;

  const wallMaterial = new MeshLambertMaterial({ color: 0x2a3140 });
  const roofMaterial = new MeshLambertMaterial({ color: 0x121824, flatShading: true });
  const darkMaterial = new MeshLambertMaterial({ color: 0x0f141d });
  const windowMaterial = new MeshBasicMaterial({ color: 0xc4914f, toneMapped: false });

  // Walls + pitched roof (4-sided cone rotated 45° gives a pyramid hip roof).
  addBox(house, 4.4, 2.8, 3.4, wallMaterial, 0, 1.4, 0);
  const roof = new Mesh(new ConeGeometry(3.35, 1.8, 4, 1), roofMaterial);
  roof.rotation.y = Math.PI / 4;
  roof.scale.set(1, 1, 0.82);
  roof.position.set(0, 3.7, 0);
  house.add(roof);
  addBox(house, 0.55, 1.6, 0.55, darkMaterial, 1.2, 4.0, -0.4);

  // Front door and two windows sit a hair in front of the wall to avoid z-fighting.
  const door = new Mesh(new PlaneGeometry(0.82, 1.65), darkMaterial);
  door.position.set(0, 0.83, 1.706);
  house.add(door);
  for (const x of [-1.35, 1.35]) {
    const window = new Mesh(new PlaneGeometry(0.62, 0.72), windowMaterial);
    window.position.set(x, 1.6, 1.707);
    house.add(window);
    // Thin dark mullions break each window into four panes.
    addBox(house, 0.045, 0.74, 0.02, darkMaterial, x, 1.6, 1.718);
    addBox(house, 0.64, 0.045, 0.02, darkMaterial, x, 1.6, 1.718);
  }

  // A side window keeps the cottage readable when the camera drifts.
  const sideWindow = new Mesh(new PlaneGeometry(0.6, 0.68), windowMaterial);
  sideWindow.rotation.y = Math.PI / 2;
  sideWindow.position.set(2.206, 1.6, -0.2);
  house.add(sideWindow);

  return house;
}

/** Unit-height pine (scaled per placement). Clones share geometry + material. */
function createBasePine(): Group {
  const pine = new Group();
  pine.name = 'FallbackPine';

  const trunkMaterial = new MeshLambertMaterial({ color: 0x241f1c });
  const needleMaterial = new MeshLambertMaterial({ color: 0x172b25, flatShading: true });

  const trunk = new Mesh(new CylinderGeometry(0.012, 0.024, 0.3, 5, 1), trunkMaterial);
  trunk.position.y = 0.15;
  pine.add(trunk);

  const tiers: Array<[number, number, number]> = [
    [0.19, 0.36, 0.42],
    [0.15, 0.34, 0.64],
    [0.105, 0.3, 0.85],
  ];
  for (const [radius, height, y] of tiers) {
    const tier = new Mesh(new ConeGeometry(radius, height, 7, 1), needleMaterial);
    tier.position.y = y;
    pine.add(tier);
  }

  return pine;
}

/** Simple post-and-rail fence; rails share one unit box scaled along X. */
function buildFence(parent: Object3D, x0: number, z0: number, x1: number, z1: number): void {
  const fence = new Group();
  fence.name = 'Fence';

  const woodMaterial = new MeshLambertMaterial({ color: 0x2a241f });
  const postGeometry = new BoxGeometry(0.16, 1.08, 0.16);
  const railGeometry = new BoxGeometry(1, 0.085, 0.06);
  const posts = 5;

  for (let i = 0; i < posts; i += 1) {
    const t = i / (posts - 1);
    const x = MathUtils.lerp(x0, x1, t);
    const z = MathUtils.lerp(z0, z1, t);
    const post = new Mesh(postGeometry, woodMaterial);
    post.position.set(x, 0.52, z);
    post.rotation.z = (i % 2 === 0 ? 1 : -1) * 0.035; // slightly leaning posts
    fence.add(post);

    if (i === posts - 1) continue;

    const nt = (i + 1) / (posts - 1);
    const nx = MathUtils.lerp(x0, x1, nt);
    const nz = MathUtils.lerp(z0, z1, nt);
    const dx = nx - x;
    const dz = nz - z;
    const length = Math.hypot(dx, dz);
    const angle = -Math.atan2(dz, dx);

    for (const railY of [0.42, 0.82]) {
      const rail = new Mesh(railGeometry, woodMaterial);
      rail.position.set((x + nx) / 2, railY, (z + nz) / 2);
      rail.rotation.y = angle;
      rail.scale.x = length;
      fence.add(rail);
    }
  }

  parent.add(fence);
}
