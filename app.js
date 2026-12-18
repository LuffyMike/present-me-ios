// Present Me for iPhone: open a .pme deck, add photos as slides, delete or
// reorder slides, and save it back. Slides it doesn't touch are kept exactly
// as they were, so the PC app opens the deck unchanged.
"use strict";

const SLIDE_W = 1600, SLIDE_H = 900;
const MAX_SIDE = 2560;        // same limit the PC app uses
const THUMB_W = 480;

const $ = (id) => document.getElementById(id);
const state = {
  deck: null,
  name: "Untitled",
  dirty: false,
  selecting: false,
  selected: new Set(),   // slide objects
  fresh: new WeakSet(),  // slides added this session
};
const thumbURL = new Map();            // slide -> object URL of its rendered thumbnail
const smallBitmaps = new Map();        // asset id -> Promise<ImageBitmap> (thumbnail-sized)

// ---------------------------------------------------------------- utilities

function toast(msg, ms = 2600) {
  const t = $("toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), ms);
}

function busy(text) {
  $("busy").hidden = !text;
  if (text) $("busy-text").textContent = text;
}

function mimeOf(b64) {
  if (b64.startsWith("/9j/")) return "image/jpeg";
  if (b64.startsWith("iVBOR")) return "image/png";
  if (b64.startsWith("R0lG")) return "image/gif";
  if (b64.startsWith("UklGR")) return "image/webp";
  if (b64.startsWith("Qk")) return "image/bmp";
  return "application/octet-stream";
}

async function assetBlob(a) {
  if (!a) return null;
  const res = await fetch(`data:${mimeOf(a.bytes)};base64,${a.bytes}`);
  return res.blob();
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",", 2)[1]);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

const rgba = (c) => `rgba(${c[0]},${c[1]},${c[2]},${(c[3] ?? 255) / 255})`;

function uncropped(r, c) {
  const w = r.w / Math.max(c[2] - c[0], 1e-4);
  const h = r.h / Math.max(c[3] - c[1], 1e-4);
  return { x: r.x - c[0] * w, y: r.y - c[1] * h, w, h };
}

function fitAspect(aspect) {
  let w = SLIDE_W, h = SLIDE_W / aspect;
  if (h > SLIDE_H) { h = SLIDE_H; w = h * aspect; }
  return { x: (SLIDE_W - w) / 2, y: (SLIDE_H - h) / 2, w, h };
}

const { drawnAssets } = PMDeck;

// ---------------------------------------------------------------- rendering
// A small canvas version of the PC renderer: good enough to recognise slides.

async function bitmapFor(id, full) {
  // Capture this deck's asset before any await. IDs can recur in another deck.
  const a = state.deck.images[id];
  if (full) {
    const blob = await assetBlob(a);
    return blob ? createImageBitmap(blob).catch(() => null) : null;
  }
  if (!smallBitmaps.has(id)) {
    smallBitmaps.set(id, (async () => {
      const blob = await assetBlob(a);
      if (!blob) return null;
      const w = Math.min(THUMB_W, a.w || THUMB_W);
      return createImageBitmap(blob, { resizeWidth: w, resizeQuality: "medium" })
        .catch(() => createImageBitmap(blob).catch(() => null));
    })());
  }
  return smallBitmaps.get(id);
}

async function loadBitmaps(elements, full, map) {
  const deck = state.deck;
  for (const id of drawnAssets(elements)) {
    if (!map.has(id)) map.set(id, await bitmapFor(id, full));
    if (deck !== state.deck) return false;
  }
  return true;
}

function wrapLines(ctx, text, width) {
  const lines = [];
  for (const para of String(text).split("\n")) {
    let line = "";
    for (const word of para.split(/(\s+)/)) {
      const test = line + word;
      if (line && ctx.measureText(test).width > width) {
        lines.push(line.trimEnd());
        line = word.trimStart();
      } else {
        line = test;
      }
    }
    lines.push(line);
  }
  return lines;
}

