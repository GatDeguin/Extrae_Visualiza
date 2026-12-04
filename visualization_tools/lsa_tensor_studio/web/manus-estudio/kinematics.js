import * as THREE from 'three';

export const DIGITS = Object.freeze(['thumb', 'index', 'middle', 'ring', 'pinky']);
const FINGER_JOINTS = ['phalanx-proximal', 'phalanx-intermediate', 'phalanx-distal'];
const THUMB_JOINTS = ['metacarpal', 'phalanx-proximal', 'phalanx-distal'];
const clampPercent = value => THREE.MathUtils.clamp(value, 0, 100);

function boneName(digit, suffix) {
  return digit === 'thumb' ? 'thumb-' + suffix : digit + '-finger-' + suffix;
}

export class HandRig {
  constructor(root, sidePoseTable) {
    this.root = root;
    this.bones = new Map();
    this._jointMap = new Map();
    root.traverse(node => {
      if (node.isBone) this.bones.set(node.name, node);
    });
    this.boneCount = this.bones.size;
    this.poses = new Map();
    for (const [key, values] of Object.entries(sidePoseTable)) {
      const rotations = new Map();
      for (const [name, bone] of this.bones) {
        const pose = values[name];
        rotations.set(name, pose ? new THREE.Quaternion().fromArray(pose).normalize() : bone.quaternion.clone());
      }
      this.poses.set(key, rotations);
    }
    const straight = this.poses.get('straight');
    const grip = this.poses.get('grip');
    this._rows = DIGITS.map((digit, digitIndex) => {
      const segments = digit === 'thumb' ? THUMB_JOINTS : FINGER_JOINTS;
      const row = segments.map((suffix, jointIndex) => {
        const name = boneName(digit, suffix);
        const bone = this.bones.get(name);
        this._jointMap.set(bone, { digit: digitIndex, joint: jointIndex });
        const start = straight.get(name);
        const delta = start.clone().invert().multiply(grip.get(name)).normalize();
        // Choose the short quaternion arc from the authored open to closed skeleton.
        if (delta.w < 0) delta.set(-delta.x, -delta.y, -delta.z, -delta.w);
        const axis = new THREE.Vector3(delta.x, delta.y, delta.z);
        const arc = 2 * Math.atan2(axis.length(), delta.w);
        axis.normalize();
        return { name, bone, axis, arc, openInverse: start.clone().invert() };
      });
      // The distal link owns the fingertip. Each basal link selects its MCP control.
      const tip = this.bones.get(boneName(digit, 'tip'));
      if (tip) this._jointMap.set(tip, {digit: digitIndex, joint: 2});
      const metacarpal = this.bones.get(boneName(digit, 'metacarpal'));
      if (metacarpal) this._jointMap.set(metacarpal, {digit: digitIndex, joint: 0});
      return row;
    });
    this.limits = this._rows.map(row => row.map(entry => THREE.MathUtils.radToDeg(entry.arc)));
    this._values = new Map();
    for (const [key, rotations] of this.poses) {
      this._values.set(key, this._rows.map(row => row.map(({ name, axis, arc, openInverse }) => {
        const delta = openInverse.clone().multiply(rotations.get(name));
        // Isolate twist about the per-joint curl axis, preserving the authored swing.
        const component = delta.x * axis.x + delta.y * axis.y + delta.z * axis.z;
        let theta = 2 * Math.atan2(component, delta.w);
        theta = Math.atan2(Math.sin(theta), Math.cos(theta));
        return arc > 1e-8 ? clampPercent(100 * theta / arc) : 0;
      })));
    }
    this._adjustment = new THREE.Quaternion();
  }

  get jointMap() {
    return this._jointMap;
  }

  values(presetKey) {
    const values = this._values.get(presetKey) || this._values.get('rest');
    return values.map(row => row.slice());
  }

  apply(presetKey, overrides = null, immediate = true) {
    // The scene's motion controller handles transitions. This evaluates one complete FK pose.
    const key = this.poses.has(presetKey) ? presetKey : 'rest';
    const pose = this.poses.get(key);
    const baseValues = this._values.get(key);
    for (const [name, bone] of this.bones) bone.quaternion.copy(pose.get(name));
    if (overrides) {
      this._rows.forEach((row, digit) => row.forEach(({ bone, axis, arc }, joint) => {
        const value = overrides[digit]?.[joint];
        if (!Number.isFinite(value)) return;
        const angle = (clampPercent(value) - baseValues[digit][joint]) * arc / 100;
        bone.quaternion.multiply(this._adjustment.setFromAxisAngle(axis, angle));
      }));
    }
    this.root.updateMatrixWorld(true);
  }
}
