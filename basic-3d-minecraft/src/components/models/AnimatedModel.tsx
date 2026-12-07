// Shared by every R3F template — import it, don't rewrite it.
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useFrame } from '@react-three/fiber';
import { useAnimations, useGLTF } from '@react-three/drei';
import * as THREE from 'three';
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import assets from '../../assets.json';
import { newActionState, pickMoveClip, setMoveClips, stepAction, type ActionState } from '../../game/actions';
import { ACTIONS, retarget, type Acting, type ActionName, type AnimState } from '../../game/anim';
import { fitModel } from '../../game/fitModel';
import { clipGroundOffsets } from '../../game/groundClips';
import type { AssetMeta } from '../../game/assetMeta';
import { ACTION_URLS, EARLY_MOVES, LazyClips, type ClipMap } from './LazyClips';
import { HeldProp, gunClips, useAssetMetaWhenRead, useBodyFollowsAim, type Hold } from './HeldProp';

// The template's shared mixamo clips (src/assets.json `animations`): any model on the
// mixamorig skeleton that ships without clips of its own can borrow them — the rifle set while
// it holds a gun, the pistol set while it holds a short one.
const SHARED = ['idle', 'walk', 'run'] as const;
const SHARED_URLS = SHARED.map((n) => assets.animations[`anims/${n}`].url);
const GUN_URLS = {
  rifle: SHARED.map((n) => assets.animations[`anims/rifle-${n}`].url),
  // no pistol walk in the library: the rifle walk keeps both hands on the gun
  pistol: [assets.animations['anims/pistol-idle'].url, assets.animations['anims/rifle-walk'].url, assets.animations['anims/pistol-run'].url],
};
const FADE = 0.15;
const STATES: AnimState[] = ['idle', 'walk', 'run', 'sprint', 'jump', 'fall', 'swim'];
/** Ground offsets per model URL (model units, so every copy of a model shares them): sampled once. */
const GROUND = new Map<string, Record<string, number>>();

/**
 * The clip a state plays: the one whose name contains the state ("Walk", "walking",
 * "Armature|walk"); sprint falls back to run, run to walk, anything else to idle, a
 * single-clip model just loops its clip.
 */
function pickClip(names: string[], want: AnimState) {
  const find = (k: string) => names.find((n) => n.toLowerCase().includes(k));
  const faster = want === 'sprint' ? (find('run') ?? find('walk')) : want === 'run' ? find('walk') : undefined;
  return find(want) ?? faster ?? find('idle') ?? names[0];
}

type Source = { state: AnimState } & Acting;

