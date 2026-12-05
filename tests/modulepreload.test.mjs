import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withModulePreload } from "../scripts/build.mjs";

test("index.html preloads the static import graph, not dynamic imports", async () => {
  const root = await mkdtemp(join(tmpdir(), "modulepreload "));
  try {
    await mkdir(join(root, "nested"));
    await writeFile(join(root, "main.mjs"), 'import "./nested/a.mjs"; import("./lazy.mjs");');
    await writeFile(join(root, "nested/a.mjs"), 'import { b } from "../b.mjs"; export { b };');
    await writeFile(join(root, "b.mjs"), "export const b = 1;");
    await writeFile(join(root, "lazy.mjs"), "export {};");
    const html = await withModulePreload(
      root,
      '<head>\n  <script type="module" src="main.mjs"></script>\n  </head>',
    );
    const hrefs = [...html.matchAll(/rel="modulepreload" href="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(hrefs, ["b.mjs", "main.mjs", "nested/a.mjs"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