function drawStroke(ctx, s) {
  ctx.strokeStyle = ctx.fillStyle = rgba(s.color);
  ctx.lineWidth = s.width;
  ctx.lineCap = s.highlighter ? "butt" : "round";
  ctx.lineJoin = "round";
  const p = s.points || [];
  if (p.length === 1) {
    ctx.beginPath();
    ctx.arc(p[0][0], p[0][1], s.width / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.beginPath();
  p.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1])));
  ctx.stroke();
}

function drawElements(ctx, elements, bmps) {
  for (const e of elements || []) {
    const r = e.rect, k = e.kind || {};
    ctx.save();
    switch (k.type) {
      case "Text": {
        const size = k.size || 40;
        ctx.font = `${size}px -apple-system, "Segoe UI", sans-serif`;
        ctx.fillStyle = rgba(k.color || [0, 0, 0, 255]);
        ctx.textBaseline = "top";
        const align = (k.align || "Left").toLowerCase();
        ctx.textAlign = align;
        const x = align === "center" ? r.x + r.w / 2 : align === "right" ? r.x + r.w : r.x;
        wrapLines(ctx, k.text || "", r.w).forEach((ln, i) => ctx.fillText(ln, x, r.y + i * size * 1.22));
        break;
      }
      case "Image": {
        const b = bmps.get(String(k.asset));
        const c = k.crop || [0, 0, 1, 1];
        if (k.rotation) {
          // Like the PC app: the whole picture turns about its own centre,
          // seen through the (always level) box.
          ctx.beginPath();
          ctx.rect(r.x, r.y, r.w, r.h);
          ctx.clip();
          const f = uncropped(r, c);
          const cx = f.x + f.w / 2, cy = f.y + f.h / 2;
          ctx.translate(cx, cy);
          ctx.rotate((k.rotation * Math.PI) / 180);
          ctx.translate(-cx, -cy);
          if (b) ctx.drawImage(b, f.x, f.y, f.w, f.h);
          else { ctx.fillStyle = "#bbb"; ctx.fillRect(f.x, f.y, f.w, f.h); }
          break;
        }
        if (b) ctx.drawImage(b, c[0] * b.width, c[1] * b.height, (c[2] - c[0]) * b.width, (c[3] - c[1]) * b.height, r.x, r.y, r.w, r.h);
        else { ctx.fillStyle = "#bbb"; ctx.fillRect(r.x, r.y, r.w, r.h); }
        break;
      }
      case "Shape": {
        ctx.fillStyle = rgba(k.fill || [200, 200, 200, 255]);
        ctx.beginPath();
        ctx.roundRect ? ctx.roundRect(r.x, r.y, r.w, r.h, k.radius || 0) : ctx.rect(r.x, r.y, r.w, r.h);
        ctx.fill();
        break;
      }
      case "Group": {
        ctx.beginPath();
        ctx.rect(r.x, r.y, r.w, r.h);
        ctx.clip();
        ctx.fillStyle = rgba(k.background || [255, 255, 255, 255]);
        ctx.fillRect(r.x, r.y, r.w, r.h);
        const f = uncropped(r, k.crop || [0, 0, 1, 1]);
        ctx.translate(f.x, f.y);
        ctx.scale(f.w / SLIDE_W, f.w / SLIDE_W);
        drawElements(ctx, k.elements, bmps);
        (k.ink || []).forEach((s) => drawStroke(ctx, s));
        break;
      }
      case "Link": {
        // A link to a file/folder on the PC: drawn as a card (it opens on the PC).
        const rad = Math.min(r.h * 0.12, 14);
        ctx.fillStyle = "#f6f8fc";
        ctx.strokeStyle = "#c8d0e1";
        ctx.lineWidth = Math.max(r.h * 0.015, 1);
        ctx.beginPath();
        ctx.roundRect ? ctx.roundRect(r.x, r.y, r.w, r.h, rad) : ctx.rect(r.x, r.y, r.w, r.h);
        ctx.fill();
        ctx.stroke();
        const pad = r.h * 0.16, ih = r.h - 2 * pad, iw = ih * 0.82, ix = r.x + pad, iy = r.y + pad;
        if (k.folder) {
          ctx.fillStyle = "#f2b93a";
          ctx.fillRect(ix, iy + ih * 0.12, iw * 0.45, ih * 0.2);
          ctx.fillRect(ix - iw * 0.1, iy + ih * 0.24, iw * 1.2, ih * 0.68);
        } else {
          ctx.fillStyle = "#fff";
          ctx.strokeStyle = "#aab2c3";
          ctx.fillRect(ix, iy, iw, ih);
          ctx.strokeRect(ix, iy, iw, ih);
          ctx.fillStyle = "#646e82";
          ctx.fillRect(ix - iw * 0.08, iy + ih * 0.5, iw * 1.08, ih * 0.3);
        }
        const name = PMDeck.linkName(k);
        const tx = ix + iw + pad * 1.1, tw = r.x + r.w - pad - tx;
        ctx.textBaseline = "top";
        ctx.fillStyle = "#1c202e";
        if (k.show_path === false) {
          // Path hidden on the PC (keeps private folder names off the screen).
          ctx.font = `${r.h * 0.32}px -apple-system, sans-serif`;
          ctx.fillText(name, tx, r.y + r.h * 0.3, tw);
        } else {
          ctx.font = `${r.h * 0.3}px -apple-system, sans-serif`;
          ctx.fillText(name, tx, r.y + r.h * 0.17, tw);
          ctx.fillStyle = "#6e7687";
          ctx.font = `${r.h * 0.17}px -apple-system, sans-serif`;
          ctx.fillText(k.path || "", tx, r.y + r.h * 0.58, tw);
        }
        break;
      }
      case "Video": {
        ctx.fillStyle = "#121212";
        ctx.fillRect(r.x, r.y, r.w, r.h);
        const b = k.thumb != null ? bmps.get(String(k.thumb)) : null;
        if (b) {
          const bars = b.width / b.height < 1.5 ? 0.125 : 0; // 4:3 thumbs have black bars
          ctx.drawImage(b, 0, bars * b.height, b.width, b.height * (1 - 2 * bars), r.x, r.y, r.w, r.h);
        }
        const rad = Math.min(r.w, r.h) * 0.14, cx = r.x + r.w / 2, cy = r.y + r.h / 2;
        ctx.fillStyle = "rgba(0,0,0,.66)";
        ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = "#fff";
        ctx.beginPath();
        ctx.moveTo(cx - rad * 0.32, cy - rad * 0.45); ctx.lineTo(cx + rad * 0.52, cy); ctx.lineTo(cx - rad * 0.32, cy + rad * 0.45);
        ctx.fill();
        if (k.title) {
          const bar = Math.min(r.h * 0.13, 64);
          ctx.fillStyle = "rgba(0,0,0,.65)";
          ctx.fillRect(r.x, r.y, r.w, bar);
          ctx.fillStyle = "#fff";
          ctx.font = `${bar * 0.52}px -apple-system, sans-serif`;
          ctx.textBaseline = "middle";
          ctx.fillText(k.title, r.x + bar * 0.35, r.y + bar / 2, r.w - bar * 0.7);
        }
        break;
      }
    }
    ctx.restore();
  }
}

