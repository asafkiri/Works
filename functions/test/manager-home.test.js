"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const html = require("node:fs").readFileSync(require("node:path").join(__dirname, "../../index.html"), "utf8");

function section(from, to) {
  const i = html.indexOf(from), j = html.indexOf(to, i);
  assert.ok(i >= 0 && j > i, from);
  return html.slice(i, j);
}
const home = section('<div id="consoleHome">','<div id="screen-overview"');
function nodes() {
  const store = new Map();
  return id => {
    if (!store.has(id)) {
      assert.ok(html.includes('id="' + id + '"'), id);
      const classes = new Set();
      store.set(id, {innerHTML:"", textContent:"", classList:{
        toggle(k,v) { if (v) classes.add(k); else classes.delete(k); },
        add:k=>classes.add(k), remove:k=>classes.delete(k), contains:k=>classes.has(k)
      }});
    }
    return store.get(id);
  };
}

test("each manager shortcut opens its own screen and can return home", () => {
  const $ = nodes(), noop = () => {};
  const c = vm.createContext({$, TS:null, window:{scrollTo:noop}, startOfWeek:noop,
    renderConsole:noop, luachGoToday:noop, renderOpeningGrace:noop, renderClosingGrace:noop, renderLuachSettings:noop});
  vm.runInContext(section("const CONSOLE_SCREENS=", "function openTaxSettings()"), c);
  const destinations = src => [...src.matchAll(/onclick="openFolder\('([^']+)'\)"/g)].map(m=>m[1]);
  assert.deepEqual(destinations(section('<nav class="home-shortcuts"', '</nav>')), ["settings","forms","payslips","luach"]);
  assert.deepEqual(destinations(section('<nav class="home-shortcuts home-team"', '</nav>')), ["overview","hakafa","employees"]);
  assert.deepEqual(destinations(section('<nav class="home-main"', '</nav>')), ["schedule","pay"]);
  const screens = destinations(home);
  assert.deepEqual([...screens].sort(), Array.from(vm.runInContext("CONSOLE_SCREENS",c)).sort());
  for(const target of screens){
    c.openFolder(target);
    assert.equal($("consoleHome").classList.contains("hidden"),true);
    for(const id of screens) assert.equal($("screen-"+id).classList.contains("hidden"),id!==target);
    c.backToHome();
    assert.equal($("consoleHome").classList.contains("hidden"),false);
  }
});

test("live attendance, employee notes, pending shifts and credit warnings remain visible when needed", () => {
  const $ = nodes();
  const c = vm.createContext({$, employees:{e:{name:"דוגמה",openShiftId:"s"}},
    shifts:{s:{employeeNote:"הערה",employeeNoteAt:12},p:{employeeId:"e",pendingReview:true}},
    empNotesSeenAt:0, allTakings:{e:{item:{createdAt:10}}},takingsSeen:{},
    currentMonthKey:()=>"2026-12",hakafaLimitInfo:()=>({over:false}),
    esc:s=>s,fmtDate:()=>"",fmtHours:()=>""});
  vm.runInContext([
    section("function renderHomeLiveCount()", "async function approvePendingShift("),
    section("function renderOverviewNoteBadge()", "// 10א."),
    section("function takingsNewCount()", "function renderHakafaConsole()")
  ].join("\n"), c);
  for(const id of ["homeLiveCount","overviewNoteBadge","problemShiftAlerts","hakafaBadge","hakafaFolderSub","mgrNotifCard"]){
    assert.ok(home.includes('id="'+id+'"'));
  }
  c.renderHomeLiveCount(); c.renderOverviewNoteBadge(); c.renderProblemShiftBanners();
  assert.match($("homeLiveCount").innerHTML,/1 במשמרת/);
  assert.match($("overviewNoteBadge").textContent,/1/);
  assert.match($("problemShiftAlerts").innerHTML,/approvePendingShift/);
  c.renderHakafaBadge();
  assert.ok($("hakafaFolderBtn").classList.contains("alert"));
  c.hakafaLimitInfo=()=>({over:true});
  c.renderHakafaBadge();
  assert.ok($("hakafaFolderBtn").classList.contains("over-limit"));
  assert.match($("hakafaFolderSub").textContent,/25%/);
  c.allTakings={}; c.renderHakafaBadge();
  assert.equal($("hakafaFolderSub").textContent,"");
  assert.ok($("hakafaBadge").classList.contains("hidden"));
});

test("upcoming rest times are available at the top of the calendar", () => {
  const $=nodes();
  const c=vm.createContext({$,consoleFolder:"luach",luachReady:()=>true,luachY:2026,luachM:12,
    luachHomeSubText:()=>"כניסת שבת 16:17",esc:s=>s,luachGridHtml:()=>"<grid>",
    luachDayCardHtml:()=>"",luachUpcomingHtml:()=>""});
  vm.runInContext(section("function renderLuach(){", "let luachHomeSubCache="),c);
  c.renderLuach();
  assert.match($("luachBody").innerHTML,/כניסת שבת 16:17.*<grid>/);
});
