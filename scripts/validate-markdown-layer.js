#!/usr/bin/env node

const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { parse } = require("node-html-parser");

const {
  PAGE_SEO_ROUTES,
  SITE_ORIGIN,
  SUPPORTED_LANGUAGES,
  publicPathForRoute,
  publicUrlForRoute,
  readHtmlForPath,
} = require("../lib/page-renderer");
const {
  CONTENT_SIGNAL,
  canonicalPathForMarkdownPath,
  markdownFilePathForRoute,
  markdownPublicPathForRoute,
  parseAcceptHeader,
  wantsMarkdown,
} = require("../lib/markdown-layer");
const pageHandler = require("../api/page");

const ROOT = path.join(__dirname, "..");

function read(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), "utf8");
}

function json(relativePath) {
  return JSON.parse(read(relativePath));
}

function responseHarness() {
  const headers = {};
  let body = "";
  return {
    res: {
      statusCode: 200,
      setHeader(key, value) {
        headers[key.toLowerCase()] = value;
      },
      end(value = "") {
        body += String(value);
      },
    },
    headers,
    get body() {
      return body;
    },
  };
}

async function callPage(url, accept, method = "GET") {
  const harness = responseHarness();
  const headers = {};
  if (accept !== undefined) headers.accept = accept;
  await pageHandler({ url, method, headers }, harness.res);
  return { statusCode: harness.res.statusCode, headers: harness.headers, body: harness.body };
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function sitemapPaths() {
  const sitemap = read("sitemap.xml");
  return [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)]
    .map((match) => new URL(match[1]).pathname || "/")
    .map((pathname) => (pathname === "" ? "/" : pathname));
}

function validateJsonAndMetadata() {
  const jsonFiles = [
    "data/company.json",
    "data/services.json",
    "data/capabilities.json",
    "data/service-areas.json",
    "data/project-inquiry-schema.json",
    "data/agent-routing.json",
    "openapi.json",
    ".well-known/agent-card.json",
    ".well-known/ai-catalog.json",
    ".well-known/mcp.json",
    ".well-known/mcp/server-card.json",
    ".well-known/mcp/server-cards.json",
    ".well-known/agent-skills/index.json",
  ];
  jsonFiles.forEach(json);

  for (const page of PAGE_SEO_ROUTES) {
    for (const language of SUPPORTED_LANGUAGES) {
      const label = `${language.code}:${page.path}`;
      const markdown = fs.readFileSync(markdownFilePathForRoute(page.path, language.code), "utf8");
      assert(markdown.includes(`canonical: "${publicUrlForRoute(page.path, language.code)}"`), `${label}: canonical metadata missing`);
      assert(!markdown.match(/^canonical: .*\.html/m), `${label}: .html canonical regression`);
      assert(markdown.includes(`language: "${language.code}"`), `${label}: language metadata missing`);
      assert(markdown.includes(`content_signal: "${CONTENT_SIGNAL}"`), `${page.path}: Content-Signal metadata missing`);
      assert(markdown.includes("generated_from_sitemap: true"), `${page.path}: sitemap provenance missing`);
      assert(markdown.includes("approval_required_before_contact: true"), `${page.path}: approval metadata missing`);
      assert(markdown.includes("not_a_law_firm: true"), `${page.path}: legal-boundary metadata missing`);
      const html = parse(readHtmlForPath(publicPathForRoute(page.path, language.code)));
      const heading = html.querySelector("h1").text.trim().replace(/\s+/g, " ");
      const headings = markdown.split("\n").filter((line) => line.startsWith("# "));
      assert.deepStrictEqual(headings, [`# ${heading}`], `${label}: missing or duplicate localized H1`);
      assert(markdown.indexOf(headings[0]) < markdown.indexOf("## Agent Use Contract"), `${label}: page copy must come first`);
      assert(markdown.includes(`html_source: "${publicUrlForRoute(page.path, language.code)}"`), `${label}: source provenance missing`);
      assert(markdown.includes(`markdown_companion: "${SITE_ORIGIN}${markdownPublicPathForRoute(page.path, language.code)}"`), `${label}: wrong sidecar`);
      assert(markdown.includes("/.well-known/ai-catalog.json"), `${label}: missing catalog`);
      assert(markdown.includes("/data/project-inquiry-schema.json"), `${label}: missing enquiry fields`);
      assert(markdown.includes("must not submit forms"), `${page.path}: no-submission rule missing`);
      assert(markdown.includes("https://www.stratasaudi.com/data/agent-routing.json"), `${page.path}: agent routing resource missing`);
      assert(!/Public JSON-LD|"@context"|NEOM|Clause 20/i.test(markdown), `${label}: embedded schema or unsupported claim`);
      assert(!markdown.includes("First Name"), `${page.path}: form field leaked into Markdown`);
      assert(!markdown.includes("Last Name"), `${page.path}: form field leaked into Markdown`);
      assert(!markdown.includes("+966XXXXXXXXX"), `${page.path}: phone placeholder leaked into Markdown`);
      assert(!markdown.includes("Email advisory@stratasaudi.com"), `${page.path}: contact bar leaked into Markdown`);
      assert(markdown.includes("+966500067865"), `${page.path}: approved telephone missing`);
      assert(
        markdown.includes("Strata%20Saudi%20website%20regarding%20an%20enquiry."),
        `${page.path}: approved source-identifying WhatsApp message missing`,
      );
      assert(!markdown.includes("Home /"), `${page.path}: breadcrumb chrome leaked into Markdown`);
    }
  }
}

