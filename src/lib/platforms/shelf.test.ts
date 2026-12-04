import assert from "node:assert/strict";
import test from "node:test";
import { clampIndex, coverTheme, coverTransform, findArtworkPath, plannedPercent, SHELF_PATTERNS } from "./shelf";
import type { ProjectIntelligence } from "./types";

test("cover theme is deterministic and stays in range", () => {
  const first = coverTheme("TheMarkkBradonCollective/LoftLife");
  assert.deepEqual(first, coverTheme("TheMarkkBradonCollective/LoftLife"));
  assert.ok(first.hue >= 0 && first.hue < 360);
  assert.ok(first.hue2 >= 0 && first.hue2 < 360);
  assert.ok(SHELF_PATTERNS.includes(first.pattern));
  assert.notEqual(coverTheme("alpha").hue, coverTheme("omega").hue);
});

test("artwork discovery prefers covers over logos and ignores build output", () => {
  const found = findArtworkPath([
    "node_modules/pkg/logo.png",
    "android/app/src/main/res/mipmap-hdpi/ic_launcher.png",
    "public/favicon.png",
    "public/logo.svg",
    "docs/cover.png",
  ]);
  assert.deepEqual(found, { path: "docs/cover.png", kind: "cover" });
});

test("artwork discovery falls back to a mark and rejects non-art files", () => {
  assert.deepEqual(findArtworkPath(["src/logo.svg"]), { path: "src/logo.svg", kind: "mark" });
  assert.equal(findArtworkPath(["src/app.tsx", "public/screenshot.png", "README.md"]), null);
});

test("selected cover faces forward while neighbours angle away", () => {
  const selected = coverTransform(0);
  assert.equal(selected.rotate, 0);
  assert.equal(selected.scale, 1);
  assert.equal(selected.opacity, 1);
  const right = coverTransform(1);
  assert.ok(right.rotate < 0);
  assert.ok(right.scale < 1 && right.scale > 0.8);
  assert.ok(right.opacity < 1);
  assert.ok(coverTransform(4).offset <= 4);
  assert.equal(coverTransform(4).visible, false);
});

test("index clamping and planned progress", () => {
  assert.equal(clampIndex(-2, 3), 0);
  assert.equal(clampIndex(9, 3), 2);
  assert.equal(clampIndex(0, 0), 0);
  const project = {
    progress: [
      { key: "planned", label: "Planned", done: 4, total: 10, percent: 40, basis: "" },
      { key: "implemented", label: "Implemented", done: 1, total: 10, percent: 10, basis: "" },
    ],
  } as unknown as ProjectIntelligence;
  assert.equal(plannedPercent(project), 40);
  assert.equal(plannedPercent({ progress: [] } as unknown as ProjectIntelligence), 0);
});
