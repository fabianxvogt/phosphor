// The control window's preview engine must never take the page down with it.
// Without a working GPU (context creation fails, e.g. after the GPU process
// crashed, or the context stays lost) the control keeps its show clock, worlds,
// catalog and top bar: the Show runs against a HeadlessEngine that renders
// nothing, and PreviewHost keeps trying to bring a real Engine back.

// Just enough of Engine for ControlPreview/Show: all calls are no-ops.
export class HeadlessEngine {
  headless = true;
  gl = null;
  lost = false;
  disposed = false;
  options = {};
  view = { hue: 0, zoom: 1 };
  slots = [];
  transition = null;
  pipeline = null;
  speed = 1;
  beat = 0;
  blackout = 0;
  blackoutTarget = 0;
  flashHeld = false;
  width = 480;
  height = 270;
  resize(width, height) {
    this.width = width;
    this.height = height;
  }
  setLevel() {}
  load() {}
  setSnapshot() {}
  setRhythmFrame() {}
  advance() {}
  present() {}
  dispose() {
    this.disposed = true;
  }
}

export const RETRY_MS = [2000, 4000, 8000, 15000, 30000];
export const LOST_GRACE_MS = 5000;
// Each rebuild after a lost context draws the local preview smaller (1, ½, ¼,
// ⅛ of the requested size): a context lost at huge sizes is usually the GPU
// running out of memory, and rebuilding at the same size would repeat it.
export const MAX_DEGRADE = 3;

export class PreviewHost {
  constructor({
    create, // () => Engine; throws when no context can be made
    onEngine, // (engine, { recovered }) the engine to use changed
    onUnavailable = () => {}, // (error, attempt) creation failed
    onRebuild = () => {}, // (degrade) a lost context is being replaced
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (id) => clearTimeout(id),
    now = () => performance.now(),
  }) {
    Object.assign(this, { create, onEngine, onUnavailable, onRebuild });
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.clock = now;
    this.engine = new HeadlessEngine();
    this.failures = 0;
    this.degrade = 0;
    this.timer = null;
    this.lostSince = null;
    this.built = false;
  }
  get live() {
    return !this.engine.headless;
  }
  start() {
    this.#attempt();
    return this.engine;
  }
  // Called about once a second: replaces an engine whose context never came
  // back. (Chrome normally restores a lost context within moments; the Engine
  // handles that itself.)
  poll() {
    if (!this.live) return;
    if (!this.engine.lost) {
      this.lostSince = null;
      return;
    }
    this.lostSince ??= this.clock();
    if (this.clock() - this.lostSince >= LOST_GRACE_MS) this.rebuild();
  }
  rebuild() {
    this.degrade = Math.min(MAX_DEGRADE, this.degrade + 1);
    this.lostSince = null;
    this.onRebuild(this.degrade);
    try {
      // Release the GPU context now, and stop a late "restored" from reviving
      // the old engine next to the new one.
      this.engine.disposed = true;
      this.engine.gl?.getExtension("WEBGL_lose_context")?.loseContext();
      this.engine.dispose?.();
    } catch {}
    this.#fallBack();
    this.#attempt();
  }
  // Try again right now (visibility change, user action).
  retryNow() {
    if (this.live) return;
    this.clearTimer(this.timer);
    this.timer = null;
    this.#attempt();
  }
  #fallBack() {
    this.engine = new HeadlessEngine();
    this.onEngine(this.engine, { recovered: false });
  }
  #attempt() {
    this.timer = null;
    try {
      const engine = this.create();
      const recovered = this.built;
      this.built = true;
      this.failures = 0;
      this.engine = engine;
      this.onEngine(engine, { recovered });
    } catch (error) {
      this.failures++;
      this.onUnavailable(error, this.failures);
      const wait = RETRY_MS[Math.min(this.failures, RETRY_MS.length) - 1];
      this.timer = this.setTimer(() => this.#attempt(), wait);
    }
  }
}
