import {
  BufferGeometry,
  Line,
  Material,
  Mesh,
  Object3D,
  Points,
  Sprite,
  Texture,
} from 'three';

type Renderable = Mesh | Line | Points | Sprite;

function isRenderable(object: Object3D): object is Renderable {
  return object instanceof Mesh || object instanceof Line || object instanceof Points || object instanceof Sprite;
}

/**
 * Free GPU memory for a scene graph.
 *
 * Sets guard against shared geometry/material/texture instances, and sprites
 * are skipped for geometry because THREE.Sprite reuses one internal geometry
 * across every sprite in the page.
 */
export function disposeObject3D(root: Object3D): void {
  const geometries = new Set<BufferGeometry>();
  const materials = new Set<Material>();
  const textures = new Set<Texture>();

  root.traverse((object) => {
    if (!isRenderable(object)) return;

    // Sprite.geometry is a shared internal quad; disposing it would break
    // sprites created by a later mount (React StrictMode remounts).
    if (!(object instanceof Sprite) && object.geometry) {
      geometries.add(object.geometry);
    }

    const materialList = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materialList) {
      if (!material) continue;
      materials.add(material);
      for (const value of Object.values(material as unknown as Record<string, unknown>)) {
        if (value instanceof Texture) textures.add(value);
      }
    }
  });

  textures.forEach((texture) => texture.dispose());
  materials.forEach((material) => material.dispose());
  geometries.forEach((geometry) => geometry.dispose());
}
