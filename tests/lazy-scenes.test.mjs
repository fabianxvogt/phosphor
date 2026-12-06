import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { lazyScenesSource, withModulePreload } from "../scripts/build.mjs";
import scenes from "../scenes.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("lazy scenes: stubs carry metadata, load() restores the full scene in place", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lazy-scenes-"));
  try {
    // Written next to the sources so its relative scene imports resolve.
    const file = resolve(root, `.lazy-scenes-test-${process.pid}.mjs`);
    await writeFile(file, await lazyScenesSource(root));
    try {
      const lazy = (await import(pathToFileURL(file).href)).default;
      assert.equal(lazy.length, scenes.length);
      for (const [i, full] of scenes.entries()) {
        const stub = lazy[i];
        assert.equal(stub.id, full.id);
        assert.equal(stub.loaded, false);
        assert.equal(stub.fragment, undefined, `${full.id}: shader must not be in metadata`);
        assert.deepEqual(stub.presets, full.presets);
        assert.deepEqual(stub.schema, full.schema);
      }
      const stub = lazy[5];
      const again = await stub.load();
      assert.equal(again, stub);
      assert.equal(stub.loaded, true);
      assert.equal(stub.fragment, scenes[5].fragment);
      assert.equal(await stub.load(), stub, "load() is idempotent");
      assert.deepEqual(Object.keys(stub).sort(), [...Object.keys(scenes[5]), "loaded"].sort());
    } finally {
      await rm(file, { force: true });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("control page preloads only the first scene module, not all scenes", async () => {
  const html = await withModulePreload(root, await (await import("node:fs/promises")).readFile(resolve(root, "index.html"), "utf8"));
  const scenesPreloaded = [...html.matchAll(/rel="modulepreload" href="(scene-[^"]+)"/g)].map((m) => m[1]);
  assert.ok(scenesPreloaded.includes("scene-acid.mjs"));
  assert.ok(scenesPreloaded.length <= 4, scenesPreloaded.join(","));
  assert.ok(!html.includes('href="scene-voxel.mjs"'));
});