function Model({ url, height, source, hold, meta }: { url: string; height: number; source?: Source; hold?: Hold; meta: AssetMeta | null }) {
  const gltf = useGLTF(url);
  const gun = gunClips(hold, meta);
  const shared = useGLTF(gun ? GUN_URLS[gun] : SHARED_URLS);
  const { scene, clips, unit, lift, ground, ownMoves, borrow } = useMemo(() => {
    const scene = clone(gltf.scene); // skinned models need a real skeleton clone per instance
    scene.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) o.castShadow = true;
    });
    // Own clips win when they are named (idle / walk / run …). A mixamorig rig with no clips —
    // or only anonymous ones ("Armature|mixamo.com|Layer0") — borrows the template's idle / walk / run.
    let clips = gltf.animations;
    const named = clips.some((c) => /idle|walk|run/i.test(c.name));
    if (!named && scene.getObjectByName('mixamorigHips')) {
      clips = SHARED.map((name, i) => {
        const c = retarget(shared[i].animations[0], scene, shared[i].scene);
        c.name = name;
        return c;
      });
    }
    // Moves (source.action): the model's own clip named for it, else — on a mixamorig rig — the
    // template's clip (src/assets.json `anims/<move>`): attack / hit / death load after the model
    // shows, the rest the first time they are asked for (a request is dropped if its clip takes
    // longer than MOVE_WAIT). A model with neither gets no such move: asking for it is dropped at once.
    const ownMoves: ClipMap = {};
    const own = gltf.animations.map((a) => a.name);
    for (const n of ACTIONS) {
      const pick = pickMoveClip(own, n);
      if (pick) ownMoves[n] = gltf.animations[own.indexOf(pick)];
    }
    const borrow: Record<string, string> = {};
    if (scene.getObjectByName('mixamorigHips')) for (const n of ACTIONS) if (!ownMoves[n] && ACTION_URLS[n]) borrow[n] = ACTION_URLS[n];
    // fitModel sizes the model (unit) and stands its bind pose on y = 0 (lift). A clip can sit
    // lower or higher than the bind pose (a borrowed clip straightens bent legs), so each clip
    // this model can play is posed off screen once (per URL) and gets its own ground offset.
    const fit = fitModel(scene, { height });
    const key = gun ? `${url}|${gun}` : url;
    let ground = GROUND.get(key);
    if (!ground) {
      const names = clips.map((c) => c.name);
      const playable = new Set(STATES.map((s) => pickClip(names, s)));
      ground = clipGroundOffsets(
        scene,
        clips.filter((c) => playable.has(c.name)),
      );
      GROUND.set(key, ground);
    }
    return { scene, clips, ...fit, ground, ownMoves, borrow };
  }, [url, gltf, shared, height, gun]);

  const group = useRef<THREE.Group>(null);
  const acting = useRef(false);
  const paused = useCallback(() => acting.current, []);
  useBodyFollowsAim(group, hold, meta, paused); // aiming a gun: the drawn body turns to the aim (not during a move)
  const { actions, names, mixer } = useAnimations(clips, group);
  const moves = useRef<ActionState | null>(null);
  // borrowed moves: attack / hit / death load once the model shows, any other when first asked for
  const [wanted, setWanted] = useState<ReadonlySet<string>>(() => new Set(EARLY_MOVES));
  const borrowUrls = useMemo(() => Object.fromEntries(Object.entries(borrow).filter(([n]) => wanted.has(n))), [borrow, wanted]);
  /** Moves whose clip is final from the start: the model's own, and those it cannot borrow. */
  const fixed = useMemo(() => ACTIONS.filter((n) => !borrow[n]), [borrow]);
  const onMoves = useCallback(
    (loaded: ClipMap, settled: ReadonlySet<string>) => {
      const s = (moves.current ??= newActionState());
      setMoveClips(s, { ...loaded, ...ownMoves }, [...fixed, ...settled] as ActionName[]);
      // each move stands on its own lowest point too, measured on an unplayed copy of the model
      const add = Object.values(s.clips).filter((c) => ground[c.name] === undefined);
      if (add.length) Object.assign(ground, clipGroundOffsets(clone(gltf.scene), add));
    },
    [ground, gltf, ownMoves, fixed],
  );
  // own clips from the start (here, not in an effect: cached borrowed clips report first)
  if (!moves.current) onMoves({}, new Set());
  // gone mid-move: nothing is playing any more (a re-mount carries on from `source.resume`)
  useEffect(
    () => () => {
      if (source) source.playing = null;
    },
    [source],
  );
  const current = useRef('');
  // lift eases from the old clip's ground offset to the new one's over the cross-fade
  const ease = useRef({ from: lift, to: lift, t: FADE });
  const offset = (clip: string) => (ground[clip] !== undefined ? ground[clip] * unit : lift);
  useFrame((_, delta) => {
    const g = group.current;
    if (!g) return;
    // a move (source.action) over everything else; otherwise the clip for source.state
    const ask = source?.action;
    if (ask && borrow[ask] && !wanted.has(ask)) setWanted(new Set([...wanted, ask])); // first time: load it
    const step = source ? stepAction(moves.current!, source, mixer, g, actions[current.current] ?? null, FADE) : 'none';
    acting.current = step === 'start' || step === 'playing';
    const playing = acting.current;
    if (step === 'start') ease.current = { from: g.position.y, to: offset(moves.current!.action!.getClip().name), t: 0 };
    if (playing || step === 'ended') current.current = ''; // fade the movement clip back in after
    const pick = playing ? null : pickClip(names, source?.state ?? 'idle');
    if (pick && pick !== current.current) {
      actions[pick]?.reset().fadeIn(FADE).play();
      actions[current.current]?.fadeOut(FADE);
      const to = offset(pick);
      ease.current = current.current || step === 'ended' ? { from: g.position.y, to, t: 0 } : { from: to, to, t: FADE };
      current.current = pick;
    }
    const e = ease.current;
    e.t = Math.min(FADE, e.t + delta);
    const k = e.t / FADE;
    g.position.y = e.from + (e.to - e.from) * k * k * (3 - 2 * k);
  });

  return (
    <group ref={group} scale={unit} position-y={lift}>
      <primitive object={scene} />
      {hold && <HeldProp rig={scene} {...hold} paused={paused} />}
      {/* no source, no moves can be asked for: load nothing */}
      {source && <LazyClips rig={gltf.scene} urls={borrowUrls} pinTravel onLoad={onMoves} />}
    </group>
  );
}

/**
 * An animated character / creature model for enemies and NPCs (URL from src/assets.json):
 * feet at the origin, `height` m tall, facing its own +z. Plays the clip matching
 * `source.state` (idle / walk / run — e.g. a navigator mover's `anim`). Moves: set
 * `source.action` on that same object (game/anim.ts `Acting`) — every name but 'death' plays once
 * and clears it, 'death' stays down until set back to null.
 */
export function AnimatedModel({
  url,
  height,
  source,
  hold,
  fallback = null,
}: {
  url: string;
  height: number;
  /**
   * Keep one object per model (useRef / useMemo) and mutate it. A new object each render brings a
   * finished move back (the model cleared the old object) or loses one just set.
   */
  source?: Source;
  /** A weapon / tool in its hand (models/HeldProp); a gun switches borrowed clips to the rifle set, a short gun to the pistol set. */
  hold?: Hold;
  fallback?: ReactNode;
}) {
  // the weapon's info file says whether it is a gun; until it arrives, its file name does
  const meta = useAssetMetaWhenRead(hold?.url);
  return (
    <Suspense fallback={fallback}>
      {/* A new url, height or clip set means new clips: remount so the playing-clip ref and the lift ease start fresh. */}
      <Model key={`${url}|${height}|${gunClips(hold, meta)}`} url={url} height={height} source={source} hold={hold} meta={meta} />
    </Suspense>
  );
}
