#!/usr/bin/env node

const fs = require("fs");
const path = require("path");
const { parse } = require("node-html-parser");
const {
  PAGE_SEO_ROUTES,
  SITE_ORIGIN,
  SUPPORTED_LANGUAGES,
  publicUrlForRoute,
  readHtmlForPath,
} = require("../lib/page-renderer");

const ROOT = path.join(__dirname, "..");
const failures = [];
const APPROVED_PHONE = "+966500067865";
const APPROVED_WHATSAPP_PATH =
  "wa.me/966500067865?text=Hello%20Strata%20Risk%20Advisory.%20I%20am%20contacting%20you%20through%20the%20Strata%20Saudi%20website%20regarding%20an%20enquiry.";

function expect(condition, message) {
  if (!condition) failures.push(message);
}

function countMatches(pattern, value) {
  return [...String(value || "").matchAll(pattern)].length;
}

function checkStructuredData(html, page, language, canonical) {
  const root = parse(html);
  const scripts = root.querySelectorAll('script[type="application/ld+json"]');
  expect(scripts.length === 1, `${canonical}: expected a single JSON-LD graph`);
  const graph = JSON.parse(scripts[0].textContent)["@graph"];
  const nodesOfType = (type) => graph.filter((node) => node["@type"] === type);
  const current = graph.find((node) => node["@id"] === `${canonical}#webpage`);
  expect(current?.url === canonical && current.inLanguage === language, `${canonical}: wrong page URL or language`);
  expect(current?.description === root.querySelector('meta[name="description"]').getAttribute("content"), `${canonical}: page description mismatch`);
  expect(nodesOfType("Organization").length === 1, `${canonical}: duplicate or missing company`);
  expect(new Set(graph.map((node) => node["@id"])).size === graph.length, `${canonical}: duplicate identifier`);
  expect(!/NEOM|Qiddiya|ROSHN|HowTo|SpeakableSpecification/i.test(scripts[0].textContent), `${canonical}: unsupported markup`);
  if (current?.breadcrumb) {
    const trail = current.breadcrumb.itemListElement;
    const expected = ["/", ...(page.path === "/fidic-claims-saudi-arabia" ? ["/insights"] : []), page.path];
    expect(trail.length === expected.length && trail.every((item, index) =>
      item.item === publicUrlForRoute(expected[index], language) && item.position === index + 1 && item.name
    ), `${canonical}: breadcrumb mismatch`);
  }
  expect(nodesOfType("FAQPage").length === Number(page.path === "/faq"), `${canonical}: misplaced FAQ`);
  if (page.path === "/faq") {
    const cards = root.querySelectorAll("main article.card");
    const pairs = current.mainEntity;
    expect(cards.length > 0 && cards.length === pairs.length && cards.every((card, index) =>
      card.querySelector("h2").text.trim() === pairs[index].name &&
      card.querySelector("p").text.trim() === pairs[index].acceptedAnswer.text
    ), `${canonical}: FAQ does not match the translated cards`);
  }
  if (page.path === "/fidic-claims-saudi-arabia") {
    const article = nodesOfType("Article")[0];
    expect(article?.url === canonical && article.mainEntityOfPage === canonical &&
      article["@id"] === `${canonical}#article` && article.inLanguage === language &&
      article.headline === root.querySelector("h1").text.trim() &&
      article.isPartOf["@id"] === `${publicUrlForRoute("/insights", language)}#webpage`,
    `${canonical}: article identity mismatch`);
    expect(article.dateModified === page.articleModified && page.articleModified === "2026-12-21",
      `${canonical}: FIDIC article revision date mismatch`);
    expect(!/\b20\b/.test(article.description), `${canonical}: stale clause number`);
  }
  if (page.path === "/insights") {
    expect(current.mainEntity.itemListElement[0].url === publicUrlForRoute("/fidic-claims-saudi-arabia", language),
      `${canonical}: localized article missing from collection`);
  }
  if (page.path === "/" || page.path === "/services") {
    const catalog = nodesOfType("Service")[0];
    const headings = root.querySelectorAll(page.path === "/" ? "#services .service-card h3" : ".service-content h2");
    const offers = catalog.hasOfferCatalog.itemListElement;
    expect(catalog.url === publicUrlForRoute("/services", language) && offers.length === 5 &&
      offers.length === headings.length && offers.every((offer, index) => offer.itemOffered.name === headings[index].text.trim()),
    `${canonical}: service catalog differs from the page`);
  }
}

