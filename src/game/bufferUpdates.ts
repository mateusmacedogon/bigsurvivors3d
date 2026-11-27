import { Object3D, type BufferAttribute, type InstancedMesh } from 'three';

/** These pools pack all visible entries at the start of the buffer each frame. */
export function uploadActiveEntries(attribute: BufferAttribute, count: number) {
  if (count === 0) return;
  attribute.clearUpdateRanges();
  attribute.addUpdateRange(0, count * attribute.itemSize);
  attribute.needsUpdate = true;
}

// Let the first scene render initialize shaders and buffers before hiding an empty pool.
const prepared = new WeakSet<Object3D>();
function finishFirstRender(this: Object3D) {
  prepared.add(this);
  this.onAfterRender = Object3D.prototype.onAfterRender;
}

export function setBatchVisible(object: Object3D, active: boolean) {
  if (prepared.has(object)) {
    object.visible = active;
  } else {
    object.onAfterRender = finishFirstRender;
    object.visible = true;
  }
}

export function setInstanceCount(mesh: InstancedMesh, count: number) {
  mesh.count = count;
  setBatchVisible(mesh, count > 0);
}