/** Render a slide to a canvas `width` px wide. */
async function renderSlide(slide, width, full = false) {
  const bmps = new Map();
  try {
    if (!await loadBitmaps(slide.elements, full, bmps)) return null;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = Math.round(width * SLIDE_H / SLIDE_W);
    const ctx = canvas.getContext("2d");
    ctx.scale(width / SLIDE_W, width / SLIDE_W);
    ctx.fillStyle = rgba(slide.background || [255, 255, 255, 255]);
    ctx.fillRect(0, 0, SLIDE_W, SLIDE_H);
    drawElements(ctx, slide.elements, bmps);
    (slide.ink || []).forEach((s) => drawStroke(ctx, s));
    return canvas;
  } finally {
    if (full) bmps.forEach((b) => b?.close?.());
  }
}

// Thumbnails render one at a time, only when scrolled into view.
const thumbQueue = [];
let thumbBusy = false;
const observer = new IntersectionObserver((entries) => {
  for (const en of entries) {
    if (en.isIntersecting && en.target.isConnected) {
      observer.unobserve(en.target);
      thumbQueue.push(en.target);
    }
  }
  pumpThumbs();
}, { rootMargin: "300px" });

async function pumpThumbs() {
  if (thumbBusy) return;
  thumbBusy = true;
  while (thumbQueue.length) {
    const el = thumbQueue.shift();
    const slide = el._slide;
    if (!slide || !el.isConnected) continue;
    let url = thumbURL.get(slide);
    if (!url) {
      try {
        const canvas = await renderSlide(slide, THUMB_W);
        if (!canvas || !el.isConnected) continue;
        const blob = await canvasToBlob(canvas, "image/jpeg", 0.8);
        if (!blob || !el.isConnected) continue;
        url = URL.createObjectURL(blob);
        thumbURL.set(slide, url);
      } catch (err) {
        console.error(err);
        continue;
      }
    }
    el.querySelector(".thumb").style.backgroundImage = `url(${url})`;
  }
  thumbBusy = false;
}

