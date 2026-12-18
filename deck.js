// Pure deck helpers shared by the page (app.js) and the Node tests.
// No DOM access here.
(function (root) {
  "use strict";

  // Older files may omit the version-1 header. Both collections are required.
  function isDeck(deck) {
    return !!deck && (deck.app === undefined || deck.app === "PresentMe") &&
      (deck.version === undefined || deck.version === 1) &&
      !!deck.images && typeof deck.images === "object" && !Array.isArray(deck.images) &&
      Array.isArray(deck.slides) && deck.slides.every((s) => s &&
        Array.isArray(s.background) && s.background.length === 4 &&
        Array.isArray(s.elements) && Array.isArray(s.ink));
  }

  /** Every picture id a list of elements uses - pictures, their untouched
   *  originals, video thumbnails - including inside merged slides. Saving must
   *  keep all of these, or the PC can't undo a picture adjustment. */
  function usedAssets(elements, out = new Set(), originals = true) {
    for (const e of elements || []) {
      const k = (e && e.kind) || {};
      if (k.type === "Image") {
        if (k.asset != null) out.add(String(k.asset));
        if (originals && k.original != null) out.add(String(k.original));
      }
      if (k.type === "Video" && k.thumb != null) out.add(String(k.thumb));
      if (k.type === "Group") usedAssets(k.elements, out, originals);
    }
    return out;
  }

  /** Only the pictures actually drawn on screen - not the originals kept for
   *  the PC's undo - so thumbnails never decode a photo twice. */
  function drawnAssets(elements) {
    return usedAssets(elements, new Set(), false);
  }

  /** Remove pictures no slide uses. Returns the ids removed. */
  function pruneImages(deck) {
    const used = new Set();
    (deck.slides || []).forEach((s) => usedAssets(s.elements, used));
    const removed = [];
    for (const id of Object.keys(deck.images || {})) {
      if (!used.has(id)) {
        delete deck.images[id];
        removed.push(id);
      }
    }
    return removed;
  }

  /** The next free picture id. Ignores keys that aren't whole numbers, so a
   *  malformed file can't turn it into NaN. */
  function nextId(images, current) {
    const ids = Object.keys(images || {}).filter((k) => /^\d+$/.test(k)).map(Number);
    const max = ids.length ? Math.max(...ids) : 0;
    const cur = Number.isSafeInteger(Number(current)) && Number(current) > 0 ? Number(current) : 1;
    return Math.max(cur, max + 1);
  }

  /** Is anything on this slide locked (on the PC)? */
  function isLocked(slide) {
    return ((slide && slide.elements) || []).some((e) => e && e.locked === true);
  }

  /** A file name for the deck: no path characters, not empty. */
  function cleanName(name) {
    const s = String(name || "").replace(/\.pme$/i, "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim();
    return s.slice(0, 120) || "Untitled";
  }

  /** What a link card shows: its label, or the last part of its path. */
  function linkName(k) {
    const label = String((k && k.label) || "").trim();
    if (label) return label;
    const path = String((k && k.path) || "");
    return path.split(/[\\/]/).filter(Boolean).pop() || path;
  }

  const api = { isDeck, usedAssets, drawnAssets, pruneImages, nextId, isLocked, cleanName, linkName };
  if (typeof module === "object" && module.exports) module.exports = api;
  root.PMDeck = api;
})(typeof self !== "undefined" ? self : globalThis);
