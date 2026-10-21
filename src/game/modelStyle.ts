import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** A single bevel step is enough for a readable highlight at gameplay distance. */
export function armorBox(w: number, h: number, d: number): THREE.BufferGeometry {
  const radius = Math.min(0.085, Math.min(w, h, d) * 0.18);
  if (radius < 0.02) return new THREE.BoxGeometry(w, h, d);
  const shape = new THREE.Shape();
  const x = w / 2 - radius, y = h / 2 - radius;
  shape.moveTo(-x, -y); shape.lineTo(x, -y); shape.lineTo(x, y); shape.lineTo(-x, y); shape.closePath();
  return new THREE.ExtrudeGeometry(shape, {
    depth: d - radius * 2, steps: 1, bevelEnabled: true,
    bevelThickness: radius, bevelSize: radius, bevelSegments: 1, curveSegments: 1,
  }).translate(0, 0, -d / 2 + radius);
}

/** Real swept silhouette, rather than a rectangular wing with a neon outline. */
export function sweptWing(w: number, h: number, d: number, side = 1): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-w * 0.5, -d * 0.42);
  shape.lineTo(w * 0.5, -d * 0.5);
  shape.lineTo(w * 0.48, -d * 0.08);
  shape.lineTo(-w * 0.5, d * 0.5);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false, steps: 1 });
  geo.rotateX(-Math.PI / 2).translate(0, -h / 2, 0);
  if (side < 0) {
    geo.scale(-1, 1, 1);
    // A reflected mesh needs reversed winding, not just reflected positions.
    const positions = geo.getAttribute('position'), normals = geo.getAttribute('normal'), uv = geo.getAttribute('uv');
    for (let i = 0; i < positions.count; i += 3) {
      for (const attr of [positions, normals, uv]) {
        for (let j = 0; j < attr.itemSize; j++) {
          const value = attr.getComponent(i + 1, j);
          attr.setComponent(i + 1, j, attr.getComponent(i + 2, j)); attr.setComponent(i + 2, j, value);
        }
      }
    }
  }
  return geo;
}

export function articulate(...objects: THREE.Object3D[]) {
  for (const object of objects) object.userData.articulated = true;
}

/** Soft contact shadows without shadow maps or another rendering pass. */
export function contactShadowMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    vertexShader: `varying vec2 vUv; void main() {
      vUv = uv; vec4 p = vec4(position, 1.0);
      #ifdef USE_INSTANCING
        p = instanceMatrix * p;
      #endif
      gl_Position = projectionMatrix * modelViewMatrix * p;
    }`,
    fragmentShader: `varying vec2 vUv; void main() {
      float r = length((vUv - 0.5) * 2.0);
      float a = exp(-r * r * 4.0) * (1.0 - smoothstep(0.6, 1.0, r));
      gl_FragColor = vec4(0.0, 0.005, 0.01, a * 0.34);
    }`,
  });
}

