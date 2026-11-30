import assert from "node:assert/strict";
import test from "node:test";

import { recentThemeIds, recordRecentTheme } from "../src/lib/recent-themes.ts";

test("recent selections are unique, ordered, and capped", () => {
  let recent = [];
  for (const id of ["a", "b", "c", "a", "d"]) {
    recent = recordRecentTheme(recent, id);
  }
  assert.deepEqual(recent, ["d", "a", "c"]);
});

test("active and recent themes precede newest available fallback themes", () => {
  assert.deepEqual(recentThemeIds(["a", "b", "c", "d"], "a", []), ["a", "d", "c"]);
  assert.deepEqual(recentThemeIds(["a", "b", "c", "d"], "b", ["b", "a"]), ["b", "a", "d"]);
});

test("removed and duplicate themes do not occupy slots", () => {
  assert.deepEqual(recentThemeIds(["a", "b", "c"], "a", ["gone", "a", "b", "b"]), ["a", "b", "c"]);
  assert.deepEqual(recentThemeIds(["a"], "a", ["gone"]), ["a"]);
});
