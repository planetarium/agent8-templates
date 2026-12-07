// stepAction(): a move asked for on `action` plays once over the movement clip and hands back
// (clearing `action`), death stays down (and ignores other moves), a move whose clip never comes is
// dropped instead of freezing the player. pickMoveClip(): a model's own clips by name. Every move
// the code knows has its clip in this template's src/assets.json.
import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import assets from '../assets.json';
import { MOVE_WAIT, clipWords, newActionState, pickMoveClip, setMoveClips, stepAction, type ActionState } from './actions';
import { ACTIONS, pinHipsTravel, type Acting } from './anim';

const FADE = 0.15;
const DT = 1 / 60;

function rig() {
  const root = new THREE.Group();
  const bone = new THREE.Object3D();
  bone.name = 'b';
  root.add(bone);
  const mixer = new THREE.AnimationMixer(root);
  const clip = (name: string, duration = 1) => new THREE.AnimationClip(name, duration, [new THREE.QuaternionKeyframeTrack('b.quaternion', [0, duration], [0, 0, 0, 1, 0, 0, 0, 1])]);
  const idleClip = clip('idle');
  const idle = mixer.clipAction(idleClip, root);
  idle.play();
  return { root, mixer, clip, idle, idleClip };
}

/** A state whose clips are loaded (no more coming). */
function loaded(clips: ActionState['clips']) {
  const s = newActionState();
  setMoveClips(s, clips, ACTIONS);
  return s;
}

/** Steps the mixer frame by frame for `seconds`, calling `f` after each update. */
function run(mixer: THREE.AnimationMixer, seconds: number, f: () => void = () => {}) {
  for (let t = 0; t < seconds - 1e-9; t += DT) {
    mixer.update(DT);
    f();
  }
}

