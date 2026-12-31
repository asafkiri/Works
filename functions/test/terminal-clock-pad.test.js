"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const html = fs.readFileSync(path.join(__dirname, "../../index.html"), "utf8");

function section(start, end) {
  const a = html.indexOf(start), b = html.indexOf(end, a);
  assert.ok(a >= 0 && b > a, `Missing source section: ${start}`);
  return html.slice(a, b);
}

const HOUR = 3600000;
const SERVER_TIME = { ".sv": "timestamp" };
const plain = value => JSON.parse(JSON.stringify(value));
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); };

function fakeElement() {
  const classes = new Set();
  const el = {
    textContent: "", offsetWidth: 0, value: "", focus() {},
    classList: {
      add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c),
      toggle(c, on) { if (on) classes.add(c); else classes.delete(c); },
    },
    querySelector: () => (el.child ??= fakeElement()),
  };
  return el;
}

// The shop terminal with two employees: דני is in an open shift, נועה is not.
function terminal({ pins = { dani: "1234", noa: "5678" }, closingGrace = 0,
  now = new Date(2026, 10, 30, 14, 0).getTime() } = {}) {
  const elements = {}, dots = [0, 1, 2, 3].map(fakeElement), timers = [];
  const t = { now, writes: [], alerts: [], toasts: [], successes: [], resolved: [], modals: new Set() };
  const context = vm.createContext({
    Date: class extends Date { static now() { return t.now; } }, TS: SERVER_TIME,
    currentRole: "manager", currentView: "terminal", shopLoggingOut: false,
    consoleUnlocked: false, pinConfig: "012345", consolePinLoaded: true, pendingPinTarget: null,
    completeModeChange: () => assert.fail("one clock-in must not switch device mode"),
    overviewEmployeesLoaded: true, overviewShiftsLoaded: true, overviewGraceLoaded: true,
    recurringLoaded: true, oneTimeLoaded: true, clockServerOffset: 0,
    recurring: { m: {employeeId:"noa", daysOfWeek:[1], startTime:"14:00", endTime:"18:00"} },
    oneTime: {},
    employees: {
      dani: { name: "דני", active: true, openShiftId: "s1" },
      noa: { name: "נועה", active: true, openShiftId: null },
    },
    shifts: { s1: { employeeId: "dani", clockIn: now - 5 * HOUR, clockOut: null } },
    secureClockPins: pins,
    $: id => (elements[id] ??= fakeElement()),
    document: { querySelectorAll: () => dots },
    openModal: id => t.modals.add(id), closeModal: id => t.modals.delete(id),
    uiAlert: message => { t.alerts.push(message); }, toast: message => { t.toasts.push(message); },
    vibrate() {}, showClockSuccess: opts => { t.successes.push(plain(opts)); },
    openingGraceMinFor: () => 0, closingGraceMinFor: () => closingGrace,
    ShopNotifications: { resolved: async (id, kind) => { t.resolved.push([id, kind]); } },
    setTimeout: (fn, ms) => timers.push({ fn, ms, live: true }),
    clearTimeout: id => { if (timers[id - 1]) timers[id - 1].live = false; },
  });
  context.window = context;
  // Writes are applied to the local data at once, as the Firebase client does.
  function put(target, value) {
    const parts = target.split("/"), leaf = parts.pop();
    let node = context;
    for (const part of parts) node = node[part] ??= {};
    if (value === null) delete node[leaf];
    else node[leaf] = (function resolve(v) {
      if (v === SERVER_TIME) return t.now;
      if (!v || typeof v !== "object") return v;
      return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null).map(([k, x]) => [k, resolve(x)]));
    })(value);
  }
  let pushed = 0;
  context.db = { ref: (target = "") => ({
    update(updates) {
      t.writes.push({ op: "update", path: target, value: plain(updates) });
      for (const [key, value] of Object.entries(updates)) put(target ? target + "/" + key : key, value);
      return Promise.resolve();
    },
    set(value) { t.writes.push({ op: "set", path: target, value: plain(value) }); put(target, value); return Promise.resolve(); },
    push() { const key = "new" + (++pushed); return { key, ...context.db.ref(target + "/" + key) }; },
  }) };
  vm.runInContext([
    section("function pad(n)", "function fmtDate(ts)"),
    section("function isoDate(d)", "function fmtIsoShort(s)"),
    section("function addDaysDate(", "let weekStart ="),
    section("function fromLocalInput(", "function toast("),
    section("function shiftsForDate(", "function renderSchedWeek("),
    section("function overviewDataReady()", "function startDataListeners()"),
    section("function openPinModal(", "async function setPin()"),
    section("function closingShiftOf(", "function inCurrentMonth("),
    section("// קוד החתמה לפי עובד", "let currentEmpId=null;"),
    section("const MIN_DEDUCT_MS =", "// שעות עבודה נטו במשמרת"),
    section("function onEmployeeTap(empId){", "/* ---------- מסך הצלחה אחרי החתמה (טרמינל) ---------- */"),
  ].join("\n"), context);
  const runTimers = upToMs => { for (const timer of [...timers]) if (timer.live && timer.ms <= upToMs) { timer.live = false; timer.fn(); } };
  return Object.assign(t, {
    context, tap: id => context.onEmployeeTap(id),
    read: expression => vm.runInContext(expression, context),
    padOpen: () => t.modals.has("clockPadModal"),
    approve(pin) { context.$("pinInput").value = pin; return context.submitPin(); },
    title: () => elements.padTitle.textContent, who: () => elements.padWho.textContent, error: () => elements.padErr.textContent,
    dotsOn: () => dots.filter(dot => dot.classList.contains("on")).length,
    // Types the digits, lets the pad check a full code, and waits for the save to be acknowledged.
    async type(digits) { for (const digit of digits) context.keypadPress(digit); runTimers(120); await settle(); },
    runTimers,
  });
}