function validateSitemapCoverage() {
  const fromSitemap = sitemapPaths();
  const fromRoutes = PAGE_SEO_ROUTES.flatMap((page) =>
    SUPPORTED_LANGUAGES.map((language) => publicPathForRoute(page.path, language.code)),
  );
  assert.deepStrictEqual(fromSitemap, fromRoutes, "sitemap routes must match PAGE_SEO_ROUTES order and coverage");
  for (const page of PAGE_SEO_ROUTES) {
    for (const language of SUPPORTED_LANGUAGES) {
      assert(
        fs.existsSync(markdownFilePathForRoute(page.path, language.code)),
        `${language.code}:${page.path}: Markdown sidecar missing`,
      );
    }
  }
  assert.strictEqual(canonicalPathForMarkdownPath("/index.md"), "/");
  assert.strictEqual(canonicalPathForMarkdownPath("/services.md"), "/services");
  assert.strictEqual(canonicalPathForMarkdownPath("/fr/services.md"), "/services");
  assert.strictEqual(canonicalPathForMarkdownPath("/ar/index.md"), "/");
  assert.strictEqual(canonicalPathForMarkdownPath("/thank-you.md"), null);
}

function validateAcceptParsing() {
  assert.strictEqual(parseAcceptHeader("text/markdown;q=0,text/html;q=1")[0].type, "text/html");
  assert.strictEqual(wantsMarkdown({ headers: { accept: "text/markdown;q=0,text/html;q=1" } }), false);
  assert.strictEqual(wantsMarkdown({ headers: { accept: "text/html;q=0.1,text/markdown;q=0.9" } }), true);
  assert.strictEqual(wantsMarkdown({ headers: { accept: "text/html, text/markdown;q=0.5" } }), false);
  assert.strictEqual(wantsMarkdown({ headers: { accept: "text/html;q=0.8,text/markdown;q=0.8" } }), false);
  assert.strictEqual(wantsMarkdown({ headers: { accept: "text/html;q=0,text/*;q=0.8" } }), true);
  assert.strictEqual(wantsMarkdown({ headers: { accept: "text/*" } }), false);
  assert.strictEqual(wantsMarkdown({ headers: { accept: "*/*" } }), false);
  assert.strictEqual(wantsMarkdown({ headers: { accept: "text/markdown;q=0,*/*;q=1" } }), false);
  assert.strictEqual(wantsMarkdown({ headers: { accept: "text/markdown;q=invalid,text/html;q=0.5" } }), false);
  assert.strictEqual(wantsMarkdown({ headers: {} }), false);
}