describe('stepAction', () => {
  test('an attack plays once, hands back at duration − fade, fades idle out and back in, and plays again when asked again', () => {
    const { root, mixer, clip, idle } = rig();
    const s = loaded({ attack: clip('attack', 1) });
    const src: Acting = { action: 'attack' };
    expect(stepAction(s, src, mixer, root, idle, FADE)).toBe('start');
    expect(src.playing).toBe('attack');
    const move = s.action!;
    run(mixer, FADE + DT);
    expect(idle.getEffectiveWeight()).toBeCloseTo(0, 5); // the movement clip faded out
    let endedAt = -1;
    run(mixer, 1.2, () => {
      if (stepAction(s, src, mixer, root, null, FADE) === 'ended' && endedAt < 0) endedAt = move.time;
    });
    expect(Math.abs(endedAt - (1 - FADE))).toBeLessThanOrEqual(DT + 1e-6);
    expect(src.action).toBeNull();
    expect(src.playing).toBeNull();
    expect(move.getEffectiveWeight()).toBeCloseTo(0, 5); // the move faded out after handing back

    // the most common pattern: attack again once the first one ended
    src.action = 'attack';
    expect(stepAction(s, src, mixer, root, null, FADE)).toBe('start');
    expect(s.action).toBe(move); // the same cached mixer action, restarted
    expect(s.action!.time).toBe(0);
    const seen: string[] = [];
    run(mixer, 1.2, () => seen.push(stepAction(s, src, mixer, root, null, FADE)));
    expect(seen).toContain('playing');
    expect(seen.filter((x) => x === 'ended')).toHaveLength(1);
    expect(src.action).toBeNull();
  });

  test('death stays on its last frame at full weight until the game clears it', () => {
    const { root, mixer, clip, idle } = rig();
    const s = loaded({ death: clip('death', 1) });
    const src: Acting = { action: 'death' };
    stepAction(s, src, mixer, root, idle, FADE);
    run(mixer, 3, () => expect(stepAction(s, src, mixer, root, null, FADE)).toBe('playing'));
    const a = s.action!;
    expect(a.time).toBeCloseTo(1, 5); // LoopOnce: it did not loop back
    expect(a.enabled).toBe(true); // clampWhenFinished: still posing, not dropped to the bind pose
    expect(a.getEffectiveWeight()).toBeCloseTo(1, 5);
    expect(src.action).toBe('death');
    src.action = null;
    expect(stepAction(s, src, mixer, root, null, FADE)).toBe('ended');
    expect(stepAction(s, src, mixer, root, null, FADE)).toBe('none');
  });

  test('death ignores other moves (a hit on the dead stays dead)', () => {
    const { root, mixer, clip, idle } = rig();
    const s = loaded({ death: clip('death'), hit: clip('hit') });
    const src: Acting = { action: 'death' };
    stepAction(s, src, mixer, root, idle, FADE);
    run(mixer, 0.5);
    src.action = 'hit';
    expect(stepAction(s, src, mixer, root, null, FADE)).toBe('playing');
    expect(src.action as string | null | undefined).toBe('death');
    expect(s.action!.getClip().name).toBe('move:death');
  });

  test('a move whose clip is still loading waits, then starts', () => {
    const { root, mixer, clip, idle } = rig();
    const s = newActionState(); // clips not in yet
    const src: Acting = { action: 'hit' };
    expect(stepAction(s, src, mixer, root, idle, FADE)).toBe('none');
    expect(src.action).toBe('hit');
    expect(src.playing).toBeNull(); // nothing on screen: the player is not held still
    run(mixer, 0.3, () => stepAction(s, src, mixer, root, idle, FADE));
    setMoveClips(s, { hit: clip('hit') }, ['hit']);
    expect(stepAction(s, src, mixer, root, idle, FADE)).toBe('start');
  });

  test('a move whose clip never comes is dropped: at once when loading is over, after MOVE_WAIT while it is not', () => {
    const { root, mixer, idle } = rig();
    const done = loaded({});
    const src: Acting = { action: 'kick' };
    expect(stepAction(done, src, mixer, root, idle, FADE)).toBe('none');
    expect(src.action).toBeNull();

    const pending = newActionState(); // loading that never finishes (a stuck request)
    const src2: Acting = { action: 'kick' };
    let droppedAt = -1;
    stepAction(pending, src2, mixer, root, idle, FADE);
    const t0 = mixer.time;
    run(mixer, MOVE_WAIT + 0.5, () => {
      stepAction(pending, src2, mixer, root, idle, FADE);
      if (droppedAt < 0 && src2.action === null) droppedAt = mixer.time - t0;
    });
    expect(Math.abs(droppedAt - MOVE_WAIT)).toBeLessThanOrEqual(DT + 1e-6);
  });

  test('a different move cuts over and fades the first out; the same one again does not restart', () => {
    const { root, mixer, clip, idle } = rig();
    const s = loaded({ punch: clip('punch'), hit: clip('hit') });
    const src: Acting = { action: 'punch' };
    stepAction(s, src, mixer, root, idle, FADE);
    run(mixer, 0.3);
    const punch = s.action!;
    const t = punch.time;
    src.action = 'punch'; // asked again while it plays
    expect(stepAction(s, src, mixer, root, null, FADE)).toBe('playing');
    expect(punch.time).toBe(t);
    src.action = 'hit';
    expect(stepAction(s, src, mixer, root, null, FADE)).toBe('start');
    expect(s.action!.getClip().name).toBe('move:hit');
    run(mixer, FADE + DT);
    expect(punch.getEffectiveWeight()).toBeCloseTo(0, 5);
  });

  test('a different move without a clip while one plays: the playing one goes on and ends normally', () => {
    const { root, mixer, clip, idle } = rig();
    const s = newActionState();
    setMoveClips(s, { punch: clip('punch') }, ['punch']); // cast still loading
    const src: Acting = { action: 'punch' };
    stepAction(s, src, mixer, root, idle, FADE);
    run(mixer, 0.2);
    src.action = 'cast'; // not loaded
    expect(stepAction(s, src, mixer, root, null, FADE)).toBe('playing');
    const seen: string[] = [];
    run(mixer, MOVE_WAIT + 0.1, () => seen.push(stepAction(s, src, mixer, root, null, FADE)));
    expect(seen).toContain('ended'); // the punch still handed back
    expect(src.action).toBeNull(); // and the cast that never loaded was dropped after MOVE_WAIT
  });

  test('two names on one clip (punch → punch2) and a move on the looping clip play at full weight', () => {
    const { root, mixer, clip, idle, idleClip } = rig();
    const one = clip('Punch');
    const s = loaded({ punch: one, punch2: one, dance: idleClip });
    const src: Acting = { action: 'punch' };
    stepAction(s, src, mixer, root, idle, FADE);
    run(mixer, 0.3);
    src.action = 'punch2';
    expect(stepAction(s, src, mixer, root, null, FADE)).toBe('start');
    run(mixer, FADE + DT, () => stepAction(s, src, mixer, root, null, FADE));
    expect(s.action!.enabled).toBe(true);
    expect(s.action!.getEffectiveWeight()).toBeCloseTo(1, 5);
    run(mixer, 1, () => stepAction(s, src, mixer, root, null, FADE));
    expect(src.action).toBeNull(); // and it ended

    // the move's clip is the one the movement state loops: the loop keeps looping afterwards
    idle.reset().play();
    src.action = 'dance';
    expect(stepAction(s, src, mixer, root, idle, FADE)).toBe('start');
    expect(s.action).not.toBe(idle);
    run(mixer, FADE + DT);
    expect(s.action!.getEffectiveWeight()).toBeCloseTo(1, 5);
    expect(idle.loop).toBe(THREE.LoopRepeat);
  });
});

