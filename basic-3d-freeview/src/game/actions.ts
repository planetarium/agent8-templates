// Shared by every R3F template — import it, don't rewrite it.
// One-shot moves (attack, hit, death …) played over a model's movement clips. The game sets
// `action` on the object it already drives the model with (`anim` for <Character>, `source` for
// <AnimatedModel>); this plays the clip once and clears it. Types and names: game/anim.ts.
import * as THREE from 'three';
import type { Acting, ActionName } from './anim';

/** Moves that stay on their last frame instead of handing back to the movement clip. */
const HOLDS: ReadonlySet<ActionName> = new Set(['death']);

export type ActionState = {
  /** Clips by move name, filled when they have loaded (a move asked for before that waits). */
  clips: Partial<Record<ActionName, THREE.AnimationClip>>;
  name: ActionName | null;
  action: THREE.AnimationAction | null;
};

export const newActionState = (): ActionState => ({ clips: {}, name: null, action: null });

/**
 * - `none`: no move — play the movement clip as usual
 * - `start`: a move began this frame; the movement clip `base` was faded out, leave it out
 * - `playing`: a move is on — don't start movement clips
 * - `ended`: the move handed back this frame — fade the movement clip back in
 */
export type ActionStep = 'none' | 'start' | 'playing' | 'ended';

/**
 * One frame of a model's moves, before its movement clip is picked. `src.action` is what the game
 * asks for; it is set back to null when a move ends (a held move — death — stays until the game
 * clears it). `base` is the movement clip playing now (faded out when a move starts), `root` the
 * object the mixer animates.
 */
export function stepAction(
  s: ActionState,
  src: Acting,
  mixer: THREE.AnimationMixer,
  root: THREE.Object3D,
  base: THREE.AnimationAction | null,
  fade: number,
): ActionStep {
  const want = src.action ?? null;
  if (want !== s.name) {
    const clip = want ? s.clips[want] : undefined;
    if (want && !clip) return s.action ? 'playing' : 'none'; // not loaded yet: ask again next frame
    const prev = s.action;
    if (clip && want) {
      const a = mixer.clipAction(clip, root);
      a.setLoop(THREE.LoopOnce, 1);
      a.clampWhenFinished = true;
      a.reset().fadeIn(fade).play();
      (prev ?? base)?.fadeOut(fade);
      s.name = want;
      s.action = a;
      return 'start';
    }
    prev?.fadeOut(fade); // the game cleared it (e.g. stood up from death)
    s.name = null;
    s.action = null;
    return prev ? 'ended' : 'none';
  }
  const a = s.action;
  if (!a || !s.name) return 'none';
  if (HOLDS.has(s.name)) return 'playing';
  // hand back as the clip ends, cross-fading over its last `fade` seconds
  if (a.time < a.getClip().duration - fade) return 'playing';
  a.fadeOut(fade);
  src.action = null;
  s.name = null;
  s.action = null;
  return 'ended';
}