for (const page of PAGE_SEO_ROUTES) {
  for (const language of SUPPORTED_LANGUAGES) {
    const route = publicUrlForRoute(page.path, language.code).replace(SITE_ORIGIN, "");
    const html = readHtmlForPath(route);
    const expectedCanonical = publicUrlForRoute(page.path, language.code);

    expect(!!html, `${route}: rendered HTML missing`);
    checkStructuredData(html, page, language.code, expectedCanonical);
    expect(html.includes(`<link rel="canonical" href="${expectedCanonical}">`), `${route}: canonical mismatch`);
    expect(html.includes(`lang="${language.code}"`), `${route}: html lang missing`);
    expect(html.includes(`dir="${language.dir}"`), `${route}: html dir missing`);
    expect(!html.includes("https://stratasaudi.com"), `${route}: bare domain remains`);
    expect(countMatches(/rel="alternate"\s+hreflang="/g, html) === SUPPORTED_LANGUAGES.length + 1, `${route}: hreflang count mismatch`);
    expect(html.includes('<meta property="og:title"'), `${route}: Open Graph title missing`);
    expect(html.includes('<meta property="og:description"'), `${route}: Open Graph description missing`);
    expect(html.includes('<meta property="og:image" content="https://www.stratasaudi.com/og-image.png?v=20261221">'), `${route}: Open Graph image missing`);
    for (const asset of ["favicon.svg", "favicon.png", "apple-touch-icon.png", "manifest.json"]) {
      const version = asset === "manifest.json" ? "20261224-4" : "20261221";
      expect(html.split(`href="/${asset}?v=${version}"`).length === 2, route + ": missing or duplicate " + asset);
    }
    expect(html.includes('<meta name="twitter:card" content="summary_large_image">'), `${route}: Twitter card missing`);
    expect(html.includes('<meta name="twitter:title"'), `${route}: Twitter title missing`);
    expect(html.includes('<meta name="twitter:description"'), `${route}: Twitter description missing`);

    for (const alternateLanguage of SUPPORTED_LANGUAGES) {
      expect(
        html.includes(
          `hreflang="${alternateLanguage.hreflang}" href="${publicUrlForRoute(page.path, alternateLanguage.code)}"`,
        ),
        `${route}: missing ${alternateLanguage.code} alternate`,
      );
    }
    expect(!html.includes('content="noindex, follow"'), `${route}: indexable localized page is noindex`);
    expect(
      html.includes(`hreflang="x-default" href="${publicUrlForRoute(page.path, "en")}"`),
      `${route}: missing x-default alternate`,
    );
  }
}

const sitemap = fs.readFileSync(path.join(ROOT, "sitemap.xml"), "utf8");
const imageSitemap = fs.readFileSync(path.join(ROOT, "image-sitemap.xml"), "utf8");
const thankYouHtml = readHtmlForPath("/thank-you");
const homeHtml = readHtmlForPath("/");
const robots = fs.readFileSync(path.join(ROOT, "robots.txt"), "utf8");
const llms = fs.readFileSync(path.join(ROOT, "llms.txt"), "utf8");
const indexNowKey = fs.readFileSync(path.join(ROOT, "0957b4b1b950a90f9ac51a5a737203ec.txt"), "utf8").trim();
const indexNowScript = fs.readFileSync(path.join(ROOT, "scripts", "submit-indexnow.js"), "utf8");
const vercelConfig = fs.readFileSync(path.join(ROOT, "vercel.json"), "utf8");
const siteFiles = fs.readdirSync(path.join(ROOT, "site")).filter((file) => file.endsWith(".html"));
const siteSources = siteFiles.map((file) => ({
  file,
  html: fs.readFileSync(path.join(ROOT, "site", file), "utf8"),
}));
const siteHtml = siteSources
  .map(({ html }) => html)
  .join("\n");
const sharedShell = fs.readFileSync(path.join(ROOT, "assets", "site.js"), "utf8");
const runtimeConfig = fs.readFileSync(path.join(ROOT, "api", "runtime-config.js"), "utf8");

expect(sitemap.includes('xmlns:xhtml="http://www.w3.org/1999/xhtml"'), "sitemap: xhtml namespace missing");
expect(!sitemap.includes(".html"), "sitemap: .html URL remains");
expect(!sitemap.includes("https://stratasaudi.com"), "sitemap: bare domain remains");
expect(!sitemap.includes("?lang="), "sitemap: language query URL remains");
expect(!sitemap.includes("/thank-you"), "sitemap: thank-you should not be indexable");
expect(
  countMatches(/<loc>/g, sitemap) === PAGE_SEO_ROUTES.length * SUPPORTED_LANGUAGES.length,
  "sitemap: URL count mismatch",
);
const sitemapDates = new Map();
for (const entry of parse(sitemap).querySelectorAll("url")) {
  const loc = entry.querySelector("loc")?.text;
  const dates = entry.querySelectorAll("lastmod");
  expect(dates.length === 1, `sitemap: ${loc} must have one lastmod`);
  sitemapDates.set(loc, dates[0]?.text);
}
for (const page of PAGE_SEO_ROUTES) {
  for (const language of SUPPORTED_LANGUAGES) {
    const loc = publicUrlForRoute(page.path, language.code);
    expect(sitemapDates.has(loc), `sitemap: ${loc} URL missing`);
    expect(sitemapDates.get(loc) === page.lastmod, `sitemap: ${loc} expected lastmod ${page.lastmod}`);
  }
}
expect(!imageSitemap.includes(".html"), "image sitemap: .html URL remains");
expect(!imageSitemap.includes("https://stratasaudi.com"), "image sitemap: bare domain remains");
expect(imageSitemap.includes(`${SITE_ORIGIN}/og-image.png`), "image sitemap: canonical image URL missing");
expect(thankYouHtml.includes('content="noindex, nofollow"'), "thank-you: noindex missing");
expect(robots.includes("ai-input=yes"), "robots: ai-input=yes missing");
expect(!robots.includes("ai-input=no"), "robots: stale ai-input=no remains");
expect(llms.includes("Strata Risk Advisory"), "llms: Strata Risk Advisory missing");
expect(llms.includes("not a law firm"), "llms: law-firm disambiguation missing");
expect(llms.includes("https://www.stratasaudi.com/"), "llms: canonical website missing");
expect(indexNowScript.includes(`DEFAULT_KEY = "${indexNowKey}"`), "IndexNow: submission key differs from hosted key");
expect(vercelConfig.includes(`/${indexNowKey}.txt`), "IndexNow: Vercel route for hosted key missing");
expect(!siteHtml.includes("+966XXXXXXXXX"), "site source: literal X phone placeholder remains");
expect(!siteHtml.includes("966XXXXXXXXX"), "site source: literal WhatsApp placeholder remains");
expect(!siteHtml.includes("tel:+966500000000"), "site source: generic phone placeholder remains");
expect(!siteHtml.includes("wa.me/966500000000"), "site source: generic WhatsApp placeholder remains");
expect(!siteHtml.includes("data-contact-placeholder"), "site source: phone/WhatsApp placeholder contact links remain");
expect(siteHtml.includes(`tel:${APPROVED_PHONE}`), "site source: approved phone link missing");
expect(siteHtml.includes(APPROVED_WHATSAPP_PATH), "site source: source-identifying WhatsApp link missing");
expect(sharedShell.includes(`tel:' + escapeHtml(contactPhone)`), "shared shell: phone link missing");
expect(sharedShell.includes("data-contact-channel=\"whatsapp\""), "shared shell: WhatsApp link missing");
expect(runtimeConfig.includes(APPROVED_PHONE), "runtime config: approved phone missing");
expect(runtimeConfig.includes(APPROVED_WHATSAPP_PATH), "runtime config: source-identifying WhatsApp link missing");
for (const { file, html } of siteSources) {
  const usesSharedFooter = html.includes('data-site-shell="footer"');
  expect(
    usesSharedFooter || html.includes(`tel:${APPROVED_PHONE}`),
    `${file}: neither shared contact footer nor approved phone link is present`,
  );
  expect(
    usesSharedFooter || html.includes(APPROVED_WHATSAPP_PATH),
    `${file}: neither shared contact footer nor source-identifying WhatsApp link is present`,
  );
}
expect(homeHtml.includes('"@type": "Person"'), "schema: Person entity missing");
expect(homeHtml.includes('"@id": "https://www.stratasaudi.com/#abdulaziz-alrayes"'), "schema: founder @id missing");
expect(homeHtml.includes('"sameAs"') && homeHtml.includes("https://www.linkedin.com/company/stratasaudi"), "schema: company LinkedIn sameAs missing");
expect(homeHtml.includes('"hasOfferCatalog"'), "schema: service catalog missing");
expect(homeHtml.includes('"telephone": "+966500067865"'), "schema: approved telephone missing");
expect(homeHtml.includes(APPROVED_WHATSAPP_PATH), "schema: source-identifying WhatsApp URL missing");
expect(!homeHtml.includes("en_SA"), "og:locale: en_SA remains");
expect(homeHtml.includes('<meta property="og:locale" content="en_US">'), "og:locale: en_US missing");

if (failures.length) {
  console.error(
    JSON.stringify(
      {
        ok: false,
        failures,
      },
      null,
      2,
    ),
  );
  process.exit(1);
}

console.log(
  JSON.stringify(
      {
        ok: true,
        pagesChecked: PAGE_SEO_ROUTES.length,
        languagesChecked: SUPPORTED_LANGUAGES.map((language) => language.code),
        sitemapUrls: PAGE_SEO_ROUTES.length * SUPPORTED_LANGUAGES.length,
      },
    null,
    2,
  ),
);
