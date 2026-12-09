"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const html = fs.readFileSync(path.join(__dirname, "../../index.html"), "utf8");

function section(from, to) {
  const a = html.indexOf(from), b = html.indexOf(to, a);
  assert.ok(a >= 0 && b > a, from);
  return html.slice(a, b);
}

function harness() {
  class Today extends Date {
    constructor(...args) { super(...(args.length ? args : [2026, 11, 9, 12])); }
  }
  const nodes = {};
  const $ = id => nodes[id] ||= {
    innerHTML: "", textContent: "", classList: { toggle(key, value) { this[key] = value; } },
    setAttribute(k, v) { this[k] = v; }, getAttribute(k) { return this[k]; }
  };
  const actions = [];
  const c = vm.createContext({
    Date: Today, $, luachDayStripHtml: () => "", luachWeekLateWarning: () => "",
    employees: { a: {name:"עובד א"}, b: {name:"עובדת ב"}, c: {name:"לא פעיל",active:false} },
    recurring: {
      r: {employeeId:"a",daysOfWeek:[3],startTime:"08:00",endTime:"16:05"},
      inactive: {employeeId:"c",daysOfWeek:[3],startTime:"07:00",endTime:"11:00"}
    },
    oneTime: { o: {employeeId:"b",date:"2026-12-09",startTime:"06:00",endTime:"12:00"} },
    openModal: id => actions.push(id), closeModal() {},
    openEditOnetime: id => actions.push("once/"+id),
    openEditRecurring: id => actions.push("series/"+id),
    editOccurrence: date => actions.push("single/"+date),
    db: {ref: key => ({remove: async () => {actions.push(key);}})}, toast() {}
  });
  const lines = html.split("\n");
  vm.runInContext([
    ...["const HEB_MONTHS=", "const HE_DAYS_SHORT ", "const HE_DAYS_LONG ", "function pad(n)",
        "function isoDate(d)", "function parseIso(s)", "function fmtIsoShort(s)"]
      .map(start => lines.find(line => line.startsWith(start))),
    section("function esc(str){", "function tickClock()"),
    section("function startOfWeek(d){", "const LUACH_PLACE_KEY="),
    section("let wkActCtx=", "async function wkActCancelDay()")
  ].join("\n"), c);
  c.renderSchedWeek();
  const click = (node, code) => {
    const action = [...$(node).innerHTML.matchAll(/onclick="([^"]+)"/g)].find(m => m[1].includes(code));
    assert.ok(action, code);
    vm.runInContext(action[1], c);
  };
  return {c, $, actions, click};
}

test("weekly rows are sorted, show exact time and shift type, and open the right edit actions", () => {
  const { $, actions, click } = harness();
  const body = $("weekBody").innerHTML;
  assert.match(body, /aria-current="date"/);
  assert.doesNotMatch(body, /לא פעיל/);
  assert.match(body, /06:00–12:00[\s\S]*חד־פעמית[\s\S]*08:00–16:05[\s\S]*קבועה/);
  click("weekBody", "openWeekShiftAction('once'");
  click("wkActButtons", "wkActEditOnce");
  click("weekBody", "openWeekShiftAction('recurring'");
  click("wkActButtons", "renderWkActButtons('edit')");
  click("wkActButtons", "wkActEditOccurrence");
  click("wkActButtons", "wkActEditSeries");
  assert.deepEqual(actions, ["weekShiftActionModal","once/o","weekShiftActionModal","single/2026-12-09","series/r"]);
});

test("weekly totals start collapsed, update on navigation and can be hidden again", () => {
  const {c, $, click} = harness();
  assert.match(html, /aria-expanded="false" aria-controls="weekSummary" onclick="toggleWeekSummary\(this\)"/);
  assert.match(html, /class="wk-sum hidden" id="weekSummary"/);
  const button = $("toggle");
  c.toggleWeekSummary(button);
  assert.equal(button["aria-expanded"],"true");
  assert.equal($("weekSummary").classList.hidden,false);
  assert.match($("weekSummary").innerHTML, />14\.1</);
  click("weekBody","toggleWeekPast");
  assert.equal(($("weekBody").innerHTML.match(/class="wk-day /g)||[]).length,7);
  c.weekNext();
  assert.match($("weekSummary").innerHTML, />8\.1</);
  assert.equal($("weekSummary").classList.hidden,false);
  c.weekThis();
  c.toggleWeekSummary(button);
  assert.equal(button["aria-expanded"],"false");
  assert.equal($("weekSummary").classList.hidden,true);
});

test("cancelled shifts can be restored, replacements cannot, and neither original counts toward totals", () => {
  const {c, $, actions, click} = harness();
  c.recurring.r.cancelledDates = {"2026-12-09":true};
  c.renderSchedWeek();
  assert.match($("weekBody").innerHTML, /בוטלה/);
  assert.match($("weekSummary").innerHTML, />6</);
  click("weekBody","restoreWeekCancelled");
  assert.deepEqual(actions, ["recurringShifts/r/cancelledDates/2026-12-09"]);
  c.oneTime.o.employeeId = "a";
  c.renderSchedWeek();
  assert.match($("weekBody").innerHTML, /הוחלפה/);
  assert.doesNotMatch($("weekBody").innerHTML, /restoreWeekCancelled/);
  assert.match($("weekSummary").innerHTML, />6</);
});
