// Bake every authored catalogue look once; own looks/variations remain local.
// Re-run after changing a renderer or its authored presets. No UI interaction.
//   node scripts/build-catalog-previews.mjs [--families a,b] [--port N]
// --families re-bakes only those renderers and keeps every other preview.
import { writePreviews } from "./catalog-preview-files.mjs";
import { options, serve, launch, openLab } from "./browser-runtime.mjs";
import { PREVIEWS } from "../catalog-previews.mjs";
import { lookId } from "../catalog.mjs";
import { renderLook } from "../tests/browser/client.mjs";
import { THUMBNAIL_PALETTE, thumbnailKey } from "../thumbnail-palette.mjs";
const args = options({
  families: { type: "string" },
  port: { type: "string", default: "48219" },
});
const only = args.families?.split(",");
const server = await serve(".", args.port);
const runtime = await launch({ rig: true, headless: true });
try {
  const lab = await openLab(runtime.browser, server.url);
  const looks = await lab.page.evaluate((only) => {
    const { scenes, presetSnapshot } = window.__phosphorLab;
    return scenes
      .filter((scene) => !only || only.includes(scene.id))
      .flatMap((scene) =>
        scene.presets.map((preset, index) => ({
          sceneId: scene.id,
          index,
          snapshot: presetSnapshot(scene, index),
        })),
      );
  }, only);
  // A partial bake keeps the other families' previews (and their order).
  const previews = only
    ? Object.fromEntries(
        Object.entries(PREVIEWS).filter(
          ([id]) => !only.includes(id.split(":")[0]),
        ),
      )
    : {};
  for (const look of looks) {
    const result = await lab.page.evaluate(renderLook, {
      ...look,
      snapshot: { ...look.snapshot, palette: THUMBNAIL_PALETTE },
      width: 512,
      height: 288,
      frames: 60,
      capture: false,
      level: 0.5,
      base: 0.5,
    });
    if (result.glError || result.nonFinite)
      throw new Error(`Invalid render: ${look.sceneId}:${look.index}`);
    const url = await lab.page.evaluate(() => {
      const { engine } = window.__phosphorLab;
      engine.present();
      const canvas = document.createElement("canvas");
      canvas.width = 512;
      canvas.height = 288;
      canvas.getContext("2d").drawImage(engine.canvas, 0, 0);
      return canvas.toDataURL("image/webp", 0.85);
    });
    previews[lookId(look.snapshot)] = {
      key: thumbnailKey(look.snapshot),
      url,
    };
    if (Object.keys(previews).length % 32 === 0)
      console.log(`${Object.keys(previews).length}/${looks.length} previews`);
  }
  if (lab.errors.length) throw new Error(lab.errors.join("\n"));
  const saved = await writePreviews(previews);
  console.log(
    `Saved ${looks.length} previews as files; index ${Math.round(saved.bytes / 1024)} KiB`,
  );
} finally {
  await runtime.stop();
  await server.close();
}
