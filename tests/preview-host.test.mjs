import test from "node:test";
import assert from "node:assert/strict";
import {
  HeadlessEngine,
  PreviewHost,
  RETRY_MS,
  LOST_GRACE_MS,
  MAX_DEGRADE,
} from "../preview-host.mjs";
import { ControlPreview } from "../control-preview.mjs";
import { initialShowSet } from "../show-set.mjs";
import scenes from "../scenes.mjs";

function harness({ failures = 0 } = {}) {
  const timers = [];
  let clock = 0;
  const events = [];
  let remaining = failures;
  const engines = [];
  const host = new PreviewHost({
    create() {
      if (remaining-- > 0) throw new Error("no webgl");
      const engine = { headless: false, lost: false, dispose() { this.disposed = true; } };
      engines.push(engine);
      return engine;
    },
    onEngine: (engine, info) => events.push(["engine", engine.headless ? "headless" : "gpu", info.recovered]),
    onUnavailable: (error, n) => events.push(["unavailable", n]),
    onRebuild: (degrade) => events.push(["rebuild", degrade]),
    setTimer: (fn, ms) => (timers.push({ fn, ms }), timers.length),
    clearTimer: () => {},
    now: () => clock,
  });
  return { host, timers, events, engines, tick: (ms) => (clock += ms) };
}

test("a failing GPU leaves a headless engine and retries with growing pauses", () => {
  const h = harness({ failures: 3 });
  const engine = h.host.start();
  assert.equal(engine.headless, true);
  assert.equal(h.host.live, false);
  assert.deepEqual(h.timers.map((t) => t.ms), [RETRY_MS[0]]);
  h.timers.shift().fn();
  h.timers.shift().fn();
  assert.deepEqual(h.events.filter((e) => e[0] === "unavailable").map((e) => e[1]), [1, 2, 3]);
  h.timers.shift().fn(); // 4th attempt succeeds
  assert.equal(h.host.live, true);
  assert.deepEqual(h.events.at(-1), ["engine", "gpu", false]);
  assert.equal(h.timers.length, 0, "no further retries once live");
});

test("retry pauses are capped", () => {
  const h = harness({ failures: 99 });
  h.host.start();
  for (let i = 0; i < 10; i++) h.timers.shift().fn();
  assert.equal(h.timers[0].ms, RETRY_MS.at(-1));
});

test("a context that stays lost is replaced after the grace period, smaller each time", () => {
  const h = harness();
  h.host.start();
  const first = h.host.engine;
  first.lost = true;
  h.tick(1000);
  h.host.poll();
  assert.equal(h.host.engine, first, "still waiting for Chrome to restore it");
  h.tick(LOST_GRACE_MS);
  h.host.poll();
  assert.notEqual(h.host.engine, first);
  assert.equal(first.disposed, true);
  assert.equal(h.host.degrade, 1);
  assert.ok(h.events.some((e) => e[0] === "rebuild" && e[1] === 1));
  assert.deepEqual(h.events.at(-1), ["engine", "gpu", true]);
  // Again and again: never more than MAX_DEGRADE.
  for (let i = 0; i < 6; i++) {
    h.host.engine.lost = true;
    h.host.poll();
    h.tick(LOST_GRACE_MS + 1);
    h.host.poll();
  }
  assert.equal(h.host.degrade, MAX_DEGRADE);
});

test("a context restored in time is left alone", () => {
  const h = harness();
  h.host.start();
  const engine = h.host.engine;
  engine.lost = true;
  h.tick(LOST_GRACE_MS - 1000);
  h.host.poll();
  engine.lost = false;
  h.tick(LOST_GRACE_MS);
  h.host.poll();
  assert.equal(h.host.engine, engine);
  assert.equal(h.host.degrade, 0);
});

test("retryNow tries immediately while headless", () => {
  const h = harness({ failures: 1 });
  h.host.start();
  h.host.retryNow();
  assert.equal(h.host.live, true);
});

test("the Show keeps its clock, status and look commands on a headless engine", () => {
  const set = initialShowSet(scenes);
  const engine = new HeadlessEngine();
  const preview = new ControlPreview(engine, set, scenes, 0);
  const first = set.worlds?.[0];
  const status = preview.status(1);
  assert.ok(status.clock.bpm > 0, "tempo is available without a GPU");
  preview.command({ type: "tempo", bpm: 128 }, 1);
  preview.tick(2, 0.016);
  preview.tick(3, 0.016);
  assert.ok(preview.status(3).clock.beat > status.clock.beat);
  if (first) preview.command({ type: "world-play", id: first.id, manual: true }, 3);
  preview.tick(4, 0.016);
  // A real engine arriving later takes over the same show.
  const calls = [];
  const real = { ...new HeadlessEngine(), headless: false, load: (...a) => calls.push(a), setLevel() {}, setSnapshot() {}, advance() {}, setRhythmFrame() {}, present() {}, options: {}, view: {}, slots: [] };
  const state = preview.state(4);
  preview.engine = real;
  preview.restore(state, 4);
  assert.ok(calls.length > 0, "restore replays the current look onto the new engine");
});
