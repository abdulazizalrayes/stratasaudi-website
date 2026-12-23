#!/usr/bin/env node
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const source = fs.readFileSync(path.join(__dirname, "../assets/strata-analytics.js"), "utf8");
function store() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) || null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
}
function load(sessionStorage = store(), localStorage = store(), measurementId = "G-TEST", route = "/services", referrer = "") {
  const listeners = {};
  const scripts = [];
  const window = {
    STRATA_RUNTIME_CONFIG: { gaMeasurementId: measurementId },
    location: new URL(route, "https://www.stratasaudi.com"),
    sessionStorage, localStorage, crypto: webcrypto,
  };
  const document = {
    title: "Strata services", referrer,
    querySelector: () => scripts[0] || null,
    createElement: () => ({ dataset: {} }),
    head: { appendChild: (script) => scripts.push(script) },
    body: { getAttribute: () => "services" },
    addEventListener: (name, handler) => {
      (listeners[name] ||= []).push(handler);
    },
  };
  const context = vm.createContext({ window, document, URL, URLSearchParams, Uint32Array });
  vm.runInContext(source, context);
  const events = () => window.dataLayer.filter((entry) => entry[0] === "event");
  return { window, context, events, scripts, listeners };
}

const session = store();
const local = store();
const first = load(session, local);
assert.equal(first.events().filter((e) => e[1] === "page_view").length, 1);
assert.equal(first.events().filter((e) => e[1] === "page_view_custom").length, 0);
assert.equal(first.window.dataLayer.find((e) => e[0] === "config")[2].send_page_view, false);
assert.equal(Object.hasOwn(first.events()[0][2], "session_id"), false);
assert.match(first.window.StrataTracking.attribution().session_id, /^st_/);

vm.runInContext(source, first.context);
assert.equal(first.events().length, 1, "duplicate script must not duplicate pageviews");
assert.equal(first.scripts.length, 1);
assert.equal(first.listeners.click.length, 1);
assert.equal(load(session, local).events().length, 1, "revisit must count a new document view");

const link = {
  textContent: "WhatsApp",
  getAttribute: (name) => name === "href" ? "https://wa.me/966500067865?text=private-prefill" : null,
  hasAttribute: () => false,
};
first.listeners.click[0]({ target: { closest: () => link } });
assert.deepEqual(Array.from(first.events(), (e) => e[1]), ["page_view", "whatsapp_click"]);
assert.equal(JSON.stringify(first.events()).includes("private-prefill"), false);
assert.equal(first.events().some((e) => Object.hasOwn(e[2], "session_id")), false);

first.window.StrataTracking.queuePendingEvent("form_submit_success", { status: "success" });
const next = load(session, local);
assert.deepEqual(Array.from(next.events(), (e) => e[1]), ["page_view", "form_submit_success"]);
assert.equal(load(session, local).events().length, 1, "pending events flush once");
assert.equal(load(store(), store(), "").events().length, 0);
const qa = load(store(), store(), "G-TEST", "/contact?strata_qa=1");
assert.equal(qa.scripts.length, 0);
assert.equal(qa.window.StrataTracking, undefined);
const blocked = {getItem() {throw Error();}, setItem() {throw Error();}, removeItem() {throw Error();}};
const restricted = load(blocked, blocked);
assert.equal(restricted.window.StrataTracking.attribution().session_id, "");
assert.equal(restricted.window.StrataTracking.queuePendingEvent("form_submit_success", {}), false);
const oldStorage = store();
oldStorage.setItem("strata_first_touch", JSON.stringify({
  source:"expired", captured_at:"2000-01-01T00:00:00.000Z", landing_page:"https://www.stratasaudi.com/?private-detail"
}));
const safe = load(store(), oldStorage, "G-TEST",
  "/ar/contact?utm_campaign=readiness&utm_source=x%40example.com&utm_term=private-detail&unsolicited=private-detail#private-detail",
  "https://example.com/private-detail?q=private-detail");