async function validateWorkerBehavior() {
  const alternateLink = `<${SITE_ORIGIN}/services.md>; rel="alternate"; type="text/markdown"`;
  const markdown = await callPage("/services", "text/markdown");
  assert.strictEqual(markdown.headers["content-type"], "text/markdown; charset=utf-8");
  assert.strictEqual(markdown.headers.vary, "Accept");
  assert.strictEqual(markdown.headers["content-language"], "en");
  assert.strictEqual(markdown.headers["content-signal"], CONTENT_SIGNAL);
  assert.strictEqual(markdown.headers["x-content-type-options"], "nosniff");
  assert.strictEqual(markdown.headers["x-frame-options"], "DENY");
  assert(markdown.headers["content-security-policy"].includes("frame-ancestors 'none'"));
  assert(markdown.headers["cache-control"].includes("s-maxage=3600"));
  assert.strictEqual(markdown.headers["content-location"], `${SITE_ORIGIN}/services.md`);
  assert.strictEqual(markdown.headers.link, `<${SITE_ORIGIN}/services>; rel="canonical"`);
  assert(markdown.body.startsWith("---\n"), "negotiated Markdown body should use generated sidecar");

  const html = await callPage("/services", "text/html");
  assert.strictEqual(html.headers["content-type"], "text/html; charset=utf-8");
  assert.strictEqual(html.headers.vary, "Accept");
  assert.strictEqual(html.headers["content-language"], "en");
  assert.strictEqual(html.headers["content-signal"], CONTENT_SIGNAL);
  assert(html.headers.link.includes(alternateLink));
  assert(html.headers.link.includes('</.well-known/ai-catalog.json>; rel="ai-catalog"; type="application/json"'));
  assert.strictEqual(html.headers["x-frame-options"], "DENY");
  assert.strictEqual(html.headers["referrer-policy"], "strict-origin-when-cross-origin");
  assert(html.headers["cache-control"].includes("stale-while-revalidate=86400"));
  assert.strictEqual(html.body, readHtmlForPath("/services"), "explicit HTML body must remain byte-identical");

  const strongerHtml = await callPage("/services", "text/html;q=0.9,text/markdown;q=0.4");
  assert.strictEqual(strongerHtml.headers["content-type"], "text/html; charset=utf-8");

  const strongerMarkdown = await callPage("/services", "text/html;q=0.4,text/markdown;q=0.9");
  assert.strictEqual(strongerMarkdown.headers["content-type"], "text/markdown; charset=utf-8");

  const equalExplicit = await callPage("/services", "text/html;q=0.8,text/markdown;q=0.8");
  assert.strictEqual(equalExplicit.headers["content-type"], "text/html; charset=utf-8");

  const qZero = await callPage("/services", "text/markdown;q=0,text/html;q=1");
  assert.strictEqual(qZero.headers["content-type"], "text/html; charset=utf-8");
  assert(qZero.body.includes("<!DOCTYPE html>") || qZero.body.includes("<html"), "q=0 response should fall back to HTML");

  const wildcardMarkdown = await callPage("/services", "text/html;q=0,text/*;q=0.8");
  assert.strictEqual(wildcardMarkdown.headers["content-type"], "text/markdown; charset=utf-8");

  const textWildcard = await callPage("/services", "text/*");
  assert.strictEqual(textWildcard.headers["content-type"], "text/html; charset=utf-8");

  const allWildcard = await callPage("/services", "*/*");
  assert.strictEqual(allWildcard.headers["content-type"], "text/html; charset=utf-8");

  const missingAccept = await callPage("/services", undefined);
  assert.strictEqual(missingAccept.headers["content-type"], "text/html; charset=utf-8");

  const invalidQuality = await callPage("/services", "text/markdown;q=invalid,text/html;q=0.5");
  assert.strictEqual(invalidQuality.headers["content-type"], "text/html; charset=utf-8");

  const direct = await callPage("/services.md", "text/html");
  assert.strictEqual(direct.headers["content-type"], "text/markdown; charset=utf-8");
  assert.strictEqual(direct.headers["x-robots-tag"], "noindex, follow");
  assert.strictEqual(direct.headers["content-location"], `${SITE_ORIGIN}/services.md`);
  assert.strictEqual(direct.headers["content-signal"], CONTENT_SIGNAL);

  const htmlHead = await callPage("/services", "text/html", "HEAD");
  assert.strictEqual(htmlHead.body, "");
  assert(htmlHead.headers.link.includes(alternateLink));
  assert(htmlHead.headers.link.includes('</.well-known/ai-catalog.json>; rel="ai-catalog"; type="application/json"'));
  assert.strictEqual(htmlHead.headers.vary, "Accept");
  assert.strictEqual(htmlHead.headers["content-signal"], CONTENT_SIGNAL);

  const markdownHead = await callPage("/services", "text/markdown", "HEAD");
  assert.strictEqual(markdownHead.body, "");
  assert.strictEqual(markdownHead.headers["content-type"], "text/markdown; charset=utf-8");
  assert.strictEqual(markdownHead.headers.link, `<${SITE_ORIGIN}/services>; rel="canonical"`);

  const sidecarHead = await callPage("/services.md", "text/html", "HEAD");
  assert.strictEqual(sidecarHead.body, "");
  assert.strictEqual(sidecarHead.headers["x-robots-tag"], "noindex, follow");

  const nonIndexable = await callPage("/thank-you", "text/markdown");
  assert.strictEqual(nonIndexable.headers["content-type"], "text/html; charset=utf-8");

  for (const language of SUPPORTED_LANGUAGES.filter((item) => item.code !== "en")) {
    const localizedPath = publicPathForRoute("/services", language.code);
    const localizedMarkdownPath = markdownPublicPathForRoute("/services", language.code);
    const localizedHtml = await callPage(localizedPath, "text/html");
    const localizedMarkdown = await callPage(localizedPath, "text/markdown");
    const localizedSidecar = await callPage(localizedMarkdownPath, "text/html");
    const legacyQuery = await callPage(`/services?lang=${language.code}`, "text/html");

    assert.strictEqual(localizedHtml.headers["content-type"], "text/html; charset=utf-8");
    assert.strictEqual(localizedHtml.headers["content-language"], language.code);
    assert.strictEqual(localizedHtml.headers["x-robots-tag"], undefined);
    assert(localizedHtml.body.includes(`lang="${language.code}"`));
    assert(localizedHtml.body.includes(`<link rel="canonical" href="${publicUrlForRoute("/services", language.code)}">`));
    assert.strictEqual(localizedMarkdown.headers["content-type"], "text/markdown; charset=utf-8");
    assert.strictEqual(localizedMarkdown.headers["content-language"], language.code);
    assert.strictEqual(localizedSidecar.headers["content-type"], "text/markdown; charset=utf-8");
    assert.strictEqual(localizedSidecar.headers["x-robots-tag"], "noindex, follow");
    assert.strictEqual(legacyQuery.statusCode, 308);
    assert.strictEqual(legacyQuery.headers.location, localizedPath);
  }

  const invalidLanguageQuery = await callPage("/services?lang=invalid", "text/html");
  assert.strictEqual(invalidLanguageQuery.headers["x-robots-tag"], undefined);
  assert.strictEqual(invalidLanguageQuery.headers["content-language"], "en");

  const trackingQuery = await callPage("/services?utm_source=agent", "text/markdown");
  assert.strictEqual(trackingQuery.headers["content-type"], "text/markdown; charset=utf-8");

  for (const page of PAGE_SEO_ROUTES) {
    for (const language of SUPPORTED_LANGUAGES) {
      const localizedPath = publicPathForRoute(page.path, language.code);
      const expectedAlternate = `<${SITE_ORIGIN}${markdownPublicPathForRoute(page.path, language.code)}>; rel="alternate"; type="text/markdown"`;
      const pageHtml = await callPage(localizedPath, "text/html");
      const pageHead = await callPage(localizedPath, "text/html", "HEAD");
      assert(pageHtml.headers.link.includes(expectedAlternate), `${language.code}:${page.path}: HTML alternate Link missing`);
      assert(pageHead.headers.link.includes(expectedAlternate), `${language.code}:${page.path}: HEAD alternate Link missing`);
      assert.strictEqual(pageHtml.body, readHtmlForPath(localizedPath), `${language.code}:${page.path}: HTML response body changed`);
      assert.strictEqual(pageHead.body, "", `${language.code}:${page.path}: HEAD response returned a body`);
    }
  }

  const contactHtml = await callPage("/contact", "text/html");
  assert(contactHtml.body.includes('<form id="contactForm" method="post" action="/api/contact">'), "contact form changed");
  assert(contactHtml.body.includes('<script src="/assets/strata-analytics.js?v=20261223" defer></script>'), "analytics loader changed");
  assert(contactHtml.body.includes('<script src="/assets/site.js?v=20261224-4" defer></script>'), "site behavior loader changed");
}