const exitWrite = { op: "update", path: "", value: { "shifts/s1/clockOut": SERVER_TIME, "employees/dani/openShiftId": null } };

test("ending a shift asks for the employee's code and saves nothing until it is typed in full", async () => {
  const t = terminal();
  t.tap("dani");
  assert.equal(t.padOpen(), true);
  assert.deepEqual([...t.modals], ["clockPadModal"], "no other screen offers to end the shift");
  assert.equal(t.title(), "סיום משמרת");
  assert.equal(t.who(), "דני");
  await t.type("123");
  assert.equal(t.dotsOn(), 3);
  assert.deepEqual(t.writes, []);
  assert.equal(t.context.shifts.s1.clockOut, null);

  await t.type("4");
  assert.deepEqual(t.writes, [exitWrite], "one atomic save closes the shift and frees the employee");
  assert.equal(t.padOpen(), false);
  assert.equal(t.context.shifts.s1.clockOut, t.now);
  assert.equal(t.successes.length, 1);
  assert.equal(t.successes[0].kind, "out");
  assert.equal(t.successes[0].name, "דני");
  assert.equal(t.successes[0].hours, 5);
  assert.deepEqual(t.resolved, [["dani", "out"]]);
});

test("a wrong code leaves the shift open and the employee can try again", async () => {
  const t = terminal();
  t.tap("dani");
  await t.type("9999");
  assert.deepEqual(t.writes, []);
  assert.equal(t.error(), "קוד שגוי, נסה שוב");
  assert.equal(t.padOpen(), true);
  assert.equal(t.dotsOn(), 0);
  assert.equal(t.context.employees.dani.openShiftId, "s1");
  assert.deepEqual(t.successes, []);

  await t.type("1234");
  assert.deepEqual(t.writes, [exitWrite]);
});

test("another employee's code does not end the shift", async () => {
  const t = terminal();
  t.tap("dani");
  await t.type("5678");
  assert.deepEqual(t.writes, []);
  assert.equal(t.error(), "קוד שגוי, נסה שוב");
  assert.equal(t.context.shifts.s1.clockOut, null);
});

test("cancelling the pad leaves the shift open, even after the last digit was typed", async () => {
  const t = terminal();
  t.tap("dani");
  for (const digit of "1234") t.context.keypadPress(digit);
  t.context.closeClockPad();
  t.runTimers(120);
  await settle();
  assert.deepEqual(t.writes, []);
  assert.equal(t.padOpen(), false);
  assert.equal(t.context.shifts.s1.clockOut, null);
  assert.equal(t.read("clockPadEmpId"), null);
  assert.equal(t.read("clockPadKind"), null);
});

test("an employee without a code cannot end the shift on the terminal", async () => {
  const t = terminal({ pins: { noa: "5678" } });
  t.tap("dani");
  assert.equal(t.padOpen(), false);
  assert.equal(t.alerts.length, 1);
  assert.match(t.alerts[0], /דני/);
  assert.match(t.alerts[0], /בלי קוד אי אפשר לסיים את המשמרת/);
  await t.type("0000");
  assert.deepEqual(t.writes, []);
  assert.equal(t.context.shifts.s1.clockOut, null);
});

