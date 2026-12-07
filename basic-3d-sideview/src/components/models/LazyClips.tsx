// Shared by every R3F template — import it, don't rewrite it.
// Loads extra mixamo clips for a model in the background — the model shows with its first clips —
// and hands them over retargeted: the moves (src/assets.json `anims/attack` … `anims/death`) and,
// for <Character>, the sprint / swim loops.
import { Component, Suspense, useEffect, useMemo, type ReactNode } from 'react';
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

class Quiet extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.warn('extra clips did not load; the model keeps the clips it has', error);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function Loader({ rig, urls, onLoad }: { rig: THREE.Object3D; urls: Record<string, string>; onLoad: (clips: ClipMap) => void }) {
  const names = useMemo(() => Object.keys(urls), [urls]);
  const sources = useGLTF(names.map((n) => urls[n]));
  const clips = useMemo(() => {
    const bind = clone(rig); // retarget needs the rig in its bind pose
    const out: ClipMap = {};
    names.forEach((n, i) => {
      const clip = sources[i].animations[0];
      if (!clip) return;
      const c = retarget(clip, bind, sources[i].scene);
      c.name = n;
      out[n] = c;
    });
    return out;
  }, [rig, names, sources]);
  useEffect(() => onLoad(clips), [clips, onLoad]);
  return null;
}

/**
 * Render inside a mixamorig model: loads `urls` (clip name → GLB URL; keep the object stable)
 * after the model is up and calls `onLoad` with them retargeted onto `rig` — pass the model's
 * unplayed scene (the useGLTF original, not the drawn clone, which is mid-animation). If a clip
 * fails to load the model goes on without these clips; the game keeps running.
 */
export function LazyClips({ rig, urls, onLoad }: { rig: THREE.Object3D; urls: Record<string, string>; onLoad: (clips: ClipMap) => void }) {
  if (Object.keys(urls).length === 0) return null;
  return (
    <Quiet>
      <Suspense fallback={null}>
        <Loader rig={rig} urls={urls} onLoad={onLoad} />
      </Suspense>
    </Quiet>
  );
}
