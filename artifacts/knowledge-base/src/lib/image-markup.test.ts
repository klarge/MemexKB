import assert from "node:assert/strict";
import { test } from "node:test";
import { blurPixels, constrain, coveredRect, isDestructive, markupImageId } from "./image-markup";

test("blur output depends only on coarse block averages, not the hidden detail", () => {
  const region = (swap: boolean) => {
    const width = 64, height = 32;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      // Two different fine patterns with identical averages.
      const value = ((i % width) + (swap ? 1 : 0)) % 2 ? 255 : 0;
      data.set([value, value, value, 255], i * 4);
    }
    blurPixels({ data, width, height });
    return data;
  };
  assert.deepEqual(region(false), region(true));
});

test("areas round outwards, stay inside the image and shapes can be locked", () => {
  assert.deepEqual(coveredRect({ x: 10.6, y: 9.2 }, { x: -5, y: 1.9 }, 100, 100), { x: 0, y: 1, w: 11, h: 9 });
  assert.deepEqual(constrain({ x: 50, y: 50 }, { x: 80, y: 40 }, 100, 100), { x: 80, y: 20 });
  assert.deepEqual(constrain({ x: 10, y: 80 }, { x: 70, y: 90 }, 100, 100), { x: 30, y: 100 });
});

test("only stored images can be marked up, and blur or redact is destructive", () => {
  assert.equal(markupImageId("/api/articles/images/42"), 42);
  assert.equal(markupImageId("https://example.test/a.png"), null);
  const shape = { from: { x: 0, y: 0 }, to: { x: 1, y: 1 }, color: "#000000", width: 2 };
  assert.equal(isDestructive([{ ...shape, tool: "arrow" }]), false);
  assert.equal(isDestructive([{ ...shape, tool: "arrow" }, { ...shape, tool: "blur" }]), true);
});
