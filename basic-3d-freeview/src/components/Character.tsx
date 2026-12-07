import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import { useAnimations, useGLTF } from '@react-three/drei';
import * as THREE from 'three';
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import assets from '../assets.json';
import { PLAYER } from '../config';
import { newActionState, setMoveClips, stepAction } from '../game/actions';
import { ACTIONS, anim, retarget, type ActionName, type AnimState } from '../game/anim';
import { aimBlend, aimSpine, findSpine, splitClip, splitsBody, stepLegs, weightedAim, type AimArc, type LegState } from '../game/aimRig';
import type { AssetMeta } from '../game/assetMeta';
import { findHand, yawOf } from '../game/hold';
import { ACTION_URLS, EARLY_MOVES, LazyClips, animUrl, type ClipMap } from './models/LazyClips';
import { HeldProp, gunClips, useAssetMetaWhenRead, useBodyFollowsAim, type Hold } from './models/HeldProp';

const MODEL = assets.models['characters/base'].url;
const CLIP_URLS = {
  idle: assets.animations['anims/idle'].url,
  walk: assets.animations['anims/walk'].url,
  run: assets.animations['anims/run'].url,
  jump: assets.animations['anims/jump'].url,
};
/** Holding a gun: rifle idle / walk / run (no rifle jump in the library). */
const RIFLE_URLS: typeof CLIP_URLS = {
  ...CLIP_URLS,
  idle: assets.animations['anims/rifle-idle'].url,
  walk: assets.animations['anims/rifle-walk'].url,
  run: assets.animations['anims/rifle-run'].url,
};
/**
 * Holding a short gun: pistol idle / run. The library has no pistol walk, so walk is the rifle
 * walk — both hands stay on the gun (the plain walk would swing the gun hand).
 */
const PISTOL_URLS: typeof CLIP_URLS = {
  ...CLIP_URLS,
  idle: assets.animations['anims/pistol-idle'].url,
  walk: assets.animations['anims/rifle-walk'].url,
  run: assets.animations['anims/pistol-run'].url,
};
const GUN_URLS = { rifle: RIFLE_URLS, pistol: PISTOL_URLS };
type ClipName = keyof typeof CLIP_URLS;
const CLIP_NAMES = Object.keys(CLIP_URLS) as ClipName[];
/** Falling reuses the jump clip (held on its last frame). */
const CLIP_OF: Record<AnimState, string> = { idle: 'idle', walk: 'walk', run: 'run', sprint: 'sprint', jump: 'jump', fall: 'jump', swim: 'swim' };
/**
 * The sprint / swim loops load the first time their state is asked for; until then the state
 * plays the clip here. With a gun, sprint stays on the gun's run.
 */
const LATE_FALLBACK: Record<string, ClipName> = { sprint: 'run', swim: 'idle' };
const LOOP_URLS = Object.fromEntries(['sprint', 'swim'].flatMap((n) => (animUrl(n) ? [[n, animUrl(n)!]] : [])));
const LOOP_URLS_GUN = Object.fromEntries(Object.entries(LOOP_URLS).filter(([n]) => n !== 'sprint'));
/** Moves with no clip URL in src/assets.json: asking for one is dropped at once. */
const NO_URL = ACTIONS.filter((n) => !ACTION_URLS[n]);
const FADE = 0.15;
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();

/** Shown until the model has loaded. */
function Capsule() {
  const r = PLAYER.radius;
  return (
    <>
      <mesh position={[0, PLAYER.height / 2, 0]} castShadow>
        <capsuleGeometry args={[r, PLAYER.height - 2 * r, 6, 16]} />
        <meshStandardMaterial color="#4f8ef7" />
      </mesh>
      {/* visor marks the facing direction (+z) */}
      <mesh position={[0, PLAYER.height - 0.35, r - 0.02]}>
        <boxGeometry args={[0.4, 0.14, 0.12]} />
        <meshStandardMaterial color="#1b1b1b" />
      </mesh>
    </>
  );
}

