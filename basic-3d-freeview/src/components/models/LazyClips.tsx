// Shared by every R3F template — import it, don't rewrite it.
// Loads extra mixamo clips for a model in the background — the model shows with its first clips —
// and hands them over retargeted: the moves (src/assets.json `anims/attack` … `anims/death`) and,
// for <Character>, the sprint / swim loops.
import { Component, Suspense, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { useGLTF } from '@react-three/drei';
import type * as THREE from 'three';
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import assets from '../../assets.json';
import { ACTIONS, pinHipsTravel, retarget, type ActionName } from '../../game/anim';

export type ClipMap = Record<string, THREE.AnimationClip>;

const ANIMS: Record<string, { url: string } | undefined> = assets.animations;
/** Clip URL of `anims/<name>` in src/assets.json, if listed. */
export const animUrl = (name: string) => ANIMS[`anims/${name}`]?.url;
/** Move clip URL per name: change `anims/<name>` in src/assets.json to use another clip. */
export const ACTION_URLS: Partial<Record<ActionName, string>> = Object.fromEntries(ACTIONS.flatMap((n) => (animUrl(n) ? [[n, animUrl(n)]] : [])));
/** Moves loaded as soon as a model shows; any other loads the first time it is asked for. */
export const EARLY_MOVES: readonly ActionName[] = ['attack', 'hit', 'death'];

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

function Loader(props: { rig: THREE.Object3D; name: string; url: string; pin: boolean; onClip: (name: string, clip: THREE.AnimationClip | null) => void }) {
  const { rig, name, url, pin, onClip } = props;
  const source = useGLTF(url);
  const clip = useMemo(() => {
    const raw = source.animations[0];
    if (!raw) return null;
    const bind = clone(rig); // retarget needs the rig in its bind pose
    const c = retarget(raw, bind, source.scene);
    c.name = name;
    if (pin) pinHipsTravel(c, bind);
    // a file on other bone names retargets to nothing: better no move than a frozen pose
    return c.tracks.length > 0 ? c : null;
  }, [rig, name, source, pin]);
  useEffect(() => {
    if (!clip) console.warn(`clip ${url} has no tracks for this rig (needs mixamorig bone names); left out`);
    onClip(name, clip);
  }, [clip, name, url, onClip]);
  return null;
}

/**
 * Render inside a mixamorig model: loads `urls` (clip name → GLB URL), each on its own, after the
 * model is up, and calls `onLoad(clips, settled)` with those retargeted onto `rig` so far and the
 * names whose clip is final (loaded or failed). `urls` may grow (a move asked for the first time);
 * clips already in are kept. Pass the model's unplayed scene as `rig` (the useGLTF original, not
 * the drawn clone, which is mid-animation). `pinTravel`: clips that walk the body away keep the
 * hips over their rest spot (moves). A clip that fails to load is just missing; the game goes on.
 */
export function LazyClips({
  rig,
  urls,
  pinTravel = false,
  onLoad,
}: {
  rig: THREE.Object3D;
  urls: Record<string, string>;
  pinTravel?: boolean;
  onLoad: (clips: ClipMap, settled: ReadonlySet<string>) => void;
}) {
  const got = useRef<{ clips: ClipMap; settled: Set<string> }>({ clips: {}, settled: new Set() });
  const report = useRef(onLoad);
  report.current = onLoad;
  const onClip = useMemo(
    () => (name: string, clip: THREE.AnimationClip | null) => {
      const g = got.current;
      if (clip) g.clips = { ...g.clips, [name]: clip };
      g.settled.add(name);
      report.current(g.clips, g.settled);
    },
    [],
  );
  return (
    <>
      {Object.entries(urls).map(([n, url]) => (
        <Quiet key={`${n}|${url}`} url={url} onFail={() => onClip(n, null)}>
          <Suspense fallback={null}>
            <Loader rig={rig} name={n} url={url} pin={pinTravel} onClip={onClip} />
          </Suspense>
        </Quiet>
      ))}
    </>
  );
}
