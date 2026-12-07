// Shared by every R3F template — import it, don't rewrite it.
// One-shot moves (attack, hit, death …) played over a model's movement clips. The game sets
// `action` on the object it already drives the model with (`anim` for <Character>, `source` for
// <AnimatedModel>); this plays the clip once and clears it. Types and names: game/anim.ts.
import * as THREE from 'three';
import { ACTIONS, type Acting, type ActionName } from './anim';

/** Moves that stay on their last frame instead of handing back to the movement clip. */
export const HOLDS: ReadonlySet<ActionName> = new Set(['death']);

/** Seconds (mixer time) a move may wait for its clip to load before the request is dropped (death waits as long as it takes). */
export const MOVE_WAIT = 1.5;

export type ActionState = {
  /** Clips by move name, filled as they load. */
  clips: Partial<Record<ActionName, THREE.AnimationClip>>;
  /** The clip each of those was made from (setMoveClips keeps a name whose clip did not change). */
  from: Partial<Record<ActionName, THREE.AnimationClip>>;
  /** Moves whose clip is final: loaded, failed, or impossible (no URL, not a mixamorig rig). */
  settled: ReadonlySet<ActionName>;
  name: ActionName | null;
  action: THREE.AnimationAction | null;
  /** The request waiting for its clip and the mixer time it started waiting. */
  waitFor: ActionName | null;
  waitSince: number;
};

/** A fresh state; `settled`: moves already known to have no clip coming (no URL, can't borrow). */
export const newActionState = (settled: Iterable<ActionName> = []): ActionState => ({
  clips: {},
  from: {},
  settled: new Set(settled),
  name: null,
  action: null,
  waitFor: null,
  waitSince: 0,
});

/**
 * Hands move clips to a state. Each name gets its own clip object (sharing the tracks), so two names on one clip (a model whose
 * one 'Punch' clip serves punch and punch2) or a move on the clip a movement state loops never
 * share a mixer action — fading one out would stop the other. `settled`: the moves whose clip is
 * final (a request for one of them without a clip is dropped at once).
 */
export function setMoveClips(s: ActionState, clips: Partial<Record<ActionName, THREE.AnimationClip>>, settled: Iterable<ActionName>) {
  const out: ActionState['clips'] = {};
  const from: ActionState['from'] = {};
  for (const [n, c] of Object.entries(clips) as [ActionName, THREE.AnimationClip][]) {
    // a name already made from this clip keeps its copy; a new one shares the clip's tracks (a
    // separate clip object is all the mixer needs for its own action — no keyframe copies)
    out[n] = s.from[n] === c && s.clips[n] ? s.clips[n] : new THREE.AnimationClip(`move:${n}`, c.duration, c.tracks);
    from[n] = c;
  }
  s.clips = out;
  s.from = from;
  s.settled = new Set(settled);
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
/** punch2 / kick2 / kick3 take the 2nd / 2nd / 3rd clip that names a punch / kick. */
const NTH: Partial<Record<ActionName, number>> = { punch2: 1, kick2: 1, kick3: 2 };
/** A clip with one of these words loops (it is a movement state, not a move). */
const LOOP_WORDS = ['idle', 'walk', 'run', 'pose', 'tpose'];
const ENDINGS = ['', 's', 'es', 'ed', 'd', 'ing'];
/** "attacking" / "attacks" / "attacked" count as "attack", and "hitting" / "running" (last letter doubled) as "hit" / "run". */
function sameWord(word: string, stem: string) {
  if (!word.startsWith(stem)) return false;
  const rest = word.slice(stem.length);
  return ENDINGS.includes(rest) || (rest[0] === stem[stem.length - 1] && (rest.slice(1) === 'ing' || rest.slice(1) === 'ed'));
}

/** "Sword_AttackFast" → ['sword', 'attack', 'fast'], "Death01" → ['death', '01']: split on _ | - . space, camelCase and letter / digit. */
export const clipWords = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([a-zA-Z])([0-9])|([0-9])([a-zA-Z])/g, (_, a, b, c, d) => (a ? `${a} ${b}` : `${c} ${d}`))
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/**
 * The model's own clip for a move, by whole words of its name (a word or its -s / -ed / -ing
 * form): no loop words (idle, walk, run, pose), at least one of the move's words. Names that are
 * only that word (numbers aside: "Death", "Attack1") come first, then the rest in file order;
 * punch2 / kick2 / kick3 take the 2nd / 2nd / 3rd. undefined: the model has none.
 */
export function pickMoveClip(names: readonly string[], move: ActionName): string | undefined {
  const want = MOVE_WORDS[move];
  const fits = names.filter((n) => {
    const w = clipWords(n);
    return !w.some((x) => LOOP_WORDS.some((l) => sameWord(x, l))) && w.some((x) => want.some((k) => sameWord(x, k)));
  });
  const bare = (n: string) => clipWords(n).filter((x) => !/^\d+$/.test(x)).length === 1;
  const ordered = [...fits.filter(bare), ...fits.filter((n) => !bare(n))];
  return ordered[NTH[move] ?? 0];
}

