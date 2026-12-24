#!/usr/bin/env node
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { parse } = require("node-html-parser");
const { PAGE_SEO_ROUTES, SUPPORTED_LANGUAGES, SITE_ORIGIN, publicPathForRoute, readHtmlForPath } = require("../lib/page-renderer");
const { readDictionary } = require("../lib/i18n-renderer");

const resources = ["/about", "/counterparties", "/why-saudi", "/faq", "/ethics", "/mandate-checklist", "/privacy", "/terms"];
const core = ["/", "/services", "/insights", "/fidic-claims-saudi-arabia"];
const dictionary = readDictionary();
const homeSource = fs.readFileSync(path.join(__dirname, "../site/index.html"), "utf8");
assert(homeSource.includes("nav#navbar {"), "fixed navigation must target the header only");
assert(!/\bnav(?:\.scrolled)?\s*\{/.test(homeSource), "generic navigation rules must not pin footer resources");
const arabicContact = parse(readHtmlForPath("/ar/contact"));
for (const option of arabicContact.querySelectorAll('select[name="projectValueBand"] option[value]')) {
  if (!option.getAttribute("value")) continue;
  assert(option.text.includes("مليون دولار أمريكي"), "Arabic monetary bands must specify USD millions");
  assert(!/متر/.test(option.text), "monetary amounts must not be translated as metres");
}
assert(arabicContact.querySelector("h1").text.includes("التكليف الاستشاري"));
assert(!/تناول الولاية|موقف الصراع|تناول انتقائي/.test(arabicContact.text));
const quantumKeys = ["Loss and expense quantum modeling", "Quantum calculation and documentation packaging"];
const physicsTerms = /quantique|cuántic|quantistic|Quanten|حساب الكم|نمذجة الكم/iu;
for (const code of ["ar", "fr", "es", "it", "de"]) {
  for (const key of quantumKeys) {
    assert(dictionary[code][key] && !physicsTerms.test(dictionary[code][key]), `${code}: financial quantum mistranslated`);
  }
  const values = Object.values(dictionary[code]).join("\n");
  assert(!/الطب الشرعي|متخصصي الكم|spécialistes quantiques|especialistas cuánticos|specialisti quantistici|Quantenspezialisten/.test(values), `${code}: advisory terminology regression`);
  assert(!/concurrence|concorrenza/.test(dictionary[code]["Concurrency evaluation"]), `${code}: concurrent delays must not mean competition`);
}
const servicesSource = fs.readFileSync(path.join(__dirname, "../site/services.html"), "utf8");
assert(!/content:\s*["']&(?:rarr|larr);/.test(servicesSource), "CSS must use Unicode escapes, not HTML entities");
assert(servicesSource.includes('content: "\\2192"') && servicesSource.includes('content: "\\2190"'), "directional service markers required");
assert(servicesSource.includes("padding-inline-start: 1.5rem") && servicesSource.includes("inset-inline-start: 0"), "service markers must respect RTL");

const titles = new Set();
for (const { code } of SUPPORTED_LANGUAGES) {
  const pages = new Map();
  for (const { path: route } of PAGE_SEO_ROUTES) {
    const urlPath = publicPathForRoute(route, code);
    const document = parse(readHtmlForPath(urlPath));
    const title = document.querySelector("title").text.trim();
    assert(title && !titles.has(title), urlPath + ": missing or duplicate page title");
    titles.add(title);
    if (urlPath === "/it/privacy") assert.equal(title, "Informativa sulla privacy | Strata Saudi");
    if (!core.includes(route)) {
      const nav = document.querySelectorAll('[data-site-shell="nav"] nav');
      assert.equal(nav.length, 1, urlPath + ": missing or duplicated server navigation");
      for (const target of ["/", "/services", "/counterparties", "/why-saudi", "/insights", "/contact"]) {
        const local = publicPathForRoute(target, code);
        const anchor = nav[0].querySelector(`a[href="${local}"]`);
        assert(anchor?.text.trim(), urlPath + ": missing localized navigation link to " + local);
        assert.equal(anchor.getAttribute("aria-current"), target === route ? "page" : undefined);
      }
    }
    const links = document.querySelectorAll("a[href]").flatMap((anchor) => {
      const url = new URL(anchor.getAttribute("href"), SITE_ORIGIN + urlPath);
      return url.origin === SITE_ORIGIN ? [url.pathname] : [];
    });
    pages.set(urlPath, links);
    if (core.includes(route)) {
      const nav = document.querySelectorAll("nav.footer-resources");
      assert.equal(nav.length, 1, `${urlPath}: exactly one visible resource navigation`);
      for (const target of resources) {
        assert(nav[0].querySelector(`a[href="${publicPathForRoute(target, code)}"]`), `${urlPath}: missing ${target}`);
      }
      const label = code === "en" ? "Resources" : dictionary[code].Resources;
      assert.equal(nav[0].getAttribute("aria-label"), label);
    }
    if (["/about", "/ethics"].includes(route)) {
      assert(!/Paperclip|OpenCode|Codex|Claude Code|premium adapters|GTM|RevOps/i.test(document.text), `${urlPath}: internal operations copy leaked`);
      assert.equal(document.querySelectorAll("article.card").length, route === "/about" ? 2 : 4, `${urlPath}: card layout changed`);
      if (route === "/about") assert.equal(document.querySelectorAll("article.metric").length, 3);
    }
  }
  for (const start of pages.keys()) {
    const reachable = new Set([start]);
    const queue = [start];
    while (queue.length) {
      for (const target of pages.get(queue.shift()) || []) {
        if (pages.has(target) && !reachable.has(target)) {
          reachable.add(target);
          queue.push(target);
        }
      }
    }
    assert.equal(reachable.size, pages.size, start + ": other pages must be reachable without JavaScript");
  }
}

const source = fs.readFileSync(path.join(__dirname, "../assets/i18n-dictionary.js"), "utf8");
assert(!/Paperclip|OpenCode|Codex|Claude Code|premium adapters|browser governance|agent controls/.test(source), "retired internal translations remain public");
console.log("Public navigation: all 78 pages reach their entire language section without scripts; localized links and client-facing copy PASS");