function validateHtmlHashBaseline() {
  const baselinePath = path.join(ROOT, "tests", "fixtures", "html-body-baseline.json");
  assert(fs.existsSync(baselinePath), "mandatory HTML body baseline is missing");
  const baseline = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
  for (const page of PAGE_SEO_ROUTES) {
    assert(baseline.routes[page.path], `${page.path}: HTML body baseline entry missing`);
    const html = readHtmlForPath(page.path);
    const body = parse(html).querySelector("body").toString();
    assert.strictEqual(sha256(body), baseline.routes[page.path].sha256, `${page.path}: visible HTML body changed`);
  }
  return { routes: PAGE_SEO_ROUTES.length };
}

function validateDiscoveryDocs() {
  const llms = read("llms.txt");
  const full = read("llms-full.txt");
  const vercel = json("vercel.json");
  const openapi = json("openapi.json");

  assert(llms.includes("Accept: text/markdown"), "llms.txt: Markdown negotiation instructions missing");
  assert(llms.includes("/.well-known/ai-catalog.json"), "llms.txt: ARD catalog pointer missing");
  assert(full.includes("/services.md"), "llms-full.txt: direct Markdown sidecar guidance missing");
  assert(JSON.stringify(openapi).includes("text/markdown"), "openapi.json: Markdown media type missing");
  assert(JSON.stringify(vercel).includes("markdown/**/*.md"), "vercel.json: Markdown includeFiles missing");
  assert(JSON.stringify(vercel).includes("/(.+)\\\\.md"), "vercel.json: direct .md route missing");
  assert.deepStrictEqual(vercel.regions, ["bom1"], "vercel.json: Saudi-near runtime region must be Mumbai");
  assert(JSON.stringify(vercel).includes("public-resource.js?resource=$1"), "vercel.json: observable public-resource route missing");

  const robots = read("robots.txt");
  for (const nonstandardDirective of ["LLMs:", "LLMs-Full:", "Agent-Card:", "MCP:", "OpenAPI:"]) {
    assert(!robots.includes(nonstandardDirective), `robots.txt: nonstandard ${nonstandardDirective} directive remains`);
  }
  for (const trainingBot of ["GPTBot", "Google-Extended", "CCBot", "anthropic-ai", "Bytespider", "ClaudeBot", "KimiBot", "meta-externalagent"]) {
    assert(
      robots.includes(`User-agent: ${trainingBot}\nDisallow: /`),
      `robots.txt: ${trainingBot} must be excluded from training/bulk-corpus crawling`,
    );
  }
  for (const retrievalBot of ["OAI-SearchBot", "ChatGPT-User", "Claude-SearchBot", "Claude-User", "PerplexityBot", "Googlebot", "bingbot", "Kimi-SearchBot", "Kimi-User", "meta-webindexer", "meta-externalfetcher", "facebookexternalhit"]) {
    assert(
      robots.includes(`User-agent: ${retrievalBot}\nAllow: /`),
      `robots.txt: ${retrievalBot} must remain available for search or user-initiated retrieval`,
    );
    const group = robots.split(`User-agent: ${retrievalBot}\n`)[1].split("User-agent:")[0];
    const defaultGroup = robots.split("User-agent: *\n")[1].split("User-agent:")[0];
    for (const rule of defaultGroup.split("\n").filter((line) => line.startsWith("Disallow:"))) {
      assert(group.split("\n").includes(rule), `${retrievalBot}: missing private-path exclusion ${rule}`);
    }
  }
}

async function main() {
  execFileSync(process.execPath, [path.join(ROOT, "scripts", "generate-markdown-companions.js"), "--check"], {
    cwd: ROOT,
    stdio: "pipe",
  });
  validateJsonAndMetadata();
  validateSitemapCoverage();
  validateAcceptParsing();
  await validateWorkerBehavior();
  const hashCheck = validateHtmlHashBaseline();
  validateDiscoveryDocs();

  console.log(JSON.stringify({
    ok: true,
    pages: PAGE_SEO_ROUTES.length,
    markdownFiles: PAGE_SEO_ROUTES.length * SUPPORTED_LANGUAGES.length,
    languagesChecked: SUPPORTED_LANGUAGES.map((language) => language.code),
    htmlHashBaseline: `${hashCheck.routes} routes unchanged`,
    acceptCasesChecked: 11,
    headAndAlternateLinksChecked: PAGE_SEO_ROUTES.length,
    contentSignal: CONTENT_SIGNAL,
  }, null, 2));
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
