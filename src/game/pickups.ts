import { setInstanceCount, uploadActiveEntries } from './bufferUpdates';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { ARENA_RADIUS, clamp } from './config';
import type { Game } from './game';

export type PickupKind =
  | 'xp'
  | 'coin'
  | 'shard'
  | 'heal'
  | 'magnet'
  | 'overdrive'
  | 'invuln'
  | 'emp'
  | 'overcharge'
  | 'dark_matter';

const KINDS: PickupKind[] = [
  'xp',
  'coin',
  'shard',
  'heal',
  'magnet',
  'overdrive',
  'invuln',
  'emp',
  'overcharge',
  'dark_matter',
];

interface Pickup {
  active: boolean;
  kind: PickupKind;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  value: number;
  rot: number;
  magnet: boolean;
  speed: number;
  life: number;
  phase: number;
}

const tmpColor = new THREE.Color();

function mergeParts(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const parts = geos.map(g => {
    if (!g.index) return g;
    const plain = g.toNonIndexed(); g.dispose(); return plain;
  });
  for (const g of parts) {
    for (const name of Object.keys(g.attributes)) {
      if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
    }
    if (!g.attributes.normal) g.computeVertexNormals();
  }
  const merged = mergeGeometries(parts, false);
  for (const g of parts) g.dispose();
  if (!merged) return new THREE.BoxGeometry(0.3, 0.3, 0.3);
  merged.computeVertexNormals();
  return merged;
}

/** Coletáveis 3D luminescentes com atração magnética suave. */
export class PickupSystem {
  private pool: Pickup[] = [];
  private meshes: Record<PickupKind, THREE.InstancedMesh>;
  private dummy = new THREE.Object3D();
  private time = 0;
  private caps: Record<PickupKind, number> = {
    xp: 700,
    coin: 200,
    shard: 60,
    heal: 20,
    magnet: 10,
    overdrive: 6,
    invuln: 6,
    emp: 6,
    overcharge: 6,
    dark_matter: 6,
  };
  private max = 1000;

