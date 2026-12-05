import { PREVIEWS } from "./catalog-previews.mjs";
// Offline use needs every baked catalog preview in the release cache, but the
// service worker only precaches the app itself. On a wide, unmetered screen
// (the rig), fetch the previews one after another once the page is idle, so
// the worker stores them. Phones and Save-Data users get previews on demand.
const WIDE = "(min-width: 1100px)";
export function warmPreviews({ concurrency = 3 } = {}) {
  const connection = navigator.connection;
  if (
    !navigator.serviceWorker?.controller ||
    !matchMedia(WIDE).matches ||
    connection?.saveData ||
    /cellular|2g|3g/.test(connection?.type ?? connection?.effectiveType ?? "")
  )
    return;
  const urls = Object.values(PREVIEWS).map((preview) => preview.url);
  let next = 0;
  let failures = 0;
  const worker = async () => {
    while (next < urls.length && failures < 5) {
      await new Promise((resolve) =>
        (self.requestIdleCallback ?? setTimeout)(resolve, { timeout: 2000 }),
      );
      if (document.hidden) continue;
      const url = urls[next++];
      if (await caches.match(url).catch(() => null)) continue;
      const ok = await fetch(url).then((r) => r.ok, () => false);
      failures = ok ? 0 : failures + 1;
    }
  };
  for (let i = 0; i < concurrency; i++) worker();
}
