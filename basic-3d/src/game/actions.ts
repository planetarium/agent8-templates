// Shared by every R3F template — import it, don't rewrite it.
// One-shot moves (attack, hit, death …) played over a model's movement clips. The game sets
// `action` on the object it already drives the model with (`anim` for <Character>, `source` for
// <AnimatedModel>); this plays the clip once and clears it. Types and names: game/anim.ts.
import * as THREE from 'three';
import type { Acting, ActionName } from './anim';

/** Moves that stay on their last frame instead of handing back to the movement clip. */
const HOLDS: ReadonlySet<ActionName> = new Set(['death']);

/** Seconds (mixer time) a move may wait for its clip to load before the request is dropped. */
export const MOVE_WAIT = 1.5;

export type ActionState = {
  /** Clips by move name, filled when they have loaded (a move asked for before that waits up to MOVE_WAIT). */
  clips: Partial<Record<ActionName, THREE.AnimationClip>>;
  /** No more clips are coming (all loaded or failed): a move without a clip is dropped at once. */
  ready: boolean;
  name: ActionName | null;
  action: THREE.AnimationAction | null;
  /** Mixer time the current request started waiting for its clip, or null. */
  waitSince: number | null;
};

export const newActionState = (): ActionState => ({ clips: {}, ready: false, name: null, action: null, waitSince: null });

/**
 * Hands move clips to a state. Each name gets its own copy, so two names on one clip (a model whose
 * one 'Punch' clip serves punch and punch2) or a move on the clip a movement state loops never
 * share a mixer action — fading one out would stop the other.
 */
export function setMoveClips(s: ActionState, clips: Partial<Record<ActionName, THREE.AnimationClip>>, ready: boolean) {
  const out: ActionState['clips'] = {};
  for (const [n, c] of Object.entries(clips) as [ActionName, THREE.AnimationClip][]) {
    const copy = c.clone();
    copy.name = `move:${n}`;
    out[n] = copy;
  }
  s.clips = out;
  s.ready = ready;
}

/** Words that name a move in a model's own clip names ("Sword_Attack", "HitReact", "Death"). */
const MOVE_WORDS: Record<ActionName, readonly string[]> = {
  attack: ['attack', 'slash', 'swing'],
  punch: ['punch'],
  punch2: ['punch'],
  kick: ['kick'],
  kick2: ['kick'],
  kick3: ['kick'],
  cast: ['cast', 'spell'],
  hit: ['hit', 'damage', 'hurt'],
  dance: ['dance'],
  death: ['death', 'die', 'dead', 'dying'],
};
/** A clip with one of these words loops (it is a movement state, not a move). */
const LOOP_WORDS = new Set(['idle', 'walk', 'walking', 'run', 'running', 'pose', 'tpose']);

/** "Sword_AttackFast" → ['sword', 'attack', 'fast']: split on _ | - . space and camelCase. */
export const clipWords = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/**
 * The model's own clip for a move, by whole words of its name: no loop words (idle, walk, run,
 * pose), at least one of the move's words; a name that is only that word ("Death") wins over a
 * longer one ("Death_A_Pose"), else the first in file order. undefined: the model has none.
 */
export function pickMoveClip(names: readonly string[], move: ActionName): string | undefined {
  const want = MOVE_WORDS[move];
  const fits = names.filter((n) => {
    const w = clipWords(n);
    return !w.some((x) => LOOP_WORDS.has(x)) && w.some((x) => want.includes(x));
  });
  return fits.find((n) => clipWords(n).length === 1) ?? fits[0];
}

/**
 * - `none`: no move — play the movement clip as usual
 * - `start`: a move began this frame; the movement clip `base` was faded out, leave it out
 * - `playing`: a move is on — don't start movement clips
 * - `ended`: the move handed back this frame — fade the movement clip back in
 */
export type ActionStep = 'none' | 'start' | 'playing' | 'ended';

/**
 * One frame of a model's moves, before its movement clip is picked. `src.action` is what the game
 * asks for; it is set back to null when a move ends. A held move (death) stays until the game sets
 * null — other names are ignored meanwhile. A move whose clip is not there is dropped (set back to
 * the move still playing, or null) once no more clips are coming or after MOVE_WAIT. `src.playing`
 * is the move actually playing (the player stands still only then). `base` is the movement clip
 * playing now (faded out when a move starts), `root` the object the mixer animates.
 */
export function stepAction(
  s: ActionState,
  src: Acting,
  mixer: THREE.AnimationMixer,
  root: THREE.Object3D,
  base: THREE.AnimationAction | null,
  fade: number,
): ActionStep {
  const step = advance(s, src, mixer, root, base, fade);
  src.playing = s.name;
  return step;
}

function advance(s: ActionState, src: Acting, mixer: THREE.AnimationMixer, root: THREE.Object3D, base: THREE.AnimationAction | null, fade: number): ActionStep {
  let want = src.action ?? null;
  // death only lets go for null
  if (s.name && HOLDS.has(s.name) && want !== null && want !== s.name) want = src.action = s.name;
  if (want && want !== s.name && !s.clips[want]) {
    if (s.waitSince === null) s.waitSince = mixer.time;
    // the clip is not coming (or too late to matter): drop the request
    if (s.ready || mixer.time - s.waitSince >= MOVE_WAIT) {
      want = src.action = s.name;
      s.waitSince = null;
    }
  } else s.waitSince = null;

  if (want !== s.name && (want === null || s.clips[want])) {
    const prev = s.action;
    if (want) {
      const a = mixer.clipAction(s.clips[want]!, root);
      a.setLoop(THREE.LoopOnce, 1);
      a.clampWhenFinished = true;
      a.reset().fadeIn(fade).play();
      const out = prev ?? base;
      if (out && out !== a) out.fadeOut(fade);
      s.name = want;
      s.action = a;
      return 'start';
    }
    prev?.fadeOut(fade); // the game cleared it (e.g. stood up from death)
    s.name = null;
    s.action = null;
    return prev ? 'ended' : 'none';
  }

  // the move playing (a request still waiting for its clip leaves it running)
  const a = s.action;
  if (!a || !s.name) return 'none';
  if (HOLDS.has(s.name)) return 'playing';
  // hand back as the clip ends, cross-fading over its last `fade` seconds
  if (a.time < a.getClip().duration - fade) return 'playing';
  a.fadeOut(fade);
  if (src.action === s.name) src.action = null;
  s.name = null;
  s.action = null;
  return 'ended';
}