  constructor(scene: THREE.Scene) {
    for (let i = 0; i < this.max; i++) {
      this.pool.push({ active: false, kind: 'xp', x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, value: 1, rot: 0, magnet: false, speed: 0, life: 0, phase: 0 });
    }
    const mk = (geo: THREE.BufferGeometry, count: number, emissiveMult = 1, metalness = 0.5, roughness = 0.2) => {
      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(0.4, 0.4, 0.4),
        emissive: new THREE.Color(0xffffff),
        emissiveIntensity: emissiveMult * 0.35,
        metalness,
        roughness,
      });
      mat.customProgramCacheKey = () => 'pickup_standard';
      mat.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <emissivemap_fragment>',
          '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance *= vColor.rgb;'
        );
      };
      const m = new THREE.InstancedMesh(geo, mat, count);
      m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3);
      setInstanceCount(m, 0);
      m.frustumCulled = false;
      scene.add(m);
      return m;
    };

    // 1. Gema Lapidada (Brilliant-cut diamond facetado para XP)
    const xpGeo = mergeParts([
      // Coroa superior facetada com mesa plana
      new THREE.CylinderGeometry(0.18, 0.36, 0.18, 8).translate(0, 0.09, 0),
      // Pavilhão cônico pontiagudo inferior
      new THREE.ConeGeometry(0.36, 0.42, 8).rotateX(Math.PI).translate(0, -0.21, 0),
      // Cinta do brilhante
      new THREE.CylinderGeometry(0.37, 0.37, 0.04, 8),
    ]);

    // 2. Moeda Ciberpunk Elegante (Medalhão coplanar com borda canelada, centro rebaixado e brasão em relevo)
    const coinGeo = mergeParts([
      // Aro toroidal externo canelado (plano XY)
      new THREE.TorusGeometry(0.32, 0.04, 8, 24),
      // Disco interno do medalhão alinhado ao plano XY
      new THREE.CylinderGeometry(0.30, 0.30, 0.05, 20).rotateX(Math.PI / 2),
      // Brasão estelar central lapidado em alto-relevo
      new THREE.OctahedronGeometry(0.14, 0).scale(1, 1, 0.6),
      // 4 dentes/ranhuras estéticas nas bordas
      new THREE.BoxGeometry(0.06, 0.08, 0.07).translate(0.33, 0, 0),
      new THREE.BoxGeometry(0.06, 0.08, 0.07).translate(-0.33, 0, 0),
      new THREE.BoxGeometry(0.08, 0.06, 0.07).translate(0, 0.33, 0),
      new THREE.BoxGeometry(0.08, 0.06, 0.07).translate(0, -0.33, 0),
    ]);

    // 3. Fragmento Cósmico Lapidado (Prisma alienígena assimétrico)
    const shardGeo = mergeParts([
      new THREE.OctahedronGeometry(0.42, 0).scale(0.55, 1.6, 0.68),
      new THREE.OctahedronGeometry(0.3, 0).scale(0.42, 1.1, 0.42).rotateZ(0.4).translate(0.14, -0.06, 0.05),
      new THREE.OctahedronGeometry(0.22, 0).scale(0.35, 0.8, 0.35).rotateX(-0.5).translate(-0.12, -0.15, -0.08),
    ]);

    // 4. Cápsula Nanite Médica (Cruz 3D volumétrica totalmente visível com núcleo e anel orbital)
    const healGeo = mergeParts([
      // Braço horizontal da cruz médica
      new THREE.BoxGeometry(0.52, 0.16, 0.22),
      // Braço vertical da cruz médica
      new THREE.BoxGeometry(0.16, 0.52, 0.22),
      // Núcleo esférico central proeminente
      new THREE.SphereGeometry(0.15, 10, 8),
      // Anel orbital de contenção horizontal
      new THREE.TorusGeometry(0.34, 0.035, 6, 20).rotateX(Math.PI / 2),
      // 4 cantos de proteção nanotecnológica
      new THREE.BoxGeometry(0.08, 0.08, 0.24).translate(0.22, 0.22, 0),
      new THREE.BoxGeometry(0.08, 0.08, 0.24).translate(-0.22, 0.22, 0),
      new THREE.BoxGeometry(0.08, 0.08, 0.24).translate(0.22, -0.22, 0),
      new THREE.BoxGeometry(0.08, 0.08, 0.24).translate(-0.22, -0.22, 0),
    ]);

    // 5. Atrator Quântico de Fluxo (Torus acelerador com pólos magnéticos)
    const magnetGeo = mergeParts([
      new THREE.TorusGeometry(0.34, 0.065, 8, 24),
      new THREE.BoxGeometry(0.18, 0.16, 0.14).translate(0.34, 0, 0),
      new THREE.BoxGeometry(0.18, 0.16, 0.14).translate(-0.34, 0, 0),
      new THREE.OctahedronGeometry(0.12, 0),
    ]);

    // 6. Overdrive Temporal (Anel de Chronos com prisma taquiônico)
    const overdriveGeo = mergeParts([
      new THREE.TorusGeometry(0.34, 0.05, 8, 24),
      new THREE.OctahedronGeometry(0.20, 0).scale(0.8, 1.4, 0.8),
      new THREE.CylinderGeometry(0.04, 0.04, 0.5, 6),
    ]);

    // 7. Escudo de Invulnerabilidade Quântica (Aegis prismática lapidada)
    const invulnGeo = mergeParts([
      new THREE.DodecahedronGeometry(0.26, 0),
      new THREE.TorusGeometry(0.36, 0.04, 6, 20).rotateX(Math.PI / 2),
      new THREE.ConeGeometry(0.12, 0.4, 4).translate(0, 0.28, 0),
      new THREE.ConeGeometry(0.12, 0.4, 4).rotateX(Math.PI).translate(0, -0.28, 0),
    ]);

    // 8. Bomba EMP Orbital (Ogiva com anéis e espigões eletromagnéticos)
    const empGeo = mergeParts([
      new THREE.CylinderGeometry(0.18, 0.18, 0.4, 8),
      new THREE.SphereGeometry(0.16, 8, 8),
      new THREE.BoxGeometry(0.55, 0.06, 0.06),
      new THREE.BoxGeometry(0.06, 0.06, 0.55),
      new THREE.TorusGeometry(0.28, 0.03, 6, 16).rotateX(Math.PI / 2),
    ]);

    // 9. Núcleo de Sobrecarga Plasmática (Reator de fissão em chamas)
    const overchargeGeo = mergeParts([
      new THREE.OctahedronGeometry(0.24, 0).scale(1.2, 1.2, 1.2),
      new THREE.TorusGeometry(0.34, 0.045, 6, 18),
      new THREE.TorusGeometry(0.24, 0.035, 6, 16).rotateX(Math.PI / 2),
      new THREE.SphereGeometry(0.12, 6, 6),
    ]);

    // 10. Super Ímã de Matéria Escura (Vórtice com anéis gravitacionais cruzados)
    const darkMatterGeo = mergeParts([
      new THREE.IcosahedronGeometry(0.22, 0),
      new THREE.TorusGeometry(0.36, 0.035, 6, 20).rotateX(0.5),
      new THREE.TorusGeometry(0.36, 0.035, 6, 20).rotateX(-0.5),
      new THREE.OctahedronGeometry(0.14, 0).scale(0.6, 1.5, 0.6),
    ]);

    this.meshes = {
      xp: mk(xpGeo, this.caps.xp, 1.4, 0.45, 0.18),
      coin: mk(coinGeo, this.caps.coin, 1.2, 0.8, 0.22),
      shard: mk(shardGeo, this.caps.shard, 1.6, 0.4, 0.15),
      heal: mk(healGeo, this.caps.heal, 1.3, 0.35, 0.22),
      magnet: mk(magnetGeo, this.caps.magnet, 1.2, 0.7, 0.2),
      overdrive: mk(overdriveGeo, this.caps.overdrive, 1.5, 0.3, 0.15),
      invuln: mk(invulnGeo, this.caps.invuln, 1.6, 0.8, 0.18),
      emp: mk(empGeo, this.caps.emp, 1.5, 0.5, 0.2),
      overcharge: mk(overchargeGeo, this.caps.overcharge, 1.6, 0.4, 0.15),
      dark_matter: mk(darkMatterGeo, this.caps.dark_matter, 1.7, 0.2, 0.12),
    };
  }

  countKind(kind: PickupKind) {
    let n = 0;
    for (const p of this.pool) if (p.active && p.kind === kind) n++;
    return n;
  }

  spawn(kind: PickupKind, x: number, z: number, value = 1, pop = true) {
    // Fusão de gemas quando o limite é atingido (mantém draw calls baixas)
    let slot = this.pool.find(p => !p.active);
    if (!slot || (kind === 'xp' && this.countKind('xp') >= this.caps.xp - 5)) {
      if (kind === 'xp') {
        const cands = this.pool.filter(p => p.active && p.kind === 'xp');
        if (cands.length) {
          const t = cands[Math.floor(Math.random() * cands.length)];
          t.value += value;
          return;
        }
      }
      if (!slot) return;
    }
    const p = slot;
    p.active = true;
    p.kind = kind;
    p.x = x; p.z = z; p.y = 0.6;
    const a = Math.random() * Math.PI * 2;
    const s = pop ? 2 + Math.random() * 4 : 0;
    p.vx = Math.cos(a) * s; p.vz = Math.sin(a) * s; p.vy = pop ? 6 + Math.random() * 5 : 0;
    p.value = value;
    p.rot = Math.random() * Math.PI * 2;
    p.magnet = false;
    p.speed = 0;
    p.life = kind === 'xp' ? 90 : 120;
    p.phase = Math.random() * Math.PI * 2;
  }

  magnetAll() {
    for (const p of this.pool) if (p.active) p.magnet = true;
  }

  update(dt: number, game: Game) {
    this.time += dt;
    const pl = game.player;
    const mr = pl.stats.magnet;
    const mr2 = mr * mr;
    for (const p of this.pool) {
      if (!p.active) continue;
      p.life -= dt;
      if (p.life <= 0) { p.active = false; continue; }
      p.rot += dt * (p.kind === 'coin' ? 4 : 2.2);
      const dx = pl.x - p.x, dz = pl.z - p.z;
      const d2 = dx * dx + dz * dz;
      if (!p.magnet && pl.alive && (d2 < mr2 || (p.kind === 'magnet' || p.kind === 'heal' || p.kind === 'overdrive' || p.kind === 'invuln' || p.kind === 'emp' || p.kind === 'overcharge' || p.kind === 'dark_matter') && d2 < 7)) p.magnet = true;
      if (p.magnet && pl.alive) {
        const d = Math.sqrt(d2) || 0.001;
        p.speed = Math.min(46, p.speed + dt * 70);
        const step = Math.min(d, p.speed * dt);
        p.x += dx / d * step;
        p.z += dz / d * step;
        p.y += (1.0 - p.y) * Math.min(1, dt * 8);
        if (d < 1.1) {
          p.active = false;
          game.collect(p.kind, p.value, p.x, p.z);
          continue;
        }
      } else {
        if (p.vy !== 0 || p.y > 0.6) {
          p.vy -= 24 * dt;
          p.y += p.vy * dt;
          p.x += p.vx * dt;
          p.z += p.vz * dt;
          p.vx *= 0.96; p.vz *= 0.96;
          if (p.y <= 0.6) { p.y = 0.6; p.vy = Math.abs(p.vy) > 2 ? -p.vy * 0.35 : 0; }
          const r = Math.hypot(p.x, p.z);
          if (r > ARENA_RADIUS - 1) { p.x *= (ARENA_RADIUS - 1) / r; p.z *= (ARENA_RADIUS - 1) / r; }
        }
      }
    }
    this.render();
  }

  private render() {
    const counts: Record<PickupKind, number> = {
      xp: 0,
      coin: 0,
      shard: 0,
      heal: 0,
      magnet: 0,
      overdrive: 0,
      invuln: 0,
      emp: 0,
      overcharge: 0,
      dark_matter: 0,
    };
    const d = this.dummy;
    for (const p of this.pool) {
      if (!p.active) continue;
      const mesh = this.meshes[p.kind];
      const i = counts[p.kind];
      if (i >= this.caps[p.kind]) continue;
      const bob = Math.sin(this.time * 3 + p.phase) * 0.12;
      const blink = p.life < 8 ? (Math.sin(this.time * 14) > 0 ? 1 : 0.3) : 1;
      d.position.set(p.x, p.y + bob + 0.15, p.z);
      let s = 1;
      if (p.kind === 'xp') s = p.value >= 20 ? 1.8 : p.value >= 8 ? 1.45 : p.value >= 3 ? 1.2 : 1;
      if (p.kind === 'coin') d.rotation.set(0.25, p.rot, 0);
      else if (p.kind === 'magnet') d.rotation.set(0.4, p.rot, Math.sin(p.rot) * 0.3);
      else if (p.kind === 'overdrive') d.rotation.set(0.3, p.rot * 1.5, Math.sin(p.rot) * 0.2);
      else if (p.kind === 'invuln') d.rotation.set(0.2, p.rot, Math.cos(p.rot) * 0.2);
      else if (p.kind === 'emp') d.rotation.set(0, p.rot * 2, 0);
      else if (p.kind === 'overcharge') d.rotation.set(p.rot * 1.2, p.rot * 1.5, 0);
      else if (p.kind === 'dark_matter') d.rotation.set(Math.sin(p.rot) * 0.4, p.rot * 2, Math.cos(p.rot) * 0.4);
      else d.rotation.set(0, p.rot, p.kind === 'shard' ? Math.sin(p.rot * 0.5) * 0.4 : 0);
      d.scale.setScalar(s * (p.magnet ? 0.85 : 1));
      d.updateMatrix();
      mesh.setMatrixAt(i, d.matrix);
      if (p.kind === 'xp') {
        if (p.value >= 20) tmpColor.setHex(0xffd040);
        else if (p.value >= 8) tmpColor.setHex(0xff3cf0);
        else if (p.value >= 3) tmpColor.setHex(0x4d6dff);
        else tmpColor.setHex(0x00e5ff);
      } else if (p.kind === 'coin') tmpColor.setHex(0xffc040);
      else if (p.kind === 'shard') tmpColor.setHex(0xff60ff);
      else if (p.kind === 'heal') tmpColor.setHex(0x40ff90);
      else if (p.kind === 'magnet') tmpColor.setHex(0xa0e0ff);
      else if (p.kind === 'overdrive') tmpColor.setHex(0x00f0ff);
      else if (p.kind === 'invuln') tmpColor.setHex(0xffd700);
      else if (p.kind === 'emp') tmpColor.setHex(0xa855f7);
      else if (p.kind === 'overcharge') tmpColor.setHex(0xff5500);
      else if (p.kind === 'dark_matter') tmpColor.setHex(0xf43f5e);
      const k = 1.05 * blink;
      mesh.instanceColor!.setXYZ(i, clamp(tmpColor.r * k, 0, 2.5), clamp(tmpColor.g * k, 0, 2.5), clamp(tmpColor.b * k, 0, 2.5));
      counts[p.kind]++;
    }
    for (const k of KINDS) {
      const m = this.meshes[k];
      setInstanceCount(m, counts[k]);
      uploadActiveEntries(m.instanceMatrix, m.count);
      uploadActiveEntries(m.instanceColor!, m.count);
    }
  }

  clear() {
    for (const p of this.pool) p.active = false;
    for (const k of KINDS) setInstanceCount(this.meshes[k], 0);
  }
}