/** Merge only fixed, opaque pieces at each animation pivot. Never merge across joints. */
export function batchModel(root: THREE.Object3D) {
  let before = 0, after = 0;
  root.traverse(object => { if ((object as THREE.Mesh).isMesh || (object as THREE.LineSegments).isLineSegments) before++; });
  root.updateWorldMatrix(true, true);
  const batch = (anchor: THREE.Object3D) => {
    const inverse = anchor.matrixWorld.clone().invert();
    const buckets = new Map<string, { objects: (THREE.Mesh | THREE.LineSegments)[]; material: THREE.Material; lines: boolean }>();
    const visit = (object: THREE.Object3D): boolean => {
      if (object.userData.articulated) { batch(object); return true; }
      let hasJoint = false;
      for (const child of [...object.children]) hasJoint = visit(child) || hasJoint;
      const m = object as THREE.Mesh;
      const lines = (object as THREE.LineSegments).isLineSegments === true;
      if ((m.isMesh || lines) && !hasJoint && !Array.isArray(m.material) && !m.material.transparent && !(m as THREE.InstancedMesh).isInstancedMesh) {
        const key = `${m.material.uuid}:${lines ? 'lines' : 'mesh'}`;
        let bucket = buckets.get(key);
        if (!bucket) { bucket = { objects: [], material: m.material, lines }; buckets.set(key, bucket); }
        bucket.objects.push(m);
      }
      return hasJoint;
    };
    for (const child of [...anchor.children]) visit(child);
    for (const bucket of buckets.values()) {
      if (bucket.objects.length < 2) continue;
      const geometries = bucket.objects.map(object => {
        const source = object.geometry;
        const geo = source.index ? source.toNonIndexed() : source.clone();
        for (const name of Object.keys(geo.attributes)) {
          if (name !== 'position' && name !== 'normal' && name !== 'uv') geo.deleteAttribute(name);
        }
        if (!bucket.lines && !geo.getAttribute('uv')) geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(geo.getAttribute('position').count * 2), 2));
        geo.clearGroups();
        return geo.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inverse, object.matrixWorld));
      });
      const merged = mergeGeometries(geometries, false);
      for (const geo of geometries) geo.dispose();
      if (!merged) continue;
      merged.computeBoundingSphere();
      const combined = bucket.lines ? new THREE.LineSegments(merged, bucket.material) : new THREE.Mesh(merged, bucket.material);
      combined.name = 'Fixed details';
      combined.matrixAutoUpdate = false;
      // Reparent retained children first: transparent glass, lights and singleton pieces.
      const removed = new Set<THREE.Object3D>(bucket.objects);
      for (const object of bucket.objects) {
        for (const child of [...object.children]) if (!removed.has(child)) anchor.attach(child);
      }
      for (const object of bucket.objects) { object.removeFromParent(); object.geometry.dispose(); }
      anchor.add(combined);
    }
  };
  batch(root);
  root.traverse(object => { if ((object as THREE.Mesh).isMesh || (object as THREE.LineSegments).isLineSegments) after++; });
  root.userData.modelStats = { before, after };
}

/** Every model owns its geometry/materials. Environment and decal atlas are scene-owned. */
export function disposeModel(root: THREE.Object3D) {
  const geometries = new Set<THREE.BufferGeometry>(), materials = new Set<THREE.Material>();
  root.traverse(object => {
    const mesh = object as THREE.Mesh;
    if (mesh.geometry) geometries.add(mesh.geometry);
    if (mesh.material) for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) materials.add(mat);
  });
  for (const geo of geometries) geo.dispose();
  for (const mat of materials) mat.dispose();
  root.removeFromParent();
}

/** Tiny PMREM studio map, generated once: reflections without live mirror renders. */
export function createStudioEnvironment(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const studio = new THREE.Scene();
  studio.background = new THREE.Color(0x182131);
  const cube = new THREE.BoxGeometry(1, 1, 1);
  const panels: THREE.MeshBasicMaterial[] = [];
  const panel = (color: number, strength: number, x: number, y: number, z: number, w: number, h: number, d: number) => {
    const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(strength), side: THREE.DoubleSide });
    panels.push(mat);
    const mesh = new THREE.Mesh(cube, mat); mesh.position.set(x, y, z); mesh.scale.set(w, h, d); studio.add(mesh);
  };
  panel(0xe3efff, 4, 0, 8, 1, 7, 0.2, 12);
  panel(0x739dcc, 2.2, -7, 2, 0, 0.2, 5, 12);
  panel(0xffd5a2, 2.6, 6, 3, -4, 0.2, 4, 8);
  panel(0x99cfff, 1.6, 0, 0, -9, 10, 3, 0.2);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const target = pmrem.fromScene(studio, 0.08, 0.1, 40, { size: 128 });
  pmrem.dispose(); cube.dispose(); panels.forEach(mat => mat.dispose());
  return target;
}