// ---------------------------------------------------------------- screens

function showDeck() {
  $("home").hidden = true;
  $("deck").hidden = false;
  setSelecting(false);
  renderGrid();
}

function showHome() {
  $("deck").hidden = true;
  $("home").hidden = false;
  state.deck = null;
  state.dirty = false; // closing was confirmed; no "leave page?" warning later
  state.selected.clear();
  releaseMemory();
}

/** Free decoded pictures and thumbnail blobs (iOS Safari is tight on memory). */
function releaseMemory() {
  closePreview();
  clearGrid();
  for (const p of smallBitmaps.values()) {
    Promise.resolve(p).then((b) => b && b.close && b.close()).catch(() => {});
  }
  smallBitmaps.clear();
  for (const url of thumbURL.values()) URL.revokeObjectURL(url);
  thumbURL.clear();
}

function clearGrid() {
  observer.disconnect();
  observer.takeRecords();
  thumbQueue.length = 0;
  $("grid").textContent = "";
}

function updateInfo() {
  const n = state.deck.slides.length;
  const info = $("deck-info");
  info.textContent = `${n} slide${n === 1 ? "" : "s"}`;
  if (state.dirty) {
    const u = document.createElement("span");
    u.className = "unsaved";
    u.textContent = " • not saved";
    info.appendChild(u);
  }
  $("deck-name").textContent = state.name;
  $("empty").hidden = n > 0;
}

function renderGrid() {
  clearGrid();
  const grid = $("grid");
  grid.classList.toggle("selecting", state.selecting);
  state.deck.slides.forEach((slide, i) => {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "slide";
    el._slide = slide;
    const locked = PMDeck.isLocked(slide);
    if (state.selected.has(slide)) el.classList.add("selected");
    if (state.fresh.has(slide)) el.classList.add("new");
    if (locked) el.classList.add("locked");
    el.setAttribute("aria-label", `Slide ${i + 1}${locked ? ", locked" : ""}`);
    el.setAttribute("aria-pressed", state.selecting ? String(state.selected.has(slide)) : "false");
    el.innerHTML = `<div class="thumb"></div><div class="check"></div>${locked ? '<div class="lock" title="Locked on the PC">\u{1F512}</div>' : ""}<div class="num">${i + 1}</div>`;
    const url = thumbURL.get(slide);
    if (url) el.querySelector(".thumb").style.backgroundImage = `url(${url})`;
    else observer.observe(el);
    el.addEventListener("click", () => onSlideTap(slide, el));
    grid.appendChild(el);
  });
  updateInfo();
  updateSelectionBar();
}

