// Shared by every R3F template — import it, don't rewrite it.
// A weapon / tool in a character's hand. <Character> and <AnimatedModel> render it for their
// `hold` prop on the clone they draw; games don't render it directly.
import { Component, Suspense, use, useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import { useGLTF } from '@react-three/drei';
import * as THREE from 'three';
import { latestAssetMeta, loadAssetMeta, useStoredAssetMeta, type AssetMeta } from '../../game/assetMeta';
import { gripFromMeta, gripMatrix, isLength, kindOf, resolveGrip, sceneVertices, type GripKind, type GripOverride } from '../../game/grip';
import { followAim, gunClipSet, holdInHand, yawOf, type Aim, type Muzzle, type Side } from '../../game/hold';

export type { Aim, Muzzle } from '../../game/hold';
export { useAssetMetaWhenRead } from '../../game/assetMeta';

export type Hold = {
  /** Weapon GLB URL (src/assets.json). How it is held comes from the asset's info file (`<url>.meta.json`) by this URL. */
  url: string;
  /** Hand that holds it (default Right). A gun's barrel lies toward the other hand. */
  side?: Side;
  /**
   * Grip values that win over the info file / estimate: `kind`, `lengthM`, `muzzleTip` one by
   * one (e.g. `{ lengthM: 0.9 }`); `point`, `forward`, `up` only all three together.
   */
  override?: GripOverride;
  /** Kind when the info file has no grip and its tags / file name do not tell (gun / blade / hafted / polearm / bow). */
  kind?: GripKind;
  /**
   * Gun only: where it points. World yaw (0 = +z, atan2(dx, dz)), pitch (up +), weight 0–1; mutate
   * it per frame. `weight` is how much of the way from the movement facing to the aim the body
   * goes (0 = not aiming, 0.5 = half the yaw / pitch difference, 1 = on the aim), the same for a
   * split body (`<Character>`, right hand) and a whole-body turn; the barrel stays within 60° of
   * the body either way. To stop aiming for a moment keep the object and set `weight` to 0 —
   * adding / removing `aim` on a gun swaps the clip set (the character re-mounts). Weight 1 is on
   * the aim the same frame; a part weight turns to a far-off target at a limited rate instead of
   * jumping, and under 0.1 the upper body fades between its clip pose and the aim. A yaw, pitch or
   * weight that is not a finite number counts as not aiming.
   */
  aim?: Aim;
  /**
   * Gun only: filled every frame with the muzzle's world position / direction — start shots here.
   * An object that is no longer passed (replaced, or the weapon is gone) is left `valid: false`.
   */
  muzzle?: Muzzle;
  /** Gun idle / walk / run clips while holding a gun (default true): rifle ones, pistol ones for a short gun (`gunClips`). */
  rifleClips?: boolean;
};

/** A muzzle object to pass as `hold.muzzle` (read `.valid` before using it). */
export const newMuzzle = (): Muzzle => ({ x: 0, y: 0, z: 0, dx: 0, dy: 0, dz: 1, valid: false });

/** The kind a hold is held as: override > info file grip > `hold.kind` > info file tags / file name. */
export function holdKind(hold: Hold, meta: AssetMeta | null): GripKind {
  return hold.override?.kind ?? gripFromMeta(meta)?.kind ?? hold.kind ?? kindOf(meta, hold.url);
}

/**
 * Whether this hold plays the rifle clips: a gun, unless `rifleClips: false`. `meta` = the
 * weapon's info file (`useAssetMetaWhenRead(hold?.url)`; null until it arrives).
 */
export function usesRifleClips(hold: Hold | undefined, meta: AssetMeta | null) {
  if (!hold || hold.rifleClips === false) return false;
  return holdKind(hold, meta) === 'gun';
}

/**
 * The gun clip set a hold plays (game/hold.ts `gunClipSet`): 'pistol' for a short gun (`lengthM`
 * ≤ PISTOL_MAX_M from `override`, else the info file; with neither, a pistol / revolver / handgun
 * file name), 'rifle' for any other gun, null when not holding a gun (or `rifleClips: false`).
 */
export function gunClips(hold: Hold | undefined, meta: AssetMeta | null): 'rifle' | 'pistol' | null {
  if (!hold) return null;
  // an override length counts only if it is a real length (the same check the grip uses)
  const own = hold.override?.lengthM;
  return gunClipSet(holdKind(hold, meta), isLength(own) ? own : gripFromMeta(meta)?.lengthM, hold.url, hold.rifleClips !== false);
}

const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();

/**
 * A character aiming a gun faces the aim: turns `group` (the drawn model, under the body the
 * movement code rotates) toward `hold.aim.yaw` by its weight, and back when the aim drops. The
 * movement code's facing is left alone. No gun or no aim: the group stays at 0.
 */
export function useBodyFollowsAim(group: RefObject<THREE.Group | null>, hold: Hold | undefined, meta: AssetMeta | null, paused?: () => boolean) {
  const gun = !!hold && holdKind(hold, meta) === 'gun';
  const held = useRef(hold?.aim);
  held.current = gun ? hold?.aim : undefined;
  useFrame((_, delta) => {
    const g = group.current;
    // during a move (a punch, a death) the body holds still instead of turning to the aim
    if (!g || paused?.()) return;
    const aim = held;
    if (!aim.current && g.rotation.y === 0) return;
    let parentYaw = 0;
    if (g.parent) {
      g.parent.getWorldQuaternion(_q);
      _v.set(0, 0, 1).applyQuaternion(_q);
      parentYaw = yawOf(_v.x, _v.z);
    }
    const y = followAim(g.rotation.y, parentYaw, aim.current, Math.min(delta, 0.1));
    g.rotation.y = Math.abs(y) < 1e-4 && !aim.current ? 0 : y;
  });
}

/** A weapon that fails to load or attach is left out; the character and the game go on. */
class HoldBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.warn('held weapon left out', error);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** `paused`: while it returns true (a move playing) the gun does not turn to the aim. */
type Internal = { rig: THREE.Object3D; aimByBody?: boolean; paused?: () => boolean };
type Info = { info: Promise<AssetMeta | null> };

function Prop({ rig, url, side, override, kind, aim, muzzle, aimByBody, paused, info }: Hold & Internal & Info) {
  const gltf = useGLTF(url);
  // the info file (<url>.meta.json): suspends like useGLTF; null = none (404, other host, timeout)
  const first = use(info);
  // …and when this request failed in passing and a later one (another character's, the next
  // mount's) gets the file, the stored answer: the weapon is re-held with its real grip
  useStoredAssetMeta(url);
  const meta = latestAssetMeta(url, first);
  // aim / muzzle are read while drawing: keep the latest without re-attaching
  const live = useRef({ aim, muzzle, aimByBody, paused });
  live.current = { aim, muzzle, aimByBody, paused };
  const overrideKey = JSON.stringify(override ?? null);
  useLayoutEffect(() => {
    const model = gltf.scene.clone(true);
    model.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) o.castShadow = true;
    });
    const pos = sceneVertices(model);
    const res = resolveGrip(pos, { grip: gripFromMeta(meta), override: JSON.parse(overrideKey) ?? undefined, kind: kind ?? kindOf(meta, url) });
    const { matrix, tip } = gripMatrix(pos, res.grip);
    const prop = new THREE.Group();
    prop.name = 'held-prop';
    prop.matrixAutoUpdate = false;
    prop.matrix.copy(matrix);
    prop.add(model);
    const held = holdInHand(rig, prop, {
      kind: res.grip.kind,
      side,
      tip,
      get aim() {
        return live.current.paused?.() ? undefined : live.current.aim;
      },
      get muzzle() {
        return live.current.muzzle;
      },
      aimByBody: () => !!live.current.aimByBody,
    });
    held.holder.userData.held = { url, kind: res.grip.kind, source: res.source, lengthM: res.grip.lengthM, muzzleTip: !!res.grip.muzzleTip, fit: held.fit };
    return held.dispose;
  }, [rig, gltf, meta, url, side, overrideKey, kind]);
  return null;
}

/** Render inside the model component, with `rig` = the clone that is drawn. */
export function HeldProp(props: Hold & Internal) {
  // asked once per mount and kept: after a failure that may pass, the next mount asks again
  const info = useMemo(() => loadAssetMeta(props.url), [props.url]);
  return (
    <HoldBoundary key={props.url}>
      <Suspense fallback={null}>
        <Prop {...props} info={info} />
      </Suspense>
    </HoldBoundary>
  );
}
