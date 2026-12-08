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

test("lazy scenes: a module that fails to load is retried, reported to the page, and loadable later", async () => {
  const missing = `.lazy-missing-${process.pid}.mjs`;
  const file = resolve(root, `.lazy-scenes-retry-${process.pid}.mjs`);
  const source = (await lazyScenesSource(root)).replace("./scene-pulse.mjs", `./${missing}`);
  assert.ok(source.includes(missing));
  await writeFile(file, source);
  const events = [];
  const previous = globalThis.dispatchEvent;
  globalThis.dispatchEvent = (event) => events.push(event);
  try {
    const lazy = (await import(pathToFileURL(file).href)).default;
    const stub = lazy.find((scene) => scene.id === "pulse");
    await assert.rejects(stub.load());
    assert.equal(stub.loaded, false);
    assert.equal(events.length, 1, "one failure event after the retries");
    assert.equal(events[0].type, "phosphor-scene-load-failed");
    assert.equal(events[0].detail.id, "pulse");
    // The file shows up (network back / release fixed): the same stub recovers.
    await writeFile(resolve(root, missing), "export default { fragment: 'recovered' };");
    assert.equal(await stub.load(), stub);
    assert.equal(stub.loaded, true);
    assert.equal(stub.fragment, "recovered");
  } finally {
    globalThis.dispatchEvent = previous;
    await rm(file, { force: true });
    await rm(resolve(root, missing), { force: true });
  }
});
