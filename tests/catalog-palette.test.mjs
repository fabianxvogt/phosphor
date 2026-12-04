import { readFile } from "node:fs/promises";
import test from "node:test";
import assert from "node:assert/strict";
import { CatalogPanel } from "../control-catalog.mjs";

test("changing catalogue colours retains every thumbnail and queues no simulation", () => {
  let invalidated = 0,
    queued = 0,
    removed = 0;
  const panel = {
    palette: { primary: "#ffffff", secondary: "#ffffff", accent: "#ffffff" },
    cards: new Map([
      [
        "look",
        {
          snapshot: { palette: {} },
          visible: true,
          thumb: {
            querySelector: () => ({ remove: () => removed++ }),
            style: {},
          },
        },
      ],
    ]),
    thumbnails: { invalidate: () => invalidated++, want: () => queued++ },
    paletteMatrix: { setAttribute() {} },
  };
  const colors = {
    primary: "#ff8800",
    secondary: "#88ccff",
    accent: "#223344",
  };
  CatalogPanel.prototype.setPalette.call(panel, colors);
  assert.equal(
    invalidated,
    0,
    "a colour edit must not invalidate the simulated image",
  );
  assert.equal(queued, 0, "a colour edit must not enqueue a simulation");
  assert.equal(removed, 0, "existing thumbnail stays visible");
  assert.deepEqual(panel.cards.get("look").snapshot.palette, colors);
});

test("basis palette is an identity transform and black stays black", async () => {
  const { paletteMatrix, THUMBNAIL_PALETTE } =
    await import("../thumbnail-palette.mjs");
  assert.equal(
    paletteMatrix(THUMBNAIL_PALETTE),
    "1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 1 0",
  );
});

test("every authored catalogue look has a matching baked preview", async () => {
  const { PREVIEWS } = await import("../catalog-previews.mjs");
  const { default: scenes } = await import("../scenes.mjs");
  const { catalogLooks } = await import("../catalog.mjs");
  const { thumbnailKey } = await import("../thumbnail-palette.mjs");
  const looks = catalogLooks(scenes);
  assert.equal(Object.keys(PREVIEWS).length, looks.length);
  for (const look of looks) {
    const preview = PREVIEWS[look.id];
    assert.ok(preview, look.id);
    assert.equal(preview.key, thumbnailKey(look.snapshot), look.id);
    assert.match(preview.url, /\/public\/previews\/[0-9a-f]{12}\.webp$/, look.id);
    const file = await readFile(new URL(preview.url));
    assert.equal(file.subarray(8, 12).toString(), "WEBP", look.id);
  }
});