function Model({ hold, meta }: { hold?: Hold; meta: AssetMeta | null }) {
  const gltf = useGLTF(MODEL);
  const gun = gunClips(hold, meta);
  const urls = gun ? GUN_URLS[gun] : CLIP_URLS;
  const sources = useGLTF(CLIP_NAMES.map((n) => urls[n]));
  // split body: a gun with an aim, in the right hand (a left-hand gun keeps the whole-body turn)
  const aiming = splitsBody(gun !== null, hold);
  const { scene, clips, split } = useMemo(() => {
    const scene = clone(gltf.scene);
    scene.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) o.castShadow = true;
    });
    const full = CLIP_NAMES.map((name, i) => {
      const c = retarget(sources[i].animations[0], scene, sources[i].scene);
      c.name = name;
      return c;
    });
    // aiming a gun on a rig with a spine: legs and upper body play separately (game/aimRig.ts)
    const split = aiming ? findSpine(scene) : null;
    const clips = split ? full.flatMap((c) => Object.values(splitClip(c, split))) : full;
    return { scene, clips, split };
  }, [gltf, sources, aiming]);

  const group = useRef<THREE.Group>(null);
  const acting = useRef(false);
  const paused = useCallback(() => acting.current, []);
  // aiming a gun without a split body: the whole drawn body turns to the aim (not during a move)
  useBodyFollowsAim(group, split ? undefined : hold, meta, paused);
  const { actions, mixer } = useAnimations(clips, group);
  const current = useRef<string | null>(null);
  const jumps = useRef(anim.jumps);
  // moves (anim.action: attack / hit / death …): attack / hit / death load once the character
  // shows, any other the first time it is asked for
  // (seeded here, not in an effect: cached clips report from the children's effects, which run first)
  const moves = useRef(newActionState(NO_URL));
  const [wanted, setWanted] = useState<ReadonlySet<ActionName>>(() => new Set(EARLY_MOVES));
  const moveUrls = useMemo(() => Object.fromEntries([...wanted].flatMap((n) => (ACTION_URLS[n] ? [[n, ACTION_URLS[n]!]] : []))), [wanted]);
  const onMoves = useCallback((c: ClipMap, settled: ReadonlySet<string>) => setMoveClips(moves.current, c, [...settled, ...NO_URL] as ActionName[]), []); // sprint / swim loops, loaded the first time their state is asked for
  const late = useRef<ClipMap>({});
  const [loops, setLoops] = useState(false);
  const onLoops = useCallback((c: ClipMap) => void (late.current = c), []);
  /** The playing action of a clip: one of the first four (drei) or a late-loaded loop. */
  const actionOf = (name: string, g: THREE.Object3D) => actions[name] ?? (late.current[name] ? mixer.clipAction(late.current[name], g) : null);

  // gone (or re-mounted with other clips) mid-move: don't leave the player held still — a re-mount
  // carries the move on from `anim.resume`, and the player code keeps holding still for a death
  useEffect(
    () => () => {
      anim.playing = null;
    },
    [],
  );

  useEffect(() => {
    const jump = actions.jump;
    if (!jump) return;
    jump.setLoop(THREE.LoopOnce, 1);
    jump.clampWhenFinished = true;
  }, [actions]);

  // a move over everything else; otherwise the movement state's clip, cross-faded.
  useFrame(() => {
    const g = group.current;
    if (!g) return;
    const ask = anim.action;
    if (ask && !wanted.has(ask) && ACTION_URLS[ask]) setWanted(new Set([...wanted, ask])); // first time: load it
    const step = stepAction(moves.current, anim, mixer, g, current.current ? actionOf(current.current, g) : null, FADE);
    acting.current = step === 'start' || step === 'playing';
    if (acting.current || step === 'ended') current.current = null; // fade the movement clip back in after
    if (acting.current) return;
    const want = CLIP_OF[anim.state];
    if (!loops && LATE_FALLBACK[want]) setLoops(true);
    const name = actions[want] || late.current[want] ? want : (LATE_FALLBACK[want] ?? want);
    const tookOff = anim.jumps !== jumps.current;
    jumps.current = anim.jumps;
    if (name === current.current && !(tookOff && name === 'jump')) return;
    const next = actionOf(name, g);
    if (!next) return;
    const prev = current.current ? actionOf(current.current, g) : null;
    if (prev === next) next.reset().play();
    else {
      next.reset().fadeIn(FADE).play();
      prev?.fadeOut(FADE);
    }
    // a move ended in mid-air: carry on falling from the jump's last frame, not a new take-off
    if (step === 'ended' && name === 'jump' && anim.state === 'fall' && !tookOff) next.time = next.getClip().duration;
    current.current = name;
  });

  // Split body (after the mixer has posed the rig): the legs walk where the character moves —
  // backwards when the aim is behind — and the upper body holds the rifle pose turned onto the aim.
  const legs = useRef<LegState | null>(null);
  const arc = useRef<AimArc>({ delta: 0 });
  const upper = useRef<string | null>(null);
  const freshSpine = () => ({ base: [] as THREE.Quaternion[], set: [] as THREE.Quaternion[], corrYaw: 0, corrPitch: 0 });
  const spineState = useRef(freshSpine());
  /** Seconds left before aiming resumes after a move (its clip is still fading out). */
  const settle = useRef(0);
  const hands = useMemo(() => {
    const grip = findHand(scene, 'Right');
    return grip ? { grip, support: findHand(scene, 'Left') } : null;
  }, [scene]);
  const failed = useRef(false);
  useFrame((_, delta) => {
    const g = group.current;
    const aim = hold?.aim;
    if (!split || !g || !aim || failed.current) return;
    try {
      aimFrame(g, aim, delta);
    } catch (e) {
      failed.current = true; // keep the game running: legs and arms just play the clips
      console.warn('split-body aiming stopped', e);
    }
  });
  function aimFrame(g: THREE.Group, aim: NonNullable<Hold['aim']>, delta: number) {
    if (acting.current || anim.state === 'swim') {
      // a move or swimming plays the whole body: the upper-body clip steps aside until it ends
      if (upper.current) actions[upper.current]?.fadeOut(FADE);
      upper.current = null;
      // the move's pose says nothing about the gun: aim again from scratch once it has faded out
      spineState.current = freshSpine();
      settle.current = FADE;
      return;
    }
    settle.current = Math.max(0, settle.current - delta);
    const moving = anim.state === 'walk' || anim.state === 'run' || anim.state === 'sprint';
    // the upper body holds the gun pose of the clip the legs play; a walking pistol keeps the
    // pistol idle arms (its walk is the rifle walk, whose arms hold a long gun)
    const legsClip = current.current ?? 'idle';
    const up = `${!moving || (gun === 'pistol' && legsClip === 'walk') ? 'idle' : legsClip}:up`;
    if (up !== upper.current) {
      actions[up]?.reset().fadeIn(FADE).play();
      if (upper.current) actions[upper.current]?.fadeOut(FADE);
      upper.current = up;
    }
    g.parent?.getWorldQuaternion(_q);
    _v.set(0, 0, 1).applyQuaternion(_q);
    const moveYaw = yawOf(_v.x, _v.z); // the movement code turns the parent to the walking direction
    // weight = how far from the movement facing toward the aim (0 = not aiming, 1 = on the aim);
    // `arc` keeps an aim straight behind on the side it came round on
    const to = weightedAim(aim, moveYaw, arc.current, Math.min(delta, 0.1));
    legs.current = stepLegs(legs.current ?? { yaw: moveYaw, reversed: false, turning: false }, to.yaw, moveYaw, moving, Math.min(delta, 0.1));
    g.rotation.y = Math.atan2(Math.sin(legs.current.yaw - moveYaw), Math.cos(legs.current.yaw - moveYaw));
    const lower = current.current ? actions[current.current] : null; // the clip the movement code resolved
    if (lower) lower.timeScale = moving && legs.current.reversed ? -1 : 1;
    if (hands && to.weight > 0 && settle.current === 0) aimSpine(split!, hands, to, legs.current.yaw, spineState.current, aimBlend(to.weight));
  }

  return (
    <group ref={group}>
      <primitive object={scene} />
      {hold && <HeldProp rig={scene} {...hold} aimByBody={!!split} paused={paused} />}
      <LazyClips rig={gltf.scene} urls={moveUrls} pinTravel onLoad={onMoves} />
      {loops && <LazyClips rig={gltf.scene} urls={gun ? LOOP_URLS_GUN : LOOP_URLS} onLoad={onLoops} />}
    </group>
  );
}

