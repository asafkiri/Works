"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const html = require("node:fs").readFileSync(require("node:path").join(__dirname, "../../index.html"), "utf8");

function section(start, end) {
  const a = html.indexOf(start), b = html.indexOf(end, a);
  assert.ok(a >= 0 && b > a, start);
  return html.slice(a, b);
}
const source = section("function showView(name){", "/* ---------- ניווט תיקיות בקונסולה") +
  section("function openPinModal(", "async function setPin()");

function device(mode, overrides = {}) {
  const storage = new Map([["deviceMode", mode]]), nodes = new Map(), modals = new Set();
  function $(id) {
    if (!nodes.has(id)) {
      const classes = new Set();
      nodes.set(id, { value: "", focus() {}, classList: {
        add: k => classes.add(k), remove: k => classes.delete(k), contains: k => classes.has(k),
        toggle: (k, on) => on ? classes.add(k) : classes.delete(k),
      } });
    }
    return nodes.get(id);
  }
  const c = vm.createContext({
    $, window: {}, currentRole: "manager", currentView: "console", consoleFolder: null,
    consoleUnlocked: false, pinConfig: "0123", consolePinLoaded: true, pendingPinTarget: null,
    shopLoggingOut: false, localStorage: {
      getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value),
    },
    applyConsoleNav() {}, renderActive() {}, toast() {}, setTimeout() {},
    openModal: id => modals.add(id), closeModal: id => modals.delete(id), ...overrides,
  });
  vm.runInContext(source, c);
  c.applyDeviceMode();
  c.enter = pin => { $("pinInput").value = pin; c.submitPin(); };
  c.state = () => [c.getDeviceMode(), c.currentView, modals.has("pinModal")];
  return c;
}

test("saved modes boot directly, but switching in either direction needs a fresh PIN", () => {
  const c = device("manager");
  assert.deepEqual(c.state(), ["manager", "console", false]);
  for (const [from, view, to, next] of [
    ["manager", "console", "shop", "terminal"], ["shop", "terminal", "manager", "console"],
  ]) {
    c.openDeviceModal();
    c.chooseDevice(to);
    assert.deepEqual(c.state(), [from, view, true]);
    c.enter("123");
    assert.deepEqual(c.state(), [from, view, true]);
    assert.ok(c.$("pinErr").classList.contains("show"));
    c.enter("0123");
    assert.deepEqual(c.state(), [to, next, false]);
    assert.equal(c.consoleUnlocked, to === "manager");
  }
});

test("same mode is a no-op and cancel discards the pending destination", () => {
  for (const mode of ["shop", "manager"]) {
    const c = device(mode), original = c.state();
    c.openDeviceModal();
    c.chooseDevice(mode);
    assert.deepEqual(c.state(), original);
    c.openDeviceModal();
    c.chooseDevice(mode === "manager" ? "shop" : "manager");
    c.closePinModal();
    assert.equal(c.pendingPinTarget, null);
    c.enter("0123");
    assert.deepEqual(c.state(), original);
  }
});

test("shop boot clears stale unlock and an unloaded PIN is not the same as no PIN", () => {
  const c = device("shop", {consoleUnlocked: true, consolePinLoaded: false, pinConfig: null});
  assert.deepEqual(c.state(), ["shop", "terminal", false]);
  assert.equal(c.consoleUnlocked, false);
  c.chooseDevice("manager");
  c.showView("console");
  assert.deepEqual(c.state(), ["shop", "terminal", false]);
  c.consolePinLoaded = true;
  c.chooseDevice("manager");
  assert.deepEqual(c.state(), ["manager", "console", false]);
  c.chooseDevice("shop");
  assert.deepEqual(c.state(), ["shop", "terminal", false]);
});

test("changing tabs requires a PIN both ways without persisting a device choice", () => {
  const c = device(null);
  for (const target of ["terminal", "console"]) {
    const before = c.currentView;
    c.showView(target);
    assert.deepEqual(c.state(), [null, before, true]);
    c.enter("0123");
    assert.deepEqual(c.state(), [null, target, false]);
  }
});
