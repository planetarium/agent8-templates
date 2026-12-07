// node --test test/anims.test.mjs
// Repo-level check (not copied into games): every anims/ URL a basic-3d R3F template ships
// points at one of the library's mixamorig clips on the CDN.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TEMPLATES = [
  "basic-3d",
  "basic-3d-freeview",
  "basic-3d-sideview",
  "basic-3d-quarterview",
  "basic-3d-firstpersonview",
  "basic-3d-flightview",
  "basic-3d-minecraft",
];
const CDN = "https://agent8-games.verse8.io/assets/3d/animations/mixamorig/";
/** The library's 24 mixamorig clips (agent8-library assets/3d/animations/mixamorig). */
const LIBRARY = new Set([
  "cast",
  "dance-locking",
  "dance-wave",
  "death-backward",
  "death-foward",
  "hit-to-body",
  "idle-00",
  "idle-01",
  "jump",
  "kick-00",
  "kick-01",
  "kick-02",
  "melee-attack",
  "pistol-idle",
  "pistol-run",
  "punch-00",
  "punch-01",
  "rifle-idle",
  "rifle-run",
  "rifle-walk",
  "run-fast",
  "run-medium",
  "swim",
  "walk",
]);

for (const name of TEMPLATES) {
  test(`${name}: every anims/ URL is a library mixamorig clip`, () => {
    const assets = JSON.parse(readFileSync(join(ROOT, name, "src", "assets.json"), "utf8"));
    const anims = Object.entries(assets.animations ?? {}).filter(([key]) => key.startsWith("anims/"));
    assert.ok(anims.length > 0, "no anims/ entries");
    for (const [key, entry] of anims) {
      const url = entry?.url;
      assert.equal(typeof url, "string", key);
      assert.ok(url.startsWith(CDN), `${key}: ${url} is not on ${CDN}`);
      const file = url.slice(CDN.length).replace(/\.glb$/, "");
      assert.ok(url.endsWith(".glb") && LIBRARY.has(file), `${key}: ${file} is not a library clip`);
    }
  });
}