/**
 * The verse8 base character (feet at the origin, facing +z); a capsule until it loads.
 * `hold` puts a weapon / tool in its hand (models/HeldProp); a gun switches idle / walk / run to
 * the rifle clips, a short gun idle / run to the pistol ones. Moves: set `anim.action`
 * (game/anim.ts) — every name but 'death' plays once and clears it, 'death' stays down until set
 * back to null. Every <Character> reads the one `anim` (it is the player's body); give NPCs moves
 * through <AnimatedModel source> instead.
 */
export function Character({ hold }: { hold?: Hold } = {}) {
  // the weapon's info file says whether it is a gun; until it arrives, its file name does
  const meta = useAssetMetaWhenRead(hold?.url);
  const gun = gunClips(hold, meta);
  return (
    <Suspense fallback={<Capsule />}>
      {/* other clips = a fresh mixer, so the playing-clip ref starts over. Only the clip set
          re-mounts: rifle, pistol or plain, split (gun + aim + right hand) or whole — an `aim`
          on a sword, or a left-hand gun's, changes nothing here */}
      <Model key={`${gun ?? 'plain'}|${splitsBody(gun !== null, hold) ? 'split' : 'whole'}`} hold={hold} meta={meta} />
    </Suspense>
  );
}

useGLTF.preload(MODEL);