for (const item of safe.window.dataLayer) {
  if (item[0] === "get") item[3](item[2] === "client_id" ? "123.456" : 1712345678);
}
const gaConfig = safe.window.dataLayer.find(e => e[0] === "config")[2];
assert.equal(gaConfig.campaign_name, "readiness");
assert.equal(gaConfig.campaign_source, undefined);
const touch = safe.window.StrataTracking.attribution();
assert.equal(touch.ga_client_id, "123.456");
assert.equal(touch.ga_session_id, 1712345678);
assert.equal(touch.first_touch.campaign, "readiness");
assert.equal(touch.first_touch.source, "example.com");
assert.equal(touch.first_touch.referrer, "https://example.com");
assert.equal(touch.first_touch.landing_page, "https://www.stratasaudi.com/ar/contact");
assert(!/private-detail|expired|x@example/.test(JSON.stringify([touch, safe.window.dataLayer, oldStorage.getItem("strata_first_touch")])));
const button = {getAttribute: key => key === "type" ? "submit" : "", hasAttribute: () => true};
safe.listeners.click[0]({ target: { closest: () => button } });
assert.equal(safe.events().length, 1);
console.log("Browser analytics: pageviews, native sessions, duplicate loading, revisits, WhatsApp privacy, pending events PASS");

// Execute the actual inline form handling against a local mock. No external transport.
const template = fs.readFileSync(path.join(__dirname, "../site/contact.html"), "utf8");
const script = template.split("<script>").find(part => part.includes('getElementById("contactForm")')).split("</script>")[0];
async function submitScenario(lang, result, { quota = false, internal = false } = {}) {
  const storage = store();
  const originalWrite = storage.setItem;
  if (quota) storage.setItem = (key, value) => {
    if (key === "strata_pending_events") throw Error("quota");
    originalWrite(key, value);
  };
  const base = (lang === "ar" ? "/ar" : "");
  const search = internal ? "?strata_qa=1" : "?utm_campaign=readiness&private-detail=secret";
  const browser = load(storage, store(), "G-TEST", base + "/contact" + search);
  const location = browser.window.location;
  browser.window.location = {
    origin: location.origin, pathname: location.pathname, search: location.search, href: location.href,
  };
  let submitted;
  const submit = {disabled:false};
  const status = {dataset:{}};
  const form = {
    querySelectorAll: () => [], querySelector: () => submit,
    addEventListener: (name, cb) => { form[name] = cb; },
  };
  browser.context.document.documentElement = {lang};
  browser.context.document.getElementById = id => id === "contactForm" ? form : status;
  browser.context.FormData = class {
    entries() { return Object.entries({name:"private-detail", conflictCheckAcknowledged:"true"}); }
  };
  browser.context.fetch = async (path, options) => {
    assert.equal(path, "/api/contact");
    assert.equal(submitted, undefined);
    submitted = JSON.parse(options.body);
    return {ok:result.ok, json:async () => result};
  };
  vm.runInContext(script, browser.context);
  await form.submit({preventDefault() {}});
  assert.equal(submitted.pageUrl,"https://www.stratasaudi.com" + base + "/contact");
  assert.equal(submitted.conflictCheckAcknowledged, true);
  if (!result.ok) {
    assert.equal(submit.disabled, false);
    assert.equal(status.dataset.variant,"error");
    assert.equal(browser.events().at(-1)[1], "form_submit_error");
    return;
  }
  const confirmation = base + "/thank-you" + (internal ? "?strata_qa=1" : "");
  assert.equal(browser.window.location.href, confirmation);
  const next = load(storage, store(), "G-TEST", confirmation);
  if (internal) {
    assert.equal(browser.scripts.length + next.scripts.length, 0);
    return;
  }
  const events = [...browser.events(), ...next.events(), ...load(storage).events()];
  assert(!JSON.stringify(events).includes("private-detail"));
  const success = events.filter(entry => entry[1] === "form_submit_success");
  assert.equal(success.length, result.trackSubmission === true ? 1 : 0);
  if (success.length) assert.equal(success[0][2].form_page, submitted.pageUrl);
  if (quota) assert.equal(browser.events().at(-1)[1],"form_submit_success");
}
(async () => {
  for (const lang of ["en","ar"]) {
    await submitScenario(lang, {ok:true,trackSubmission:true});
    await submitScenario(lang, {ok:true,trackSubmission:true}, {quota:true});
    await submitScenario(lang, {ok:true,trackSubmission:false});
    await submitScenario(lang, {ok:true,trackSubmission:false}, {internal:true});
    await submitScenario(lang, {ok:false});
  }
  console.log("10 English and Arabic contact script journeys passed offline.");
})().catch(error => { console.error(error); process.exitCode = 1; });