/** Ask for a name in our own little dialog (prompt() is unreliable in a
 *  Home Screen app and throws in some web views). Resolves null on Cancel. */
function askName(title, initial) {
  const dlg = $("name-dialog");
  const input = $("name-input");
  $("name-title").textContent = title;
  input.value = initial || "";
  return new Promise((resolve) => {
    const done = (value) => {
      dlg.removeEventListener("close", onClose);
      resolve(value);
    };
    // Only Cancel or Esc cancel; OK, Enter or Done all mean OK.
    let cancelled = false;
    const onClose = () => done(cancelled || dlg.returnValue === "cancel" ? null : input.value);
    dlg.addEventListener("close", onClose);
    dlg.returnValue = "";
    dlg.oncancel = () => { cancelled = true; };
    // Cancel is a plain button so the keyboard's Enter/Done means OK.
    $("name-cancel").onclick = () => { cancelled = true; dlg.close("cancel"); };
    if (typeof dlg.showModal === "function") dlg.showModal();
    else dlg.setAttribute("open", "");
    input.focus();
    input.select();
  });
}

async function renameDeck() {
  if (!state.deck) return;
  const name = await askName("Deck name (used when you save)", state.name);
  if (name === null) return;
  const clean = PMDeck.cleanName(name);
  if (clean !== state.name) {
    state.name = clean;
    setDirty();
  }
}

function setDirty() {
  state.dirty = true;
  updateInfo();
}

// ---------------------------------------------------------------- selection

function setSelecting(on) {
  state.selecting = on;
  if (!on) state.selected.clear();
  $("select-btn").textContent = on ? "Done" : "Select";
  $("normal-actions").hidden = on;
  $("select-actions").hidden = !on;
  $("grid").classList.toggle("selecting", on);
  document.querySelectorAll(".slide.selected").forEach((e) => on || e.classList.remove("selected"));
  updateSelectionBar();
}

function updateSelectionBar() {
  const n = state.selected.size;
  $("sel-delete-label").textContent = n ? `Delete ${n}` : "Delete";
  $("sel-delete").disabled = !n;
  $("sel-left").disabled = !n;
  $("sel-right").disabled = !n;
}

function onSlideTap(slide, el) {
  if (state.selecting) {
    if (state.selected.has(slide)) state.selected.delete(slide);
    else state.selected.add(slide);
    el.classList.toggle("selected", state.selected.has(slide));
    el.setAttribute("aria-pressed", String(state.selected.has(slide)));
    updateSelectionBar();
  } else {
    openPreview(state.deck.slides.indexOf(slide));
  }
}

function deleteSelected() {
  const n = state.selected.size;
  if (!n) return;
  const locked = [...state.selected].filter(PMDeck.isLocked).length;
  const msg = locked
    ? `${locked} of the ${n} selected slide${n === 1 ? " is" : "s are"} LOCKED (finished on the PC).\n\nDelete ${n === 1 ? "it" : `all ${n}`} anyway?`
    : `Delete ${n} slide${n === 1 ? "" : "s"}?`;
  if (!confirm(msg)) return;
  for (const slide of state.selected) {
    if (thumbURL.has(slide)) URL.revokeObjectURL(thumbURL.get(slide));
    thumbURL.delete(slide);
  }
  state.deck.slides = state.deck.slides.filter((s) => !state.selected.has(s));
  state.selected.clear();
  setDirty();
  setSelecting(false);
  renderGrid();
}

