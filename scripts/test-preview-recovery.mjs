// Regression harness for "preview crashes, then preview and catalog stay empty"
// (2026-12-08). Drives the built control page (dist/) through the failure paths:
//   many      50 look/world switches in a row
//   chunk     scene modules fail to load (blocked requests), then come back
//   release   scene modules vanish after a release change (404), page recovers
//   lost      WEBGL_lose_context on the preview canvas, then restore
//   rebuild   context lost and never restored: preview is rebuilt on a new canvas
//   nogl      WebGL unavailable at page start (GPU process gone / blocklisted)
//   glback    WebGL unavailable at start, returns a few seconds later
// After each, preview, catalog, worlds list and top bar must still be there.
// Requires `npm run build` first. Usage: node scripts/test-preview-recovery.mjs
//   [--only many,chunk,...] [--viewport 3440x1440] [--dist dist] [--native-gpu]
//   [--report]. Software rendering is slow at 3440x1440: allow several minutes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { options, serve, launch, deadline } from "./browser-runtime.mjs";

const args = options({
  only: { type: "string" },
  viewport: { type: "string", default: "1920x1080" },
  "native-gpu": { type: "boolean", default: false },
  report: { type: "boolean", default: false },
});
const [width, height] = args.viewport.split("x").map(Number);
const only = args.only ? new Set(args.only.split(",")) : null;
const server = await serve(".", args.port);
let runtime;
const results = [];
// The lazily loaded scene modules named by the generated dist/scenes.mjs
// (scene-contract.mjs and friends are static imports and must keep loading).
const LAZY = new Set(
  [
    ...readFileSync(resolve(args.dist, "scenes.mjs"), "utf8").matchAll(
      /import\("\.\/(scene-[\w-]+\.mjs)"\)/g,
    ),
  ].map((m) => m[1]),
);
LAZY.delete("scene-acid.mjs");
const lazyScene = (url) => LAZY.has(new URL(url).pathname.split("/").pop());

async function open(browser, { init, route, viewport } = {}) {
  const context = await browser.newContext({
    viewport: viewport ?? { width, height },
    deviceScaleFactor: 1,
  });
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  const log = { errors: [], console: [], failed: [], reloads: 0 };
  page.on("pageerror", (e) => log.errors.push(e.message));
  page.on("console", (m) => {
    if (["error", "warning"].includes(m.type()))
      log.console.push(`${m.type()}: ${m.text()}`);
  });
  page.on("requestfailed", (r) => log.failed.push(r.url()));
  page.on("framenavigated", (f) => {
    if (f === page.mainFrame()) log.reloads++;
  });
  if (route) await route(context, page);
  await page.goto(server.url + args.dist + "/", {
    waitUntil: "domcontentloaded",
    timeout: 60000,
  });
  return { context, page, log };
}

// What a performer sees: the preview (or its placeholder), the catalog, the
// worlds, the top bar.
const snapshot = (page) =>
  page.evaluate(() => {
    const c = window.__phosphorControl?.catalog;
    const visible = (id) => {
      const n = document.getElementById(id);
      return !!n && !n.hidden && n.getClientRects().length > 0;
    };
    const canvas = document.getElementById("editorCanvas");
    return {
      booted: !!c,
      cards: c?.cards?.size ?? 0,
      count: document.getElementById("catalogCount")?.textContent ?? "",
      bpm: document.getElementById("bpm")?.textContent ?? "",
      previewEmptyShown: visible("previewEmpty"),
      localPreviewShown: visible("localPreview"),
      worlds: document.querySelectorAll("#worldList > *").length,
      contextLost: !!canvas?.getContext?.("webgl2")?.isContextLost?.(),
    };
  });

async function waitBooted(page, timeout = 30000) {
  await page.waitForFunction(() => !!window.__phosphorControl?.catalog, null, {
    timeout,
  });
}

// Catalog and top bar are healthy regardless of the preview.
function assertUi(s, label) {
  assert.ok(s.booted, `${label}: control page did not boot`);
  assert.ok(s.cards >= 100, `${label}: catalog empty (${s.cards} cards)`);
  assert.ok(s.worlds >= 10, `${label}: worlds list empty (${s.worlds})`);
  assert.ok(/\d/.test(s.bpm), `${label}: top bar shows "${s.bpm}" BPM`);
}
// Either a live picture, or an explicit, explained placeholder; never both
// missing. (previewEmpty is the explained placeholder.)
function assertPreviewOrNotice(s, label) {
  assert.ok(
    s.localPreviewShown || s.previewEmptyShown,
    `${label}: neither preview nor placeholder is shown`,
  );
}

