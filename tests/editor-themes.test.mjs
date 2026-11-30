import assert from "node:assert/strict";
import test from "node:test";

import { EDITOR_THEMES } from "../src/lib/editor-themes.ts";

function luminance(hex) {
  const channels = hex.match(/[0-9a-f]{2}/gi).map((part) => {
    const value = Number.parseInt(part, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

function contrast(a, b) {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

test("editor palettes have unique ids and readable main text and buttons", () => {
  assert.equal(new Set(EDITOR_THEMES.map((theme) => theme.id)).size, EDITOR_THEMES.length);
  for (const theme of EDITOR_THEMES) {
    const c = theme.colors;
    for (const [foreground, background] of [
      [c.foreground, c.background],
      [c.foreground, c.sidebar],
      [c.mutedForeground, c.muted],
      [c.primaryForeground, c.primary],
    ]) {
      assert.ok(contrast(foreground, background) >= 4.5, `${theme.name}: ${foreground} on ${background}`);
    }
  }
});