function moveSelected(dir) {
  const s = state.deck.slides;
  const idx = s.map((x, i) => (state.selected.has(x) ? i : -1)).filter((i) => i >= 0);
  if (dir > 0) idx.reverse();
  let moved = false;
  for (const i of idx) {
    const j = i + dir;
    if (j < 0 || j >= s.length || state.selected.has(s[j])) continue;
    [s[i], s[j]] = [s[j], s[i]];
    moved = true;
  }
  if (moved) {
    setDirty();
    renderGrid();
  }
}

// ---------------------------------------------------------------- preview

let previewIndex = 0;
let previewRequest = 0;
async function openPreview(i) {
  const slides = state.deck?.slides;
  if (!slides?.length) return;
  const request = ++previewRequest;
  previewIndex = (i + slides.length) % slides.length;
  $("preview").hidden = false;
  $("preview-close").focus({ preventScroll: true });
  $("preview-num").textContent = `${previewIndex + 1} / ${slides.length}`;
  const img = $("preview-img");
  const slide = slides[previewIndex];
  img.src = thumbURL.get(slide) || "";
  try {
    const canvas = await renderSlide(slide, 1600, true);
    if (request !== previewRequest || !canvas) return;
    const blob = await canvasToBlob(canvas, "image/jpeg", 0.9);
    // Even the same slide index may now refer to a different deck.
    if (request !== previewRequest || !blob) return;
    if (img.dataset.url) URL.revokeObjectURL(img.dataset.url);
    img.dataset.url = URL.createObjectURL(blob);
    img.src = img.dataset.url;
  } catch (err) {
    if (request === previewRequest) toast("Couldn't load the full preview.");
  }
}

function closePreview() {
  previewRequest++;
  touchX = null;
  $("preview").hidden = true;
  const img = $("preview-img");
  if (img.dataset.url) URL.revokeObjectURL(img.dataset.url);
  img.removeAttribute("src");
  delete img.dataset.url;
}

// Swipe left / right in the preview.
let touchX = null;
$("preview").addEventListener("touchstart", (e) => (touchX = e.touches[0].clientX), { passive: true });
$("preview").addEventListener("touchend", (e) => {
  if (touchX == null) return;
  const dx = e.changedTouches[0].clientX - touchX;
  touchX = null;
  if (Math.abs(dx) > 50) openPreview(previewIndex + (dx < 0 ? 1 : -1));
});

// ---------------------------------------------------------------- open / new / save

async function openFile(file) {
  busy("Opening…");
  try {
    const deck = JSON.parse(await file.text());
    if (!PMDeck.isDeck(deck)) throw new Error("unrecognized deck or version");
    deck.next_id = PMDeck.nextId(deck.images, deck.next_id);
    releaseMemory();
    state.deck = deck;
    state.name = PMDeck.cleanName(file.name);
    state.dirty = false;
    state.fresh = new WeakSet();
    showDeck();
  } catch (err) {
    console.error(err);
    alert("That file isn't a Present Me deck (.pme).");
  } finally {
    busy(null);
  }
}

async function newDeck() {
  const name = await askName("Name for the new deck", "Untitled");
  if (name === null) return;
  releaseMemory();
  state.deck = { app: "PresentMe", version: 1, slides: [], images: {}, next_id: 1 };
  state.name = PMDeck.cleanName(name);
  state.dirty = false;
  state.fresh = new WeakSet();
  showDeck();
}

/** Decode a photo upright, shrink it to MAX_SIDE and re-encode it. */
async function preparePhoto(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.getContext("2d").drawImage(bmp, 0, 0, w, h);
  bmp.close();
  // Keep PNG/GIF (screenshots, transparency) as PNG; photos become JPEG (HEIC too).
  const png = /png|gif/i.test(file.type);
  const blob = await canvasToBlob(canvas, png ? "image/png" : "image/jpeg", 0.88);
  canvas.width = canvas.height = 0; // free memory right away on iOS
  return { b64: await blobToBase64(blob), w, h };
}