test("without a connection the terminal offers no pad and saves nothing", async () => {
  const t = terminal();
  t.read("dbConnected=false");
  t.tap("dani");
  assert.equal(t.padOpen(), false);
  assert.match(t.alerts[0], /אין חיבור/);
  assert.deepEqual(t.writes, []);
});

test("starting a shift still asks for the code and opens one shift", async () => {
  const t = terminal();
  t.tap("noa");
  assert.equal(t.title(), "התחלת משמרת");
  assert.equal(t.who(), "נועה");
  await t.type("1234");
  assert.deepEqual(t.writes, [], "דני's code does not start נועה's shift");
  await t.type("5678");
  assert.deepEqual(t.writes, [{ op: "update", path: "", value: {
    "shifts/new1": { employeeId: "noa", clockIn: SERVER_TIME, clockOut: null, autoCloseFlag: false, employeeNote: "", managerFeedback: "", edited: false },
    "employees/noa/openShiftId": "new1",
  } }]);
  assert.equal(t.successes[0].kind, "in");
  assert.deepEqual(t.resolved, [["noa", "in"]]);

  // The same tile now ends that shift, again only with נועה's own code.
  t.tap("noa");
  assert.equal(t.title(), "סיום משמרת");
  await t.type("5678");
  assert.deepEqual(t.writes[1], { op: "update", path: "", value: { "shifts/new1/clockOut": SERVER_TIME, "employees/noa/openShiftId": null } });
});

test("early entry needs the employee code and then the current manager PIN for just this punch", async () => {
  const t = terminal(), c = t.context;
  c.recurring.m.startTime = "17:00";
  t.tap("noa");
  await t.type("9999");
  assert.deepEqual([...t.modals], ["clockPadModal"]);
  await t.type("5678");
  assert.deepEqual([...t.modals], ["pinModal"]);
  assert.equal(c.$("pinTitle").textContent, "כדי להיכנס דרוש קוד מנהל");
  assert.match(c.$("pinDetail").textContent, /נועה.*17:00\n.*16:50/);
  assert.equal(c.$("pinSubmit").textContent, "אישור כניסה");
  assert.deepEqual(t.writes, []);
  c.pinConfig = "098765"; // manager changed the code on another device
  await t.approve("012345");
  assert.equal(c.$("pinInput").value, "");
  assert.ok(c.$("pinErr").classList.contains("show"));
  assert.deepEqual(t.writes, []);
  assert.deepEqual(t.resolved, []);
  assert.deepEqual(t.successes, []);
  t.now += 60000;
  await Promise.all([t.approve("098765"), c.submitPin()]);
  assert.equal(t.writes.length, 1);
  assert.equal(c.shifts.new1.clockIn, t.now);
  assert.deepEqual(t.resolved, [["noa", "in"]]);
  assert.equal(t.modals.size, 0);
  assert.equal(c.pendingPinTarget, null);
  assert.equal(c.$("pinInput").value, "");
  assert.equal(c.currentView, "terminal");
  assert.equal(c.consoleUnlocked, false);
  t.tap("noa");
  await t.type("5678"); // normal clock-out even though the shift hasn't started
  assert.equal(c.shifts.new1.clockOut, t.now);
  t.tap("noa");
  await t.type("5678");
  assert.ok(t.modals.has("pinModal"), "no reusable unlock");
});

test("the 10 minute window includes its first instant and excludes the shift end", async () => {
  const start = new Date(2026, 10, 30, 14).getTime();
  for (const [delta, allowed] of [[-600001,false],[-600000,true],[-1,true],[0,true],[HOUR,true],[4*HOUR,false]]) {
    const t = terminal({now: start + delta});
    t.context.openingGraceMinFor = () => 5;
    t.tap("noa");
    await t.type("5678");
    assert.equal(t.modals.has("pinModal"), !allowed, String(delta));
    assert.equal(t.writes.length, Number(allowed));
    if (allowed) assert.equal(t.context.shifts.new1.clockIn, t.now - 5*60000);
  }
});

test("cancelled, missing and other employees' shifts don't grant entry, and cancel forgets the request", async () => {
  const t = terminal(), c = t.context;
  c.recurring.m.cancelledDates = {"2026-11-30":true};
  c.oneTime.a = {employeeId:"dani",date:"2026-11-30",startTime:"12:00",endTime:"17:00"};
  t.tap("noa");
  await t.type("5678");
  assert.match(c.$("pinDetail").textContent, /אין משמרת/);
  c.closePinModal();
  await t.approve("012345");
  assert.deepEqual(t.writes, []);
  c.recurring = {};
  t.tap("noa");
  await t.type("5678");
  assert.ok(t.modals.has("pinModal"));
  await t.approve("012345");
  assert.equal(t.writes.length, 1);
});

