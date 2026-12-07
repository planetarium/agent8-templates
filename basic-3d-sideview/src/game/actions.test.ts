// stepAction(): a move asked for on `action` plays once over the movement clip and hands back
// (clearing `action`), death stays down (and ignores other moves), a move whose clip never comes is
// dropped instead of freezing the player. pickMoveClip(): a model's own clips by name. Every move
// the code knows has its clip in this template's src/assets.json.
import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import assets from '../assets.json';
import { MOVE_WAIT, clipWords, foldClip, moveSources, newActionState, pickMoveClip, setMoveClips, stepAction, usableClip, type ActionState } from './actions';
import { ACTIONS, movementKeys, pinHipsTravel, upperClip, type Acting, type ActionName } from './anim';

const FADE = 0.15;
const DT = 1 / 60;

function rig() {
  const root = new THREE.Group();
  const bone = new THREE.Object3D();
  bone.name = 'b';
  root.add(bone);
  const mixer = new THREE.AnimationMixer(root);
  const clip = (name: string, duration = 1) =>
    new THREE.AnimationClip(name, duration, [new THREE.QuaternionKeyframeTrack('b.quaternion', [0, duration], [0, 0, 0, 1, 0, 0, 0, 1])]);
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
  test('an attack plays once, hands back at duration − fade, fades idle out, and plays again when asked again', () => {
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
    run(mixer, FADE + DT);
    expect(a.getEffectiveWeight()).toBeCloseTo(0, 5); // stood up: the death pose fades out, not half lying
  });

  test('a death still waiting for its clip ignores other moves too', () => {
    const { root, mixer, clip, idle } = rig();
    const s = newActionState(); // death not loaded yet
    const src: Acting = { action: 'death' };
    run(mixer, 0.3, () => stepAction(s, src, mixer, root, idle, FADE));
    src.action = 'hit'; // a second bullet before the death shows
    stepAction(s, src, mixer, root, idle, FADE);
    expect(src.action as string | null | undefined).toBe('death');
    setMoveClips(s, { death: clip('death'), hit: clip('hit') }, ACTIONS);
    expect(stepAction(s, src, mixer, root, idle, FADE)).toBe('start');
    expect(s.action!.getClip().name).toBe('move:death');
  });

  test('a death still waiting for its clip lets go for null (the game revives before it shows)', () => {
    const { root, mixer, clip, idle } = rig();
    const s = newActionState();
    const src: Acting = { action: 'death' };
    run(mixer, 0.3, () => stepAction(s, src, mixer, root, idle, FADE));
    src.action = null;
    expect(stepAction(s, src, mixer, root, idle, FADE)).toBe('none');
    setMoveClips(s, { death: clip('death'), hit: clip('hit') }, ACTIONS); // the clip arrives late
    expect(stepAction(s, src, mixer, root, idle, FADE)).toBe('none'); // no stale death
    src.action = 'hit'; // and other moves play again
    expect(stepAction(s, src, mixer, root, idle, FADE)).toBe('start');
  });

  test('a request with no clip coming while a move plays is set back to that move, which plays on', () => {
    const { root, mixer, clip, idle } = rig();
    const s = loaded({ punch: clip('punch') }); // every clip final: cast has none
    const src: Acting = { action: 'punch' };
    stepAction(s, src, mixer, root, idle, FADE);
    run(mixer, 0.2, () => stepAction(s, src, mixer, root, null, FADE));
    const punch = s.action!;
    const t = punch.time;
    src.action = 'cast';
    expect(stepAction(s, src, mixer, root, null, FADE)).toBe('playing');
    expect(src.action as string | null | undefined).toBe('punch'); // back to the move on screen, not null
    expect(s.action).toBe(punch);
    run(mixer, 0.1, () => stepAction(s, src, mixer, root, null, FADE));
    expect(punch.time).toBeGreaterThan(t); // still playing, not restarted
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
    expect(src.playing ?? null).toBeNull(); // nothing on screen: the player is not held still (never written: undefined)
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
    const askedAt = mixer.time;
    expect(stepAction(s, src, mixer, root, null, FADE)).toBe('playing');
    let castOnEnd: unknown = 'not ended';
    let droppedAt = -1;
    run(mixer, MOVE_WAIT + 0.1, () => {
      const step = stepAction(s, src, mixer, root, null, FADE);
      if (step === 'ended') castOnEnd = src.action;
      if (droppedAt < 0 && src.action === null) droppedAt = mixer.time - askedAt;
    });
    expect(castOnEnd).toBe('cast'); // the punch handed back without clearing the cast still waiting
    expect(Math.abs(droppedAt - MOVE_WAIT)).toBeLessThanOrEqual(DT + 1e-6); // dropped MOVE_WAIT after it was asked for
  });

  test('a cast still waiting when the punch ends starts as soon as its clip arrives', () => {
    const { root, mixer, clip, idle } = rig();
    const s = newActionState();
    setMoveClips(s, { punch: clip('punch') }, ['punch']);
    const src: Acting = { action: 'punch' };
    stepAction(s, src, mixer, root, idle, FADE);
    run(mixer, 0.2);
    src.action = 'cast';
    let ended = false;
    run(mixer, 1, () => {
      if (!ended) ended = stepAction(s, src, mixer, root, null, FADE) === 'ended';
    });
    expect(ended).toBe(true);
    setMoveClips(s, { punch: clip('punch'), cast: clip('cast') }, ['punch', 'cast']);
    expect(stepAction(s, src, mixer, root, null, FADE)).toBe('start');
    expect(s.action!.getClip().name).toBe('move:cast');
  });

  test('asking for the same move again after giving up on it waits afresh', () => {
    const { root, mixer, idle } = rig();
    const s = newActionState(); // kick not loaded
    const src: Acting = { action: 'kick' };
    run(mixer, 1, () => stepAction(s, src, mixer, root, idle, FADE));
    src.action = null; // the game gave up
    run(mixer, MOVE_WAIT + 3, () => stepAction(s, src, mixer, root, idle, FADE));
    src.action = 'kick'; // asked again much later: a fresh MOVE_WAIT, not the old one
    run(mixer, MOVE_WAIT - 0.2, () => stepAction(s, src, mixer, root, idle, FADE));
    expect(src.action as string | null | undefined).toBe('kick');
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
    m2.update(0); // weights apply on update
    expect(second.action!.getEffectiveWeight()).toBeCloseTo(1, 5); // no fade-in through the bind pose

    // a real death on the second model, then a third mount: down at once, at full weight
    src.action = 'death';
    second.clips = { ...second.clips, ...loaded({ death: clip('death', 2) }).clips };
    second.settled = new Set(ACTIONS);
    stepAction(second, src, m2, root, null, FADE);
    run(m2, 0.3, () => stepAction(second, src, m2, root, null, FADE));
    expect(src.resume?.name).toBe('death');
    const m3 = new THREE.AnimationMixer(root);
    const third = loaded({ death: clip('death', 2) });
    stepAction(third, src, m3, root, null, FADE);
    expect(third.action!.time).toBe(2); // on the ground at once, no second fall
    m3.update(0);
    expect(third.action!.getEffectiveWeight()).toBeCloseTo(1, 5);
  });

  test('a carried-over time is kept inside the new clip: longer → its end, negative → 0, not a number → from the start', () => {
    const { root, clip } = rig();
    for (const [time, want] of [
      [5, 1],
      [-2, 0],
      [Number.NaN, 0],
    ] as const) {
      const m = new THREE.AnimationMixer(root);
      const s = loaded({ attack: clip('attack', 1) });
      const src: Acting = { action: 'attack', resume: { name: 'attack', time } };
      stepAction(s, src, m, root, null, FADE);
      expect(s.action!.time).toBe(want);
    }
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

  test('a death carried on the game object holds on a fresh state: a hit before the first frame stays dead', () => {
    const { root, clip } = rig();
    const src: Acting = { action: 'hit', resume: { name: 'death', time: 2 } };
    const m = new THREE.AnimationMixer(root);
    const s = newActionState(); // the re-mounted model, clips not in yet
    stepAction(s, src, m, root, null, FADE);
    expect(src.action as string | null | undefined).toBe('death');
    setMoveClips(s, { death: clip('death', 2), hit: clip('hit') }, ACTIONS);
    stepAction(s, src, m, root, null, FADE);
    expect(s.action!.getClip().name).toBe('move:death');
    expect(s.action!.time).toBe(2); // still on the ground
  });

  test('the game object is written only when a value changes (frozen with no move; a lying body writes nothing)', () => {
    const { root, mixer, clip, idle } = rig();
    const s = loaded({ death: clip('death', 1) });
    const frozen = Object.freeze({ action: null }) as Acting;
    expect(() => run(mixer, 0.2, () => stepAction(s, frozen, mixer, root, idle, FADE))).not.toThrow();

    let writes = 0;
    const src = new Proxy<Acting>(
      { action: 'death' },
      {
        set(t, k, v) {
          writes++;
          return Reflect.set(t, k, v);
        },
      },
    );
    stepAction(s, src, mixer, root, idle, FADE);
    run(mixer, 1.5, () => stepAction(s, src, mixer, root, null, FADE)); // down and clamped
    const resume = src.resume!;
    const time = resume.time;
    writes = 0;
    run(mixer, 0.5, () => stepAction(s, src, mixer, root, null, FADE));
    expect(writes).toBe(0);
    expect(src.resume).toBe(resume);
    expect(resume.time).toBe(time);
  });
});

describe('setMoveClips', () => {
  test('a clip under its own move name shares the tracks; the same clip again keeps the same object', () => {
    const { clip } = rig();
    const hit = clip('hit-to-body');
    const s = newActionState();
    setMoveClips(s, { hit }, []);
    const made = s.clips.hit!;
    expect(made.name).toBe('move:hit');
    expect(made).not.toBe(hit);
    expect(made.tracks).toBe(hit.tracks); // no copy of the keyframes
    setMoveClips(s, { hit, death: clip('death') }, ACTIONS); // more clips arrive
    expect(s.clips.hit).toBe(made); // the mixer keeps its cached action
    const other = clip('hit-2');
    setMoveClips(s, { hit: other }, ACTIONS);
    expect(s.clips.hit).not.toBe(made); // another clip: a new one
    expect(s.clips.hit!.tracks).toBe(other.tracks);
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
  const hipsClip = (keys: number[][]) =>
    new THREE.AnimationClip('m', 1, [
      new THREE.VectorKeyframeTrack(
        'mixamorigHips.position',
        keys.map((_, i) => i / (keys.length - 1)),
        keys.flat(),
      ),
    ]);
  const world = (root: THREE.Object3D, hips: THREE.Object3D, v: number[]) => {
    hips.position.fromArray(v);
    root.updateMatrixWorld(true);
    return hips.getWorldPosition(new THREE.Vector3());
  };

  test('a clip that walks the body away keeps the hips over their spot and the fall intact', () => {
    const { root, hips } = libraryRig();
    // a death: 0.62 m back (local y here is world z) and 0.7 m down (local +z is world down)
    // the clip starts off the bind spot horizontally too (library clips rarely start at the bind pose)
    const clip = hipsClip([
      [5, 10, -84],
      [5, 41, -49],
      [5, 72, -14],
    ]);
    const heights = [0, 0.35, 0.7]; // how far each key has fallen (m), before pinning
    const rest = world(root, hips, [0, 0, -84]); // the bind hips spot (hips.position at bind)
    expect(pinHipsTravel(clip, root)).toBe(true);
    const v = clip.tracks[0].values;
    for (let i = 0; i < 3; i++) {
      const p = world(root, hips, [v[i * 3], v[i * 3 + 1], v[i * 3 + 2]]);
      expect(Math.hypot(p.x - rest.x, p.z - rest.z)).toBeLessThan(1e-6); // every key over the bind spot, not the clip's first key
      expect(rest.y - p.y).toBeCloseTo(heights[i], 5); // and falls as before
    }
  });

  test('a rig without hips or a clip without a hips position track is left alone', () => {
    const noHips = new THREE.Group();
    noHips.add(new THREE.Object3D());
    const travel = () =>
      hipsClip([
        [0, 0, -84],
        [0, 62, -14],
      ]);
    expect(pinHipsTravel(travel(), noHips)).toBe(false);
    const { root } = libraryRig();
    const rotations = new THREE.AnimationClip('r', 1, [new THREE.QuaternionKeyframeTrack('mixamorigHips.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1])]);
    expect(pinHipsTravel(rotations, root)).toBe(false);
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
    expect(pickMoveClip(['Hitting'], 'hit')).toBe('Hitting'); // last letter doubled before -ing
    expect(pickMoveClip(['Running_Punch'], 'punch')).toBeUndefined(); // a running clip is a loop
    expect(pickMoveClip(['Kick1', 'Kick2', 'Kick3'], 'kick2')).toBe('Kick2');
    expect(pickMoveClip(['Death_TPose'], 'death')).toBeUndefined(); // a pose, even with no other death
    expect(pickMoveClip(['Punches'], 'punch')).toBe('Punches'); // -es
    expect(pickMoveClip(['Enemy_Died'], 'death')).toBe('Enemy_Died'); // die + -d
    expect(pickMoveClip(['Hitted'], 'hit')).toBe('Hitted'); // last letter doubled before -ed
  });
});

describe('assets.json', () => {
  /** The keys the code reads besides the moves (Character / AnimatedModel clip sets). */
  const READ = ['idle', 'walk', 'run', 'sprint', 'jump', 'swim', 'rifle-idle', 'rifle-walk', 'rifle-run', 'pistol-idle', 'pistol-run'];

  // which clip a key plays is the game's choice (any URL on anims/<name>), so only that the key
  // is there is checked; the shipped URLs are checked against the library at the repo root
  // (test/anims.test.mjs), which is not copied into games
  test('every move and every clip the code reads has an anims/ entry with a URL', () => {
    const anims = assets.animations as Record<string, { url?: string } | undefined>;
    for (const key of [...ACTIONS, ...READ]) {
      const url = anims[`anims/${key}`]?.url;
      expect(typeof url === 'string' && url.length > 0, `anims/${key}`).toBe(true);
    }
  });
});

describe('clip sets per gun (MOVEMENT_KEYS / upperClip)', () => {
  const url = (key: string) => (assets.animations as Record<string, { url: string }>)[key].url;
  test('a short gun plays pistol idle / run and walks with the rifle walk; a rifle its own three; no gun the plain three', () => {
    expect(movementKeys('pistol')).toEqual({ idle: 'anims/pistol-idle', walk: 'anims/rifle-walk', run: 'anims/pistol-run' });
    expect(movementKeys('rifle')).toEqual({ idle: 'anims/rifle-idle', walk: 'anims/rifle-walk', run: 'anims/rifle-run' });
    expect(movementKeys(null)).toEqual({ idle: 'anims/idle', walk: 'anims/walk', run: 'anims/run' });
    expect(url(movementKeys('pistol').walk)).toBe(url('anims/rifle-walk')); // not the plain walk that swings the gun hand
    expect(url(movementKeys('pistol').walk)).not.toBe(url('anims/walk'));
  });
  test('a split body: standing → idle arms; walking with a pistol → pistol idle arms; otherwise the legs clip', () => {
    expect(upperClip('rifle', false, 'walk')).toBe('idle');
    expect(upperClip('pistol', true, 'walk')).toBe('idle');
    expect(upperClip('pistol', true, 'run')).toBe('run');
    expect(upperClip('rifle', true, 'walk')).toBe('walk');
  });
});

describe('moveSources (where a model gets each move clip)', () => {
  const URLS = { attack: 'a.glb', hit: 'h.glb', death: 'd.glb' } as const;
  test('own clip: used, final at once, not borrowed', () => {
    const s = moveSources(['Idle', 'Death'], true, URLS);
    expect(s.own.death).toBe('Death');
    expect(s.borrow.death).toBeUndefined();
    expect(s.fixed).toContain('death');
  });
  test('a mixamorig rig borrows the template clip for moves it lacks; those are not final yet', () => {
    const s = moveSources(['Idle'], true, URLS);
    expect(s.borrow).toEqual(URLS);
    expect(s.fixed).not.toContain('attack');
    expect(s.fixed).toContain('kick'); // no URL: nothing to borrow, final at once
  });
  test('a rig that is not mixamorig borrows nothing: every move without its own clip is final at once', () => {
    const s = moveSources(['Idle', 'Run'], false, URLS);
    expect(s.borrow).toEqual({});
    expect([...s.fixed].sort()).toEqual([...ACTIONS].sort());
  });
  test('the base character (no own clips, mixamorig) borrows every move with a URL', () => {
    const s = moveSources([], true, {});
    expect(s.borrow).toEqual({});
    expect([...s.fixed].sort()).toEqual([...ACTIONS].sort());
  });
});

describe('a move clip that failed to load (LazyClips → foldClip / usableClip)', () => {
  test('a file with no usable tracks gives no clip', () => {
    expect(usableClip(null)).toBeNull();
    expect(usableClip(new THREE.AnimationClip('x', 1, []))).toBeNull();
    const ok = new THREE.AnimationClip('x', 1, [new THREE.QuaternionKeyframeTrack('b.quaternion', [0], [0, 0, 0, 1])]);
    expect(usableClip(ok)).toBe(ok);
  });
  test('a death whose clip failed is final, so asking for it is dropped at once (the player is not held forever)', () => {
    const { root, mixer, idle } = rig();
    const got = { clips: {}, settled: new Set<string>() };
    foldClip(got, 'death', null); // the load failed
    expect(got.settled.has('death')).toBe(true);
    const s = newActionState();
    setMoveClips(s, got.clips, [...got.settled] as ActionName[]);
    const src: Acting = { action: 'death' };
    stepAction(s, src, mixer, root, idle, FADE);
    expect(src.action).toBeNull();
    const hit = new THREE.AnimationClip('hit', 1, [new THREE.QuaternionKeyframeTrack('b.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1])]);
    foldClip(got, 'hit', hit); // a clip that loaded joins the clips and is final too
    expect(Object.keys(got.clips)).toEqual(['hit']);
    expect(got.settled.has('hit')).toBe(true);
  });
});
