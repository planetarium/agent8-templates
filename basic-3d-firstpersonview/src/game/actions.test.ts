// stepAction(): a move asked for on `action` plays once over the movement clip and hands back
// (clearing `action`), death stays down, a move not loaded yet waits for its clip.
import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { newActionState, stepAction } from './actions';
import type { Acting } from './anim';

const FADE = 0.15;

function rig() {
  const root = new THREE.Group();
  const bone = new THREE.Object3D();
  bone.name = 'b';
  root.add(bone);
  const mixer = new THREE.AnimationMixer(root);
  const clip = (name: string, duration = 1) => new THREE.AnimationClip(name, duration, [new THREE.QuaternionKeyframeTrack('b.quaternion', [0, duration], [0, 0, 0, 1, 0, 0, 0, 1])]);
  const idle = mixer.clipAction(clip('idle'), root);
  idle.play();
  return { root, mixer, clip, idle };
}

/** Advance the mixer by `seconds` in frames, stepping the move each frame like a model does. */
function run(seconds: number, f: (dt: number) => void) {
  const dt = 1 / 60;
  for (let t = 0; t < seconds; t += dt) f(dt);
}

describe('stepAction', () => {
  test('an attack plays once, clears action and hands back', () => {
    const { root, mixer, clip, idle } = rig();
    const s = newActionState();
    s.clips.attack = clip('attack', 1);
    const src: Acting = { action: 'attack' };
    expect(stepAction(s, src, mixer, root, idle, FADE)).toBe('start');
    const seen: string[] = [];
    run(1.2, (dt) => {
      mixer.update(dt);
      seen.push(stepAction(s, src, mixer, root, null, FADE));
    });
    expect(seen).toContain('playing');
    expect(seen.filter((x) => x === 'ended')).toHaveLength(1);
    expect(seen.at(-1)).toBe('none');
    expect(src.action).toBeNull();
  });

  test('death stays on its last frame until the game clears it', () => {
    const { root, mixer, clip, idle } = rig();
    const s = newActionState();
    s.clips.death = clip('death', 1);
    const src: Acting = { action: 'death' };
    stepAction(s, src, mixer, root, idle, FADE);
    run(3, (dt) => {
      mixer.update(dt);
      expect(stepAction(s, src, mixer, root, null, FADE)).toBe('playing');
    });
    expect(src.action).toBe('death');
    src.action = null;
    expect(stepAction(s, src, mixer, root, null, FADE)).toBe('ended');
    expect(stepAction(s, src, mixer, root, null, FADE)).toBe('none');
  });

  test('a move whose clip has not loaded waits, then starts', () => {
    const { root, mixer, clip, idle } = rig();
    const s = newActionState();
    const src: Acting = { action: 'hit' };
    expect(stepAction(s, src, mixer, root, idle, FADE)).toBe('none');
    expect(src.action).toBe('hit');
    s.clips.hit = clip('hit');
    expect(stepAction(s, src, mixer, root, idle, FADE)).toBe('start');
  });

  test('a different move cuts over; the same one again does not restart', () => {
    const { root, mixer, clip, idle } = rig();
    const s = newActionState();
    s.clips.punch = clip('punch');
    s.clips.hit = clip('hit');
    const src: Acting = { action: 'punch' };
    stepAction(s, src, mixer, root, idle, FADE);
    run(0.3, (dt) => mixer.update(dt));
    const punch = s.action!;
    expect(stepAction(s, src, mixer, root, null, FADE)).toBe('playing');
    expect(punch.time).toBeGreaterThan(0.2);
    src.action = 'hit';
    expect(stepAction(s, src, mixer, root, null, FADE)).toBe('start');
    expect(s.action!.getClip().name).toBe('hit');
  });
});
