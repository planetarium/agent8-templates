// Character animation: the shared state the movement code writes and
// <Character> plays, plus the clip retargeting for separate-GLB mixamo clips.
import * as THREE from 'three';

/**
 * Movement states. On <Character> each plays `src/assets.json` `anims/<state>` (fall holds the
 * jump); the movement code picks one every frame. `sprint` (faster than run) and `swim` are for a
 * game that adds a sprint speed or water: <Character> loads their clips the first time the state
 * is asked for and shows run / idle until then (with a gun, sprint stays on the gun's run).
 * <AnimatedModel> plays the model's own clip named for the state, else run / walk / idle.
 */
export type AnimState = 'idle' | 'walk' | 'run' | 'sprint' | 'jump' | 'fall' | 'swim';

/** The gun clip set a held item plays (game/hold.ts gunClipSet), null: no gun. */
export type GunSet = 'rifle' | 'pistol' | null;
type MovementKeys = { idle: string; walk: string; run: string };

/**
 * Which `src/assets.json` key idle / walk / run play, per gun clip set. The library has no pistol
 * walk: a short gun walks with the rifle walk (the gun hand doesn't swing; the support arm keeps
 * the rifle pose — an aiming split body puts the pistol idle arms on top, see upperClip).
 */
export const MOVEMENT_KEYS: Record<'plain' | 'rifle' | 'pistol', MovementKeys> = {
  plain: { idle: 'anims/idle', walk: 'anims/walk', run: 'anims/run' },
  rifle: { idle: 'anims/rifle-idle', walk: 'anims/rifle-walk', run: 'anims/rifle-run' },
  pistol: { idle: 'anims/pistol-idle', walk: 'anims/rifle-walk', run: 'anims/pistol-run' },
};
export const movementKeys = (gun: GunSet): MovementKeys => MOVEMENT_KEYS[gun ?? 'plain'];

/**
 * The clip a split body (legs walk, upper body aims) plays on the upper body: the one the legs
 * play, idle when standing; a walking pistol keeps the pistol idle arms (its walk is the rifle
 * walk, whose arms hold a long gun).
 */
export function upperClip(gun: GunSet, moving: boolean, legsClip: string): string {
  return !moving || (gun === 'pistol' && legsClip === 'walk') ? 'idle' : legsClip;
}

/**
 * One-shot moves played over the movement state, each clip `src/assets.json` `anims/<name>`
 * (punch2 / kick2 / kick3: other punches and kicks for combos). `death` holds its last frame;
 * every other name plays once and hands back to the movement state.
 */
export type ActionName = 'attack' | 'punch' | 'punch2' | 'kick' | 'kick2' | 'kick3' | 'cast' | 'hit' | 'dance' | 'death';
export const ACTIONS: readonly ActionName[] = ['attack', 'punch', 'punch2', 'kick', 'kick2', 'kick3', 'cast', 'hit', 'dance', 'death'];

/**
 * Set `action` to play a move: the model plays it once and sets it back to null when the clip
 * ends. `death` stays down until the game sets null — other names are ignored meanwhile, so keep
 * the game's own "dead" flag anyway. To revive, set null and give the next move from the next
 * frame on: the model reads `action` once per frame, so null and a hit set in the same frame are
 * just the hit, and the hit is ignored. Setting the same name again while it plays does nothing; a
 * different name cuts over to it. A move the model has no clip for (load failed, or none to
 * borrow) is dropped — set back to the move still playing, or null — at once; one still loading
 * is dropped after MOVE_WAIT (death waits). A death asked for but still loading also ignores
 * other names. `playing` (written by the model) is the move actually on screen.
 */
export type Acting = {
  action?: ActionName | null;
  playing?: ActionName | null;
  /** Written by the model: the move on screen and how far in, so a re-mounted model carries on. */
  resume?: { name: ActionName; time: number } | null;
};

/** The movement code writes `state` / `jumps` every frame; <Character> plays them. */
export const anim = {
  state: 'idle' as AnimState,
  /** Bump on every take-off so a second jump restarts the clip. */
  jumps: 0,
  /** Attack / hit / death … (see `Acting`): the game sets it, <Character> clears it. */
  action: null as ActionName | null,
  /** The move <Character> is playing (null: none). Templates with a player body hold the player still while it is set, and while `action` is 'death'. */
  playing: null as ActionName | null,
  resume: null as { name: ActionName; time: number } | null,
};

const HIPS = 'mixamorigHips';

/**
 * A move clip that walks the body away (the library's deaths end 0.7 m from where they start)
 * would leave the drawn body off its collider: keep the hips over their rest spot horizontally,
 * vertical motion untouched. Only for a clip whose start → end travel is over `min` metres —
 * swaying in place stays. Call on a retargeted clip with the target rig in its bind pose; returns
 * whether it pinned.
 */