test("one-time replacements, split shifts and midnight use the active or next interval", () => {
  const c = terminal().context;
  c.recurring.m.cancelledDates = {"2026-11-30":true};
  c.oneTime = {
    late:{employeeId:"noa",date:"2026-11-30",startTime:"17:00",endTime:"20:00"},
    early:{employeeId:"noa",date:"2026-11-30",startTime:"08:00",endTime:"11:00"},
    night:{employeeId:"noa",date:"2026-12-01",startTime:"00:05",endTime:"03:00"},
    overnight:{employeeId:"noa",date:"2026-11-29",startTime:"23:00",endTime:"01:00"}
  };
  const reason = time => c.terminalEntryReason("noa", new Date("2026-11-30T"+time).getTime());
  assert.equal(reason("00:45"), "");
  assert.equal(reason("09:00"), "");
  assert.match(reason("11:00"), /17:00/);
  assert.match(reason("14:00"), /16:50/);
  assert.equal(reason("16:50"), "");
  assert.equal(reason("23:55"), "");
});

test("schedule readiness, clock offset, missing PIN and changes during approval cannot bypass the guard", async () => {
  for (const setup of ["recurringLoaded=false", "oneTimeLoaded=false", "consolePinLoaded=false",
    "overviewShiftsLoaded=false", "recurring={}; pinConfig=null"]) {
    const t = terminal();
    t.read(setup);
    t.tap("noa");
    await t.type("5678");
    assert.equal(t.alerts.length, 1, setup);
    assert.deepEqual(t.writes, []);
  }
  for (const change of ["dbConnected=false", "employees.noa.active=false", "currentView='console'",
    "employees.noa.name='אחר'", "shifts.s2={employeeId:'noa', clockIn:1}", "pinConfig=null"]) {
    const t = terminal();
    t.context.clockServerOffset = -11*60000;
    t.tap("noa");
    await t.type("5678");
    assert.ok(t.modals.has("pinModal"));
    t.read(change);
    await t.approve("012345");
    assert.deepEqual(t.writes, [], change);
    assert.equal(t.context.pendingPinTarget, null);
  }
});

test("a tap during a break returns from the break and keeps the shift open", async () => {
  const t = terminal();
  t.context.shifts.s1.breaks = { b1: { start: t.now - 10 * 60000 } };
  t.tap("dani");
  await settle();
  assert.equal(t.padOpen(), false);
  assert.deepEqual(t.writes, [{ op: "set", path: "shifts/s1/breaks/b1/end", value: SERVER_TIME }]);
  assert.equal(t.context.shifts.s1.clockOut, null);
});

test("the exit closes a break that began while the pad was open, and applies the closing-time bonus", async () => {
  const t = terminal({ closingGrace: 10 });
  t.tap("dani");
  t.context.shifts.s1.breaks = { b1: { start: t.now - 60 * 60000 } };
  await t.type("1234");
  assert.deepEqual(t.writes, [{ op: "update", path: "", value: {
    "shifts/s1/clockOut": t.now + 10 * 60000,
    "shifts/s1/closingGraceMin": 10,
    "shifts/s1/breaks/b1/end": SERVER_TIME,
    "employees/dani/openShiftId": null,
  } }]);
  assert.equal(t.successes[0].graceMin, 10);
  assert.equal(Math.round(t.successes[0].hours * 60), 4 * 60 + 10, "five hours, less the hour of break, plus the bonus");
});

test("a shift that was closed elsewhere while the pad was open is not overwritten", async () => {
  for (const pointer of [null, "s1"]) {
    const t = terminal();
    t.tap("dani");
    t.context.shifts.s1.clockOut = t.now - HOUR;
    t.context.employees.dani.openShiftId = pointer;
    await t.type("1234");
    assert.deepEqual(t.writes, []);
    assert.equal(t.context.shifts.s1.clockOut, t.now - HOUR);
    assert.deepEqual(t.successes, []);
    assert.match(t.toasts[0], /דני כבר לא במשמרת/);
  }
});

