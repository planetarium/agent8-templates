// Shared by every R3F template — import it, don't rewrite it.
// Loads extra mixamo clips for a model in the background — the model shows with its first clips —
// and hands them over retargeted: the moves (src/assets.json `anims/attack` … `anims/death`) and,
// for <Character>, the sprint / swim loops.
import { Component, Suspense, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { useGLTF } from '@react-three/drei';
import type * as THREE from 'three';
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import assets from '../../assets.json';
import { ACTIONS, retarget, type ActionName } from '../../game/anim';

export type ClipMap = Record<string, THREE.AnimationClip>;

const ANIMS: Record<string, { url: string } | undefined> = assets.animations;
/** Clip URL of `anims/<name>` in src/assets.json, if listed. */
export const animUrl = (name: string) => ANIMS[`anims/${name}`]?.url;
/** Move clip URL per name: change `anims/<name>` in src/assets.json to use another clip. */
export const ACTION_URLS: Partial<Record<ActionName, string>> = Object.fromEntries(ACTIONS.flatMap((n) => (animUrl(n) ? [[n, animUrl(n)]] : [])));

/** One clip's boundary: a failed load loses only this clip, and is forgotten so a later mount retries. */
class Quiet extends Component<{ url: string; onFail: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.warn(`clip did not load (${this.props.url}); the model goes on without it`, error);
    useGLTF.clear(this.props.url);
    this.props.onFail();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function Loader({ rig, name, url, onClip }: { rig: THREE.Object3D; name: string; url: string; onClip: (name: string, clip: THREE.AnimationClip | null) => void }) {
  const source = useGLTF(url);
  const clip = useMemo(() => {
    const raw = source.animations[0];
    if (!raw) return null;
    const c = retarget(raw, clone(rig), source.scene); // retarget needs the rig in its bind pose
    c.name = name;
    // a file on other bone names retargets to nothing: better no move than a frozen pose
    return c.tracks.length > 0 ? c : null;
  }, [rig, name, source]);
  useEffect(() => {
    if (!clip) console.warn(`clip ${url} has no tracks for this rig (needs mixamorig bone names); left out`);
    onClip(name, clip);
  }, [clip, name, url, onClip]);
  return null;
}

/**
 * Render inside a mixamorig model: loads `urls` (clip name → GLB URL; keep the object stable)
 * after the model is up, each on its own, and calls `onLoad(clips, done)` with those retargeted
 * onto `rig` so far — `done` once every URL has loaded or failed. Pass the model's unplayed scene
 * as `rig` (the useGLTF original, not the drawn clone, which is mid-animation). A clip that fails
 * to load is just missing; the game keeps running.
 */
export function LazyClips({ rig, urls, onLoad }: { rig: THREE.Object3D; urls: Record<string, string>; onLoad: (clips: ClipMap, done: boolean) => void }) {
  const names = useMemo(() => Object.keys(urls), [urls]);
  const got = useRef<{ names: string[]; clips: ClipMap; settled: Set<string> }>({ names, clips: {}, settled: new Set() });
  // a new URL set starts over (here, not in an effect: cached clips report in the same commit)
  if (got.current.names !== names) got.current = { names, clips: {}, settled: new Set() };
  const report = useRef<(name: string, clip: THREE.AnimationClip | null) => void>(() => {});
  report.current = (name, clip) => {
    const g = got.current;
    if (clip) g.clips = { ...g.clips, [name]: clip };
    g.settled.add(name);
    onLoad(g.clips, names.every((n) => g.settled.has(n)));
  };
  const onClip = useMemo(() => (name: string, clip: THREE.AnimationClip | null) => report.current(name, clip), []);
  useEffect(() => {
    if (names.length === 0) onLoad({}, true);
  }, [names, onLoad]);
  return (
    <>
      {names.map((n) => (
        <Quiet key={`${n}|${urls[n]}`} url={urls[n]} onFail={() => onClip(n, null)}>
          <Suspense fallback={null}>
            <Loader rig={rig} name={n} url={urls[n]} onClip={onClip} />
          </Suspense>
        </Quiet>
      ))}
    </>
  );
}
