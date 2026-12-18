// Run both suites with node --test ios/deck.test.js ios/app.test.js
"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const D = require("./deck.js");

test("recognize v1 and headerless decks, reject unrelated data and unknown versions", () => {
  const legacy = { slides: [{ background: [0, 0, 0, 255], elements: [], ink: [] }], images: {} };
  assert.ok(D.isDeck(legacy));
  assert.ok(D.isDeck({ ...legacy, app: "PresentMe", version: 1 }));
  for (const invalid of [{}, null, { ...legacy, version: 2 }, { ...legacy, app: "Other" },
    { ...legacy, slides: [null] }, { ...legacy, images: null }, { ...legacy, images: [] }]) {
    assert.strictEqual(D.isDeck(invalid), false);
  }
});

test("usedAssets keeps adjusted pictures' originals (QA #2)", () => {
  const els = [
    { kind: { type: "Image", asset: 7, original: 3 } },
    { kind: { type: "Video", thumb: 9 } },
    { kind: { type: "Group", elements: [{ kind: { type: "Image", asset: 11, original: 12 } }] } },
  ];
  assert.deepStrictEqual([...D.usedAssets(els)].sort(), ["11", "12", "3", "7", "9"]);
});

test("only drawn pictures are decoded, not kept originals", () => {
  const els = [
    { kind: { type: "Image", asset: 7, original: 3 } },
    { kind: { type: "Video", thumb: 9 } },
    { kind: { type: "Group", elements: [{ kind: { type: "Image", asset: 11, original: 12 } }] } },
  ];
  assert.deepStrictEqual([...D.drawnAssets(els)].sort(), ["11", "7", "9"]);
});

test("saving never deletes an original that a picture still points to", () => {
  const deck = {
    slides: [{ elements: [{ kind: { type: "Image", asset: 2, original: 1 } }] }],
    images: { 1: { bytes: "orig" }, 2: { bytes: "adjusted" }, 3: { bytes: "unused" } },
  };
  assert.deepStrictEqual(D.pruneImages(deck), ["3"]);
  assert.ok(deck.images[1] && deck.images[2]);
});

test("nextId ignores non-numeric keys and junk next_id (QA #8)", () => {
  assert.strictEqual(D.nextId({ 1: {}, 5: {}, abc: {}, "7x": {} }, "oops"), 6);
  assert.strictEqual(D.nextId({}, undefined), 1);
  assert.strictEqual(D.nextId({ 2: {} }, 10), 10);
  assert.ok(Number.isFinite(D.nextId({ "": {}, NaN: {} }, NaN)));
});

test("locked slides are detected", () => {
  assert.strictEqual(D.isLocked({ elements: [{ locked: true }, {}] }), true);
  assert.strictEqual(D.isLocked({ elements: [{}] }), false);
  assert.strictEqual(D.isLocked({}), false);
});

test("deck names are cleaned, dots kept", () => {
  assert.strictEqual(D.cleanName("Implant Seminar v1.2"), "Implant Seminar v1.2");
  assert.strictEqual(D.cleanName("a/b:c.pme"), "a b c");
  assert.strictEqual(D.cleanName("   "), "Untitled");
});

test("link names fall back to the last path part", () => {
  assert.strictEqual(D.linkName({ path: "D:\\Cases\\Smith\\scan.stl" }), "scan.stl");
  assert.strictEqual(D.linkName({ path: "D:\\Cases\\Smith", label: " Case " }), "Case");
});