test("the page has no way to end a shift on the terminal other than the code pad", () => {
  assert.doesNotMatch(html, /noteModal|confirmClockOut|pendingClockOutEmp/, "the code-less confirmation is gone");
  const calls = [...html.matchAll(/(?<![.\w])clockOut\(/g)].map(match => html.slice(html.lastIndexOf("\n", match.index) + 1, html.indexOf("\n", match.index)).trim());
  assert.deepEqual(calls, ["if(kind==='out') clockOut(id);", "function clockOut(empId){"]);
  const verify = section("function verifyClockPin(){", "// איתור משמרת פתוחה קיימת של עובד");
  assert.ok(verify.indexOf("clockPadBuf===String(clockPinOf(clockPadEmpId))") < verify.indexOf("clockOut(id)"), "the exit runs only after the code matched");
});

function overview() {
  const t = terminal({ pins: {}, closingGrace: 10 });
  t.confirmations = [];
  Object.assign(t.context, {
    currentRole: "manager", currentView: "console", consoleFolder: "overview",
    pinConfig: "4321", consoleUnlocked: true, overviewDataReady: () => true,
    openingGraceMinFor: () => 3, fmtTime: String,
    uiConfirm: async message => { t.confirmations.push(message); return true; },
  });
  vm.runInContext(section("// 10א.", "// 10ב."), t.context);
  t.context.renderOpenShifts = () => {};
  return t;
}

test("manager punches use the same time bonuses, break and notifications without the terminal PIN or overlay", async () => {
  const t = overview(), c = t.context;
  c.recurring = {}; // manager can start an unscheduled shift without the terminal approval
  c.shifts.s1.breaks = { b: { start: t.now - HOUR } };
  await c.managerClock("noa");
  await c.managerClock("dani", "s1");
  assert.match(t.confirmations[0], /נועה/);
  assert.match(t.confirmations[1], /דני/);
  assert.equal(t.writes.length, 2);
  assert.equal(c.employees.noa.openShiftId, "new1");
  assert.equal(c.shifts.new1.employeeId, "noa");
  assert.equal(c.shifts.new1.clockIn, t.now - 3 * 60000);
  assert.equal(c.shifts.new1.openingGraceMin, 3);
  assert.deepEqual(t.writes[1], { op: "update", path: "", value: {
    "shifts/s1/clockOut": t.now + 10 * 60000, "shifts/s1/closingGraceMin": 10,
    "shifts/s1/breaks/b/end": SERVER_TIME, "employees/dani/openShiftId": null,
  } });
  assert.deepEqual(t.resolved, [["noa", "in"], ["dani", "out"]]);
  assert.equal(t.padOpen(), false);
  assert.deepEqual(t.successes, []);
});

test("manager punches require confirmation, a connected unlocked manager overview and loaded data", async () => {
  for (const setup of [
    "uiConfirm = async () => false", "currentRole = 'employee'", "currentView = 'terminal'",
    "consoleFolder = null", "consoleUnlocked = false", "dbConnected = false", "overviewDataReady = () => false",
  ]) {
    const t = overview();
    t.read(setup);
    await t.context.managerClock("noa");
    await t.context.managerClock("dani", "s1");
    assert.deepEqual(t.writes, [], setup);
  }
});

test("manager cannot start a duplicate shift, include inactive staff or interrupt paid closing time", async () => {
  const t = overview(), c = t.context;
  await c.managerClock("dani");
  delete c.employees.dani.openShiftId;
  await c.managerClock("dani"); // unlinked open shift
  c.employees.noa.active = false;
  await c.managerClock("noa");
  c.employees.noa.active = true;
  c.shifts.recent = {employeeId: "noa", clockIn: t.now - HOUR, clockOut: t.now + 60000, closingGraceMin: 1};
  await c.managerClock("noa");
  assert.deepEqual(t.writes, []);
});

test("a second manager tap cannot write while a punch is waiting for the server", async () => {
  const t = overview(), c = t.context;
  let acknowledge;
  const ack = new Promise(resolve => { acknowledge = resolve; });
  c.db.ref = () => ({ update: patch => { t.writes.push(patch); return ack; } });
  const pending = c.managerClock("dani", "s1");
  await settle();
  assert.deepEqual(t.toasts, []);
  const second = c.managerClock("dani", "s1");
  await settle();
  acknowledge();
  await Promise.all([pending, second]);
  assert.equal(t.writes.length, 1);
  assert.equal(t.toasts.length, 1);
});

test("confirmation cannot close a replacement shift or authorize a new punch after leaving manager mode", async () => {
  const t = overview(), c = t.context;
  c.uiConfirm = async () => {
    c.shifts.s1.clockOut = t.now - HOUR;
    c.shifts.s2 = { employeeId: "dani", clockIn: t.now - 60000 };
    c.employees.dani.openShiftId = "s2";
    return true;
  };
  await c.managerClock("dani", "s1");
  assert.equal(c.employees.dani.openShiftId, "s2");
  c.uiConfirm = async () => { c.currentRole = "employee"; return true; };
  await c.managerClock("noa");
  assert.deepEqual(t.writes, []);
});