describe('stepAction: slow loading, re-mounts, short clips', () => {
  test('a death whose clip arrives after MOVE_WAIT still plays (only a final missing clip drops it)', () => {
    const { root, mixer, clip, idle } = rig();
    const s = newActionState(); // loading, slowly
    const src: Acting = { action: 'death' };
    run(mixer, MOVE_WAIT * 2, () => stepAction(s, src, mixer, root, idle, FADE));
    expect(src.action).toBe('death');
    setMoveClips(s, { death: clip('death') }, ['death']);
    expect(stepAction(s, src, mixer, root, idle, FADE)).toBe('start');

    const gone = newActionState();
    setMoveClips(gone, {}, ['death']); // failed for good
    const src2: Acting = { action: 'death' };
    stepAction(gone, src2, mixer, root, idle, FADE);
    expect(src2.action).toBeNull();
  });

  test('a model mounted again mid-move carries on: an attack from where it was, a death already down', () => {
    const { root, mixer, clip, idle } = rig();
    const src: Acting = { action: 'attack' };
    const first = loaded({ attack: clip('attack', 1), death: clip('death', 2) });
    stepAction(first, src, mixer, root, idle, FADE);
    run(mixer, 0.4, () => stepAction(first, src, mixer, root, null, FADE));
    expect(src.resume?.name).toBe('attack');

    // the re-mounted model (other clips: a new mixer) waits a few frames for its clips
    const m2 = new THREE.AnimationMixer(root);
    const second = newActionState();
    for (let i = 0; i < 5; i++) stepAction(second, src, m2, root, null, FADE);
    expect(src.resume?.name).toBe('attack'); // kept while it is still asked for
    setMoveClips(second, { attack: clip('attack', 1) }, ACTIONS);
    expect(stepAction(second, src, m2, root, null, FADE)).toBe('start');
    expect(second.action!.time).toBeCloseTo(0.4, 1);

    src.action = 'death';
    const m3 = new THREE.AnimationMixer(root);
    const third = loaded({ death: clip('death', 2) });
    src.resume = { name: 'death', time: 0.1 };
    stepAction(third, src, m3, root, null, FADE);
    expect(third.action!.time).toBe(2); // on the ground at once, no second fall
  });

  test('the wait for a clip starts over when the request changes', () => {
    const { root, mixer, idle } = rig();
    const s = newActionState();
    const src: Acting = { action: 'kick' };
    run(mixer, MOVE_WAIT - 0.2, () => stepAction(s, src, mixer, root, idle, FADE));
    src.action = 'cast'; // a new request gets its own MOVE_WAIT
    run(mixer, 0.5, () => stepAction(s, src, mixer, root, idle, FADE));
    expect(src.action).toBe('cast');
  });

  test('a clip shorter than two fades hands back over half its length', () => {
    const { root, mixer, clip, idle } = rig();
    const s = loaded({ hit: clip('hit', 0.2) });
    const src: Acting = { action: 'hit' };
    stepAction(s, src, mixer, root, idle, FADE);
    const move = s.action!;
    let endedAt = -1;
    run(mixer, 0.4, () => {
      if (stepAction(s, src, mixer, root, null, FADE) === 'ended' && endedAt < 0) endedAt = move.time;
    });
    expect(endedAt).toBeGreaterThan(0.1 - DT - 1e-6); // not on the first frame
    expect(endedAt).toBeLessThan(0.1 + DT + 1e-6);
  });
});