const play = (page, index) =>
  page.evaluate((i) => {
    const c = window.__phosphorControl.catalog;
    const id = c.order[i % c.order.length];
    c.cards.get(id).node.querySelector(".thumb, [data-playing-label]")?.click();
    return id;
  }, index);

async function frames(page, ms = 6000) {
  // The visible preview canvas must keep changing: sample its pixels a few
  // times (software rendering of a big canvas can take seconds per frame).
  return page.evaluate(
    (wait) =>
      new Promise((resolve) => {
        const canvas = document.getElementById("localPreview");
        const sample = () => {
          try {
            const data = canvas
              .getContext("2d")
              .getImageData(0, 0, canvas.width, canvas.height).data;
            let sum = 0;
            for (let i = 0; i < data.length; i += 997) sum += data[i];
            return sum;
          } catch {
            return -1;
          }
        };
        const seen = [sample()];
        const timer = setInterval(() => seen.push(sample()), wait / 4);
        setTimeout(() => {
          clearInterval(timer);
          resolve(seen);
        }, wait);
      }),
    ms,
  );
}
const animated = (seen) => new Set(seen).size > 1 && !seen.every((v) => v <= 0);

const scenarios = {
  async many(browser) {
    const { context, page, log } = await open(browser);
    await waitBooted(page);
    for (let i = 0; i < 50; i++) {
      await play(page, i * 7);
      if (i % 5 === 0) {
        // Worlds tab: start a world as well.
        await page.evaluate((n) => {
          const buttons = [...document.querySelectorAll("#worldList button")];
          buttons[n % buttons.length]?.click();
        }, i);
      }
      await page.waitForTimeout(i % 2 ? 30 : 120);
    }
    await page.waitForTimeout(1500);
    const s = await snapshot(page);
    assertUi(s, "many");
    assertPreviewOrNotice(s, "many");
    assert.deepEqual(log.errors, [], "many: uncaught page errors");
    await context.close();
    return s;
  },

  async chunk(browser) {
    let blocked = true;
    const { context, page, log } = await open(browser, {
      route: (ctx) =>
        ctx.route(lazyScene, (route) =>
          blocked ? route.abort("failed") : route.continue(),
        ),
    });
    await waitBooted(page);
    for (let i = 0; i < 30; i++) {
      await play(page, i * 13);
      await page.waitForTimeout(80);
    }
    await page.waitForTimeout(1000);
    const during = await snapshot(page);
    assertUi(during, "chunk(blocked)");
    assertPreviewOrNotice(during, "chunk(blocked)");
    blocked = false;
    for (let i = 0; i < 6; i++) {
      await play(page, i * 29 + 3);
      await page.waitForTimeout(300);
    }
    await page.waitForTimeout(2500);
    const after = await snapshot(page);
    assertUi(after, "chunk(restored)");
    assert.ok(animated(await frames(page)), "chunk: preview does not animate after recovery");
    assert.ok(log.reloads <= 3, `chunk: reload loop (${log.reloads})`);
    await context.close();
    return { during, after, reloads: log.reloads };
  },

  async release(browser) {
    // A new release replaced the files this page was built against: its scene
    // modules answer 404. The page may reload once, never in a loop.
    let gone = true;
    const { context, page, log } = await open(browser, {
      route: (ctx) =>
        ctx.route(lazyScene, (route) =>
          gone
            ? route.fulfill({ status: 404, body: "not found" })
            : route.continue(),
        ),
    });
    await waitBooted(page);
    for (let i = 0; i < 20; i++) {
      await play(page, i * 11 + 1);
      await page.waitForTimeout(100);
    }
    await page.waitForTimeout(4000);
    const s = await snapshot(page);
    assertUi(s, "release");
    assertPreviewOrNotice(s, "release");
    assert.ok(log.reloads <= 3, `release: reload loop (${log.reloads})`);
    await context.close();
    return { ...s, reloads: log.reloads };
  },

  async lost(browser) {
    const { context, page, log } = await open(browser);
    await waitBooted(page);
    await page.waitForTimeout(1500);
    for (let round = 0; round < 3; round++) {
      await page.evaluate(() => {
        const gl = document.getElementById("editorCanvas").getContext("webgl2");
        window.__ext = gl.getExtension("WEBGL_lose_context");
        window.__ext.loseContext();
      });
      for (let i = 0; i < 5; i++) {
        await play(page, i * 17 + round);
        await page.waitForTimeout(100);
      }
      const lost = await snapshot(page);
      assertUi(lost, `lost#${round}`);
      assertPreviewOrNotice(lost, `lost#${round}`);
      await page.evaluate(() => window.__ext.restoreContext());
      await page.waitForTimeout(2500);
      assert.ok(
        animated(await frames(page)),
        `lost#${round}: preview frozen after restore`,
      );
      const s = await snapshot(page);
      assertUi(s, `lost#${round} restored`);
      assert.equal(s.contextLost, false, `lost#${round}: context still lost`);
    }
    assert.deepEqual(log.errors, [], "lost: uncaught page errors");
    await context.close();
    return await snapshot(page).catch(() => ({}));
  },

  async rebuild(browser) {
    const { context, page, log } = await open(browser);
    await waitBooted(page);
    await page.waitForTimeout(1500);
    await page.evaluate(() => {
      const gl = document.getElementById("editorCanvas").getContext("webgl2");
      gl.getExtension("WEBGL_lose_context").loseContext(); // never restored
    });
    for (let i = 0; i < 4; i++) {
      await play(page, i * 19 + 2);
      await page.waitForTimeout(150);
    }
    assertUi(await snapshot(page), "rebuild(lost)");
    await page.waitForTimeout(8000); // grace period, then a new engine
    const s = await snapshot(page);
    assertUi(s, "rebuild");
    assert.equal(s.previewEmptyShown, false, "rebuild: placeholder still shown");
    assert.equal(s.contextLost, false, "rebuild: still lost");
    assert.ok(animated(await frames(page)), "rebuild: preview frozen");
    assert.deepEqual(log.errors, [], "rebuild: uncaught page errors");
    await context.close();
    return s;
  },

  async glback(browser) {
    const { context, page } = await open(browser, {
      init: () => {
        window.__noGL = true;
        const real = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
          if (window.__noGL && /webgl/.test(type)) return null;
          return real.call(this, type, ...rest);
        };
      },
    });
    await waitBooted(page);
    await page.waitForTimeout(1000);
    const before = await snapshot(page);
    assertUi(before, "glback(no gl)");
    assert.equal(before.previewEmptyShown, true, "glback: no placeholder");
    await page.evaluate(() => (window.__noGL = false));
    await page.waitForFunction(
      () => document.getElementById("previewEmpty").hidden,
      null,
      { timeout: 30000 },
    );
    await play(page, 5);
    await page.waitForTimeout(1500);
    const s = await snapshot(page);
    assertUi(s, "glback");
    assert.ok(animated(await frames(page)), "glback: preview frozen");
    await context.close();
    return s;
  },

  async nogl(browser) {
    const { context, page, log } = await open(browser, {
      init: () => {
        const real = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
          if (/webgl/.test(type)) return null;
          return real.call(this, type, ...rest);
        };
      },
    });
    await waitBooted(page, 20000).catch(() => {});
    await page.waitForTimeout(1500);
    const s = await snapshot(page);
    if (process.env.DEBUG_SCENARIO) console.log(JSON.stringify({ s, ...log }));
    assertUi(s, "nogl");
    assertPreviewOrNotice(s, "nogl");
    await context.close();
    return { ...s, errors: log.errors };
  },
};

try {
  runtime = await launch({ rig: args["native-gpu"], headless: true });
  console.log(`Browser ${runtime.version}, viewport ${width}x${height}`);
  let failed = 0;
  for (const [name, run] of Object.entries(scenarios)) {
    if (only && !only.has(name)) continue;
    try {
      const detail = await deadline(run(runtime.browser), 600000, name);
      console.log(`PASS ${name}`, args.report ? JSON.stringify(detail) : "");
      results.push({ name, ok: true, detail });
    } catch (error) {
      failed++;
      console.log(`FAIL ${name}: ${error.message.split("\n")[0]}`);
      results.push({ name, ok: false, error: error.message });
    }
  }
  if (failed) process.exitCode = 1;
} finally {
  await runtime?.stop();
  await server.close();
}