export function pinHipsTravel(clip: THREE.AnimationClip, target: THREE.Object3D, min = 0.05): boolean {
  const hips = target.getObjectByName(HIPS);
  const track = clip.tracks.find((t) => t.name === `${HIPS}.position`);
  if (!hips?.parent || !track) return false;
  target.updateWorldMatrix(true, true);
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(hips.parent.getWorldQuaternion(new THREE.Quaternion()).invert()).normalize();
  const scale = Math.abs(hips.parent.getWorldScale(new THREE.Vector3()).x);
  const v = track.values;
  const n = v.length / 3;
  const travel = new THREE.Vector3(v[(n - 1) * 3] - v[0], v[(n - 1) * 3 + 1] - v[1], v[(n - 1) * 3 + 2] - v[2]);
  travel.addScaledVector(up, -travel.dot(up));
  if (!(travel.length() * scale > min)) return false;
  const rest = hips.position;
  const p = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    p.set(v[i * 3] - rest.x, v[i * 3 + 1] - rest.y, v[i * 3 + 2] - rest.z);
    const rise = p.dot(up); // keep this (vertical), drop the rest (horizontal)
    p.copy(up).multiplyScalar(rise).add(rest);
    v[i * 3] = p.x;
    v[i * 3 + 1] = p.y;
    v[i * 3 + 2] = p.z;
  }
  return true;
}
/** Foot bones (mixamorigLeftFoot, …ToeBase, …Toe_End): the lowest one stands for the ground. */
const FOOT = /(Foot|Toe\w*)$/;

const _v = new THREE.Vector3();

/**
 * Hips height above the lowest foot bone in the bind pose, in the units of the
 * hips' parent (where the hips position track lives), or null without feet.
 */
function legHeight(root: THREE.Object3D, hips: THREE.Object3D): number | null {
  root.updateWorldMatrix(true, true);
  let foot = Infinity;
  root.traverse((o) => {
    if (o !== hips && FOOT.test(o.name)) foot = Math.min(foot, o.getWorldPosition(_v).y);
  });
  if (!Number.isFinite(foot)) return null;
  const height = hips.getWorldPosition(_v).y - foot;
  const s = hips.parent ? hips.parent.getWorldScale(_v) : _v.set(1, 1, 1);
  const scale = (Math.abs(s.x) + Math.abs(s.y) + Math.abs(s.z)) / 3;
  return height > 0 && scale > 0 ? height / scale : null;
}

/**
 * Makes a clip from a separate animation GLB play on `target`:
 * - drops tracks for bones the target does not have
 * - keeps rotations (quaternion) only, plus the hips position
 * - moves the hips around the TARGET's rest hips position: each key becomes
 *   targetRest + (key − sourceRest) × k, so a rig whose origin is the body
 *   centre (hips below the origin) does not float, and k — the ratio of the
 *   two rigs' hips-above-feet heights — keeps a shorter or taller character
 *   from floating or sinking. Without foot bones k falls back to the ratio of
 *   the hips' rest offsets.
 * Call it on the rig in its bind pose (a fresh load or clone, before playing).
 */
export function retarget(clip: THREE.AnimationClip, target: THREE.Object3D, source: THREE.Object3D): THREE.AnimationClip {
  const bones = new Set<string>();
  target.traverse((o) => bones.add(o.name));
  const th = target.getObjectByName(HIPS);
  const sh = source.getObjectByName(HIPS);
  const ratio = th && sh && sh.position.length() > 0 ? th.position.length() / sh.position.length() : 1;
  const tl = th && legHeight(target, th);
  const sl = sh && legHeight(source, sh);
  const k = tl && sl ? tl / sl : ratio;
  const tr = th ? th.position.toArray() : [0, 0, 0];
  const sr = sh ? sh.position.toArray() : [0, 0, 0];

  const tracks: THREE.KeyframeTrack[] = [];
  for (const t of clip.tracks) {
    const dot = t.name.lastIndexOf('.');
    const node = t.name.slice(0, dot);
    const prop = t.name.slice(dot + 1);
    if (!bones.has(node)) continue;
    if (prop === 'quaternion') tracks.push(t);
    else if (prop === 'position' && node === HIPS) {
      const s = t.clone();
      for (let i = 0; i < s.values.length; i++) s.values[i] = tr[i % 3] + (s.values[i] - sr[i % 3]) * k;
      tracks.push(s);
    }
  }
  return new THREE.AnimationClip(clip.name, clip.duration, tracks);
}