/**
 * Where each move's clip comes from for a model: `own` — its own clip, by name (pickMoveClip);
 * `borrow` — the template's clip URL (`urls`, src/assets.json `anims/<move>`), only on a mixamorig
 * rig and only for moves without an own clip; `fixed` — moves whose clip is final from the start
 * (own ones, and those with nothing to borrow: a request for them without a clip is dropped at once).
 */
export function moveSources(clipNames: readonly string[], mixamoRig: boolean, urls: Partial<Record<ActionName, string>>) {
  const own: Partial<Record<ActionName, string>> = {};
  const borrow: Partial<Record<ActionName, string>> = {};
  const fixed: ActionName[] = [];
  for (const n of ACTIONS) {
    const pick = pickMoveClip(clipNames, n);
    if (pick) own[n] = pick;
    else if (mixamoRig && urls[n]) borrow[n] = urls[n];
    if (!borrow[n]) fixed.push(n);
  }
  return { own, borrow, fixed };
}

/**
 * The clip a loaded move file gives (LazyClips): null when the file has no animation or its
 * retargeted clip has no tracks left (another bone naming) — better no move than a frozen pose.
 */
export const usableClip = (clip: THREE.AnimationClip | null | undefined): THREE.AnimationClip | null => (clip && clip.tracks.length > 0 ? clip : null);

/**
 * Folds one finished clip load into what a model has so far: a clip joins `clips`; either way the
 * name is final (`settled`), so a request for a move whose load failed (null) is dropped at once.
 */
export function foldClip(got: { clips: Record<string, THREE.AnimationClip>; settled: Set<string> }, name: string, clip: THREE.AnimationClip | null) {
  if (clip) got.clips = { ...got.clips, [name]: clip };
  got.settled.add(name);
  return got;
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
 * null — other names are ignored meanwhile, also while it waits for its clip. A move whose clip is not there is dropped (set back to
 * the move still playing, or null) once its clip is final, or after MOVE_WAIT of waiting — death
 * only for a final missing clip. `src.playing` is the move on screen; `src.resume` its name and
 * time, so a model mounted again mid-move (other clips) carries on from there (death: down at
 * once). `base` is the movement clip playing now (faded out when a move starts), `root` the object
 * the mixer animates.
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
  // write the game's object only when a value changes: with no move it is never written (a frozen
  // object — immer / Redux state — keeps working), and a lying body does not write every frame
  if ((src.playing ?? null) !== s.name) src.playing = s.name;
  if (s.name && s.action) {
    const time = s.action.time;
    if (!src.resume) src.resume = { name: s.name, time };
    else if (src.resume.name !== s.name || src.resume.time !== time) {
      src.resume.name = s.name;
      src.resume.time = time;
    }
  }
  // nothing on screen: keep the carry-over only while that move is still asked for (a re-mounted
  // model waiting for its clips)
  else if (src.resume && src.action !== src.resume.name) src.resume = null;
  return step;
}

function advance(s: ActionState, src: Acting, mixer: THREE.AnimationMixer, root: THREE.Object3D, base: THREE.AnimationAction | null, fade: number): ActionStep {
  let want = src.action ?? null;
  // death only lets go for null — on screen, or still waiting for its clip
  // (the carry-over on the game's object counts too: a model mounted again mid-death — other gun
  // clips — has a fresh state, and a hit before its first frame must not stand the body up)
  const carried = src.resume && HOLDS.has(src.resume.name) ? src.resume.name : null;
  const held = s.name && HOLDS.has(s.name) ? s.name : s.waitFor && HOLDS.has(s.waitFor) ? s.waitFor : carried;
  if (held && want !== null && want !== held) want = src.action = held;
  if (want && want !== s.name && !s.clips[want]) {
    if (s.waitFor !== want) {
      s.waitFor = want;
      s.waitSince = mixer.time;
    }
    // the clip is not coming (or too late to matter): drop the request — a death waits for its clip
    if (s.settled.has(want) || (!HOLDS.has(want) && mixer.time - s.waitSince >= MOVE_WAIT)) {
      want = src.action = s.name;
      s.waitFor = null;
    }
  } else s.waitFor = null;

  if (want !== s.name && (want === null || s.clips[want])) {
    const prev = s.action;
    if (want) {
      const a = mixer.clipAction(s.clips[want]!, root);
      a.setLoop(THREE.LoopOnce, 1);
      a.clampWhenFinished = true;
      a.reset().fadeIn(fade).play();
      // the same move carried over from a model mounted before (other clips): go on from there
      const r = src.resume;
      if (r && r.name === want && Number.isFinite(r.time)) {
        const d = a.getClip().duration;
        a.time = HOLDS.has(want) ? d : Math.min(Math.max(0, r.time), d);
        a.fadeIn(0);
      }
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
  // hand back as the clip ends, cross-fading over its last `fade` seconds (half of a shorter clip)
  const d = a.getClip().duration;
  const f = Math.min(fade, d / 2);
  if (a.time < d - f) return 'playing';
  a.fadeOut(f);
  if (src.action === s.name) src.action = null;
  s.name = null;
  s.action = null;
  return 'ended';
}
