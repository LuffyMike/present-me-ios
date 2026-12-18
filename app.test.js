// Run with node --test ios/app.test.js. Use the actual page scripts and
// control the order of image and canvas completions, independently of Safari.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const read = (name) => fs.readFileSync(path.join(__dirname, name), "utf8");
const tick = () => new Promise((resolve) => setImmediate(resolve));

function page() {
  const watched = new Set(), liveURLs = new Set(), canvases = [];
  let intersect;
  function element() {
    return {
      dataset: {}, events: {}, children: [], classList: { add() {}, remove() {}, toggle() {} },
      set textContent(value) {
        for (const child of this.children) child.isConnected = false;
        this.children = [];
        this.text = value;
      },
      get textContent() { return this.text; },
      appendChild(child) { this.children.push(child); child.isConnected = true; },
      addEventListener(name, handler) { this.events[name] = handler; },
      querySelector() { return { style: {} }; },
      setAttribute() {}, removeAttribute(key) { delete this[key]; }, focus() {},
    };
  }
  const dom = Object.fromEntries([...read("index.html").matchAll(/id="([^"]+)"/g)].map((m) => [m[1], element()]));
  const env = vm.createContext({
    document: {
      getElementById(id) { assert.ok(dom[id], id); return dom[id]; },
      createElement: element, querySelectorAll: () => [], addEventListener() {},
    },
    window: { addEventListener() {} }, navigator: {}, console,
    IntersectionObserver: class {
      constructor(fn) { intersect = fn; }
      observe(el) { watched.add(el); }
      unobserve(el) { watched.delete(el); }
      disconnect() { watched.clear(); }
      takeRecords() { return []; }
    },
    URL: {
      createObjectURL(value) { liveURLs.add(value); return value; },
      revokeObjectURL(value) { liveURLs.delete(value); },
    },
    alert(message) { assert.fail(message); },
    Blob, confirm: () => true,
  });
  for (const file of ["deck.js", "app.js"]) vm.runInContext(read(file), env, { filename: file });
  const api = env.window.__pm;
  // Leave encoding pending until each test chooses to complete it.
  env.renderSlide = async (slide) => ({
    toBlob(callback) { canvases.push(() => callback(slide.tag)); },
  });
  async function open(name, count = 1) {
    const slides = Array.from({ length: count }, (_, i) => ({
      tag: name + (i + 1), background: [0, 0, 0, 255], elements: [], ink: [],
    }));
    await api.openFile({ name, text: async () => JSON.stringify({ slides, images: {} }) });
  }
  return { env, api, dom, open, canvases, liveURLs, watched, intersect };
}

test("out-of-order preview encodes cannot replace the latest picture", async () => {
  const { env, open, dom, canvases, liveURLs } = page();
  await open("slide", 5);
  const old = env.openPreview(0);
  await tick();
  const current = env.openPreview(1);
  await tick();
  canvases[1]();
  await current;
  canvases[0]();
  await old;
  assert.equal(dom["preview-num"].textContent, "2 / 5");
  assert.equal(dom["preview-img"].src, "slide2");
  assert.deepEqual([...liveURLs], ["slide2"]);
  env.closePreview();
  assert.equal(liveURLs.size, 0);
});

test("a closed deck's late image cannot appear at the same index in another deck", async () => {
  const { env, open, dom, api, canvases, liveURLs } = page();
  await open("old");
  const old = env.openPreview(0);
  await tick();
  api.showHome();
  await open("new");
  const current = env.openPreview(0);
  await tick();
  canvases[1]();
  await current;
  canvases[0]();
  await old;
  assert.equal(dom["preview-img"].src, "new1");
  assert.deepEqual([...liveURLs], ["new1"]);
});

test("grid rebuild and close discard old observations, pending thumbnails and nodes", async () => {
  const { open, watched, dom, intersect, api, canvases, liveURLs } = page();
  await open("slide", 5);
  for (let i = 0; i < 4; i++) dom["select-btn"].events.click();
  assert.equal(watched.size, 5);
  assert.ok([...watched].every((el) => el.isConnected));
  intersect([...watched].map((target) => ({ target, isIntersecting: true })));
  await tick();
  assert.equal(canvases.length, 1);
  api.showHome();
  canvases[0]();
  await tick();
  assert.equal(canvases.length, 1);
  assert.equal(liveURLs.size, 0);
  assert.equal(dom.grid.children.length, 0);
  assert.equal(watched.size, 0);
});

test("a delayed decode releases full pictures and stops reading after a deck switch", async () => {
  const { env, open, api } = page();
  await open("old");
  const slide = api.state.deck.slides[0];
  slide.elements = [1, 2].map((asset) => ({ kind: { type: "Image", asset } }));
  let finish, closed = 0, requests = 0;
  env.bitmapFor = () => {
    requests++;
    return new Promise((resolve) => { finish = () => resolve({ close() { closed++; } }); });
  };
  const pending = api.renderSlide(slide, 1600, true);
  await open("new");
  finish();
  assert.equal(await pending, null);
  assert.equal(requests, 1);
  assert.equal(closed, 1);
});

test("offline activation removes only older app caches, and all install assets exist", async () => {
  const events = {}, deleted = [];
  let current, done;
  const self = {
    addEventListener(name, handler) { events[name] = handler; },
    clients: { claim() {} }, skipWaiting() {},
  };
  const caches = {
    async open(name) {
      current = name;
      return { async addAll(files) {
        for (const file of files) assert.ok(fs.existsSync(path.join(__dirname, file)), file);
      } };
    },
    async keys() { return ["pm-ios-6", current, "pm-ios-999", "pm-ios-notes", "other-app"]; },
    async delete(name) { deleted.push(name); },
  };
  vm.runInNewContext(read("sw.js"), { self, caches });
  for (const name of ["install", "activate"]) {
    events[name]({ waitUntil(promise) { done = promise; } });
    await done;
  }
  assert.deepEqual(deleted, ["pm-ios-6"]);
});

test("offline copies are only replaced by good same-site responses", async () => {
  const events = {}, stored = [];
  const self = { addEventListener(name, handler) { events[name] = handler; }, clients: { claim() {} }, skipWaiting() {} };
  const caches = {
    async open() { return { async put(req, res) { stored.push([req.url, res.status]); }, async addAll() {} }; },
    async keys() { return []; },
  };
  const responses = {
    "app.js": { ok: true, status: 200, type: "basic" },
    "style.css": { ok: false, status: 503, type: "basic" },
    "deck.js": { ok: false, status: 404, type: "basic" },
    "https://other.example/x.js": { ok: false, status: 0, type: "opaque" },
  };
  const fetch = async (req) => ({ ...responses[req.url], clone() { return this; } });
  vm.runInNewContext(read("sw.js"), { self, caches, fetch });
  for (const url of Object.keys(responses)) {
    let answer;
    events.fetch({ request: { method: "GET", url }, respondWith(p) { answer = p; } });
    assert.equal((await answer).status, responses[url].status, "the page still gets the network answer");
  }
  await tick();
  assert.deepEqual(stored, [["app.js", 200]]);
});