async function addPhotos(files) {
  files = Array.from(files || []);
  if (!files.length) return;
  const deck = state.deck;
  let added = 0, failed = 0;
  for (let i = 0; i < files.length; i++) {
    busy(`Adding photo ${i + 1} of ${files.length}…`);
    try {
      const p = await preparePhoto(files[i]);
      const id = deck.next_id++;
      deck.images[String(id)] = { bytes: p.b64, w: p.w, h: p.h };
      const slide = {
        background: [0, 0, 0, 255],
        elements: [{ rect: fitAspect(p.w / p.h), kind: { type: "Image", asset: id, crop: [0, 0, 1, 1], rotation: 0 } }],
        ink: [],
      };
      deck.slides.push(slide);
      state.fresh.add(slide);
      added++;
    } catch (err) {
      console.error(err);
      failed++;
    }
  }
  busy(null);
  if (added) {
    setDirty();
    renderGrid();
    const grid = $("grid");
    grid.scrollTo({ top: grid.scrollHeight, behavior: "smooth" });
  }
  toast(failed ? `Added ${added}, couldn't read ${failed}` : `Added ${added} slide${added === 1 ? "" : "s"} — tap Save when done`);
}

function deckBlob() {
  PMDeck.pruneImages(state.deck);
  return new Blob([JSON.stringify(state.deck)], { type: "application/octet-stream" });
}

async function save() {
  const name = `${PMDeck.cleanName(state.name)}.pme`;
  let file;
  busy("Preparing…");
  try {
    file = new File([deckBlob()], name, { type: "application/octet-stream" });
  } catch (err) {
    alert("Couldn't prepare the deck: " + err.message);
    return;
  } finally {
    busy(null);
  }
  // iPhone: the share sheet's "Save to Files" can put it straight back in Dropbox.
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      state.dirty = false;
      updateInfo();
      toast(`Saved "${name}" — choose the same Dropbox folder to replace it`, 4000);
    } catch (err) {
      if (err.name !== "AbortError") alert("Couldn't save: " + err.message);
    }
    return;
  }
  // Desktop browsers: a normal download.
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  state.dirty = false;
  updateInfo();
}

// ---------------------------------------------------------------- wiring

$("open-input").addEventListener("change", (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (f) openFile(f);
});
$("new-btn").addEventListener("click", newDeck);
$("photo-input").addEventListener("change", (e) => {
  const files = Array.from(e.target.files);
  e.target.value = "";
  addPhotos(files);
});
$("save-btn").addEventListener("click", save);
$("select-btn").addEventListener("click", () => {
  setSelecting(!state.selecting);
  renderGrid();
});
$("sel-delete").addEventListener("click", deleteSelected);
$("sel-left").addEventListener("click", () => moveSelected(-1));
$("sel-right").addEventListener("click", () => moveSelected(1));
$("close-btn").addEventListener("click", () => {
  if (state.dirty && !confirm("You have unsaved changes. Close without saving?")) return;
  showHome();
});
$("preview-close").addEventListener("click", closePreview);
$("deck-name").addEventListener("click", renameDeck);
document.addEventListener("keydown", (e) => {
  if ($("preview").hidden) return;
  if (e.key === "Escape") closePreview();
  else if (e.key === "ArrowLeft") openPreview(previewIndex - 1);
  else if (e.key === "ArrowRight") openPreview(previewIndex + 1);
  else return;
  e.preventDefault();
});
$("prev-btn").addEventListener("click", () => openPreview(previewIndex - 1));
$("next-btn").addEventListener("click", () => openPreview(previewIndex + 1));
window.addEventListener("beforeunload", (e) => {
  if (state.dirty) { e.preventDefault(); e.returnValue = ""; }
});

if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

// Exposed for automated testing only.
window.__pm = { state, openFile, addPhotos, deckBlob, newDeck, renderSlide, showHome, renameDeck };