describe('pinHipsTravel', () => {
  /** A rig like the library's: Armature turned +90° about x at 1/100 scale, hips 0.84 m up (local −z). */
  function libraryRig() {
    const root = new THREE.Group();
    const arm = new THREE.Object3D();
    arm.quaternion.set(Math.SQRT1_2, 0, 0, Math.SQRT1_2);
    arm.scale.setScalar(0.01);
    const hips = new THREE.Object3D();
    hips.name = 'mixamorigHips';
    hips.position.set(0, 0, -84);
    root.add(arm);
    arm.add(hips);
    return { root, hips };
  }
  const hipsClip = (keys: number[][]) => new THREE.AnimationClip('m', 1, [new THREE.VectorKeyframeTrack('mixamorigHips.position', keys.map((_, i) => i / (keys.length - 1)), keys.flat())]);
  const world = (root: THREE.Object3D, hips: THREE.Object3D, v: number[]) => {
    hips.position.fromArray(v);
    root.updateMatrixWorld(true);
    return hips.getWorldPosition(new THREE.Vector3());
  };

  test('a clip that walks the body away keeps the hips over their spot and the fall intact', () => {
    const { root, hips } = libraryRig();
    // a death: 0.62 m back (local y here is world z) and 0.7 m down (local +z is world down)
    const clip = hipsClip([
      [0, 0, -84],
      [0, 31, -49],
      [0, 62, -14],
    ]);
    expect(pinHipsTravel(clip, root)).toBe(true);
    const v = clip.tracks[0].values;
    const start = world(root, hips, [v[0], v[1], v[2]]);
    const end = world(root, hips, [v[6], v[7], v[8]]);
    expect(Math.hypot(end.x - start.x, end.z - start.z)).toBeLessThan(1e-6); // no horizontal travel
    expect(start.y - end.y).toBeCloseTo(0.7, 5); // still falls 0.7 m
  });

  test('swaying in place is left alone', () => {
    const { root } = libraryRig();
    const clip = hipsClip([
      [0, 0, -84],
      [10, 20, -80],
      [0, 0.5, -84],
    ]);
    const before = [...clip.tracks[0].values];
    expect(pinHipsTravel(clip, root)).toBe(false);
    expect([...clip.tracks[0].values]).toEqual(before);
  });
});

describe('pickMoveClip', () => {
  test('matches whole words, skips loop clips, prefers an exact name', () => {
    expect(clipWords('Sword_AttackFast')).toEqual(['sword', 'attack', 'fast']);
    expect(pickMoveClip(['Soldier_Idle', 'Run'], 'death')).toBeUndefined(); // 'idle' is not 'die'
    expect(pickMoveClip(['Forecast'], 'cast')).toBeUndefined();
    expect(pickMoveClip(['Idle_Attacking', 'Attack'], 'attack')).toBe('Attack');
    expect(pickMoveClip(['Death_A_Pose', 'Death_B', 'Death'], 'death')).toBe('Death');
    expect(pickMoveClip(['HitReact', 'Punch_Left'], 'hit')).toBe('HitReact');
    expect(pickMoveClip(['Punch_Left', 'Death'], 'attack')).toBeUndefined();
    expect(pickMoveClip(['Punch_Left', 'Death'], 'punch2')).toBeUndefined(); // one punch only: punch2 borrows

    // punch2 / kick2 / kick3: the 2nd / 2nd / 3rd clip naming a punch / kick
    expect(pickMoveClip(['Punch_Left', 'Punch_Right'], 'punch')).toBe('Punch_Left');
    expect(pickMoveClip(['Punch_Left', 'Punch_Right'], 'punch2')).toBe('Punch_Right');
    expect(pickMoveClip(['Kick1', 'Kick2', 'Kick3'], 'kick3')).toBe('Kick3');
    expect(pickMoveClip(['Kick1', 'Kick2'], 'kick3')).toBeUndefined();

    // numbers and -ing / -ed / -s forms
    expect(clipWords('Death01')).toEqual(['death', '01']);
    expect(pickMoveClip(['Attack1'], 'attack')).toBe('Attack1');
    expect(pickMoveClip(['Death01'], 'death')).toBe('Death01');
    expect(pickMoveClip(['Attacking'], 'attack')).toBe('Attacking');
    expect(pickMoveClip(['Walking_Attack'], 'attack')).toBeUndefined(); // a walking clip is a loop
    expect(pickMoveClip(['Attacker_Idle', 'Hitch'], 'hit')).toBeUndefined(); // 'hitch' is not 'hit'
  });
});

describe('assets.json', () => {
  test('every move and the gun / sprint / swim clips the code reads have an anims/ entry with a URL', () => {
    const anims = assets.animations as Record<string, { url?: string } | undefined>;
    for (const n of [...ACTIONS, 'idle', 'walk', 'run', 'sprint', 'jump', 'swim', 'rifle-idle', 'rifle-walk', 'rifle-run', 'pistol-idle', 'pistol-run']) {
      expect(anims[`anims/${n}`]?.url, `anims/${n}`).toMatch(/^https:\/\/.+\.glb$/);
    }
  });
});
