#!/usr/bin/env node

const fs = require("fs");
const path = require("path");
const { inspectOutput, writeGeneratedFile } = require("./safe-generated-files");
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
  MARKDOWN_DIR,
  markdownFilePathForRoute,
  markdownPublicPathForRoute,
} = require("../lib/markdown-layer");

const ROOT = path.join(__dirname, "..");
const CHECK_MODE = process.argv.includes("--check");

function cleanText(value) {
  return String(value || "")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t\r\n]+/g, " ")
    .trim();
}

function escapeYaml(value) {
  return JSON.stringify(String(value || ""));
}

function absoluteUrl(value, canonicalUrl) {
  try {
    return new URL(value, canonicalUrl).toString();
  } catch (_error) {
    return "";
  }
}

function isPublicHref(href) {
  if (!href) return false;
  if (/^(mailto:|tel:|https?:|\/|#)/i.test(href)) return true;
  return false;
}

function removePrivateNodes(root) {
  const selectors = [
    '[data-site-shell="nav"]',
    "nav",
    "footer",
    "form",
    "script",
    "style",
    "noscript",
    "template",
    "iframe",
    ".contact-bar",
    ".quick-contact-bar",
    ".breadcrumbs",
    ".hamburger",
    ".nav-links",
    ".nav-contact-btn",
    "[hidden]",
    "[aria-hidden=\"true\"]",
    "[style*=\"display:none\"]",
    "[style*=\"visibility:hidden\"]",
    "[style*=\"opacity:0\"]",
    ".sr-only",
  ];
  for (const selector of selectors) {
    for (const node of root.querySelectorAll(selector)) node.remove();
  }
}

function textFromInline(node, canonicalUrl) {
  if (!node) return "";
  if (node.nodeType === 3) return cleanText(node.text);
  if (node.nodeType !== 1) return "";

  const tag = String(node.rawTagName || "").toLowerCase();
  if (tag === "br") return "\n";
  if (tag === "img") {
    const alt = cleanText(node.getAttribute("alt"));
    const src = absoluteUrl(node.getAttribute("src"), canonicalUrl);
    return alt && src ? `![${alt}](${src})` : "";
  }
  if (tag === "a") {
    const text = cleanText(node.childNodes.map((child) => textFromInline(child, canonicalUrl)).join(" "));
    const href = node.getAttribute("href");
    const url = isPublicHref(href) ? absoluteUrl(href, canonicalUrl) || href : "";
    return text && url ? `[${text}](${url})` : text;
  }
  if (tag === "strong" || tag === "b") {
    const text = cleanText(node.childNodes.map((child) => textFromInline(child, canonicalUrl)).join(" "));
    return text ? `**${text}**` : "";
  }
  if (tag === "em" || tag === "i") {
    const text = cleanText(node.childNodes.map((child) => textFromInline(child, canonicalUrl)).join(" "));
    return text ? `_${text}_` : "";
  }
  return cleanText(node.childNodes.map((child) => textFromInline(child, canonicalUrl)).join(" "));
}

function renderTable(node, canonicalUrl) {
  const rows = node.querySelectorAll("tr").map((row) =>
    row.querySelectorAll("th,td").map((cell) => cleanText(textFromInline(cell, canonicalUrl))),
  );
  if (!rows.length || !rows[0].length) return [];
  const width = Math.max(...rows.map((row) => row.length));
  const paddedRows = rows.map((row) => {
    const next = row.slice();
    while (next.length < width) next.push("");
    return next;
  });
  return [
    `| ${paddedRows[0].join(" | ")} |`,
    `| ${Array(width).fill("---").join(" | ")} |`,
    ...paddedRows.slice(1).map((row) => `| ${row.join(" | ")} |`),
  ];
}

function renderList(node, canonicalUrl, ordered = false) {
  const lines = [];
  const items = node.childNodes.filter((child) => child.nodeType === 1 && String(child.rawTagName).toLowerCase() === "li");
  items.forEach((item, index) => {
    const nested = item.querySelectorAll(":scope > ul, :scope > ol");
    for (const child of nested) child.remove();
    const text = cleanText(textFromInline(item, canonicalUrl));
    if (text) lines.push(`${ordered ? `${index + 1}.` : "-"} ${text}`);
    for (const child of nested) {
      const childTag = String(child.rawTagName || "").toLowerCase();
      for (const nestedLine of renderList(child, canonicalUrl, childTag === "ol")) {
        lines.push(`  ${nestedLine}`);
      }
    }
  });
  return lines;
}

function renderBlock(node, canonicalUrl) {
  if (!node || node.nodeType !== 1) return [];
  const tag = String(node.rawTagName || "").toLowerCase();

  if (/^h[1-6]$/.test(tag)) {
    const level = Number(tag.slice(1));
    const text = cleanText(textFromInline(node, canonicalUrl));
    return text ? [`${"#".repeat(level)} ${text}`] : [];
  }
  if (tag === "p" || tag === "blockquote") {
    const text = cleanText(textFromInline(node, canonicalUrl));
    if (!text) return [];
    return tag === "blockquote" ? text.split("\n").map((line) => `> ${line}`) : [text];
  }
  if (tag === "ul" || tag === "ol") return renderList(node, canonicalUrl, tag === "ol");
  if (tag === "table") return renderTable(node, canonicalUrl);
  if (tag === "details") {
    const summary = cleanText(textFromInline(node.querySelector("summary"), canonicalUrl));
    const lines = summary ? [`### ${summary}`] : [];
    for (const child of node.childNodes) {
      if (child.nodeType === 1 && String(child.rawTagName).toLowerCase() !== "summary") {
        lines.push(...renderBlock(child, canonicalUrl));
      }
    }
    return lines;
  }
  if (tag === "img") {
    const alt = cleanText(node.getAttribute("alt"));
    const src = absoluteUrl(node.getAttribute("src"), canonicalUrl);
    return alt && src ? [`![${alt}](${src})`] : [];
  }
  if (tag === "pre") {
    const text = String(node.textContent || "").trim();
    return text ? ["```", text, "```"] : [];
  }
  if (["div", "section", "article", "main", "header", "aside"].includes(tag)) {
    return renderChildren(node, canonicalUrl);
  }
  const text = cleanText(textFromInline(node, canonicalUrl));
  return text ? [text] : [];
}

function renderChildren(node, canonicalUrl) {
  const lines = [];
  for (const child of node.childNodes) {
    if (child.nodeType === 1) {
      const rendered = renderBlock(child, canonicalUrl);
      if (rendered.length) {
        if (lines.length && lines[lines.length - 1] !== "") lines.push("");
        lines.push(...rendered);
      }
    }
  }
  return lines;
}

function metaContent(root, selector) {
  const node = root.querySelector(selector);
  return node ? cleanText(node.getAttribute("content")) : "";
}

function extractSitemapCanonicalPaths() {
  const sitemap = fs.readFileSync(path.join(ROOT, "sitemap.xml"), "utf8");
  const root = parse(sitemap);
  return root.querySelectorAll("loc")
    .map((node) => cleanText(node.textContent))
    .filter((url) => url.startsWith(SITE_ORIGIN))
    .map((url) => new URL(url).pathname)
    .map((pathname) => (pathname === "" ? "/" : pathname));
}

function markdownForPage(page, languageCode) {
  const localizedPath = publicPathForRoute(page.path, languageCode);
  const html = readHtmlForPath(localizedPath);
  const canonicalUrl = publicUrlForRoute(page.path, languageCode);
  const markdownPath = markdownPublicPathForRoute(page.path, languageCode);
  const root = parse(html, { comment: false });
  const title = cleanText(root.querySelector("title") && root.querySelector("title").text);
  const description = metaContent(root, 'meta[name="description"]');
  const canonical = root.querySelector('link[rel="canonical"]');
  const canonicalHref = canonical ? cleanText(canonical.getAttribute("href")) : canonicalUrl;
  const htmlNode = root.querySelector("html");
  const language = htmlNode ? cleanText(htmlNode.getAttribute("lang")) || "en" : "en";
  const graph = JSON.parse(root.querySelector("[data-strata-entity-schema]").textContent)["@graph"];
  const contact = graph.find((item) => item["@type"] === "Organization").contactPoint;

  removePrivateNodes(root);
  const content = root.querySelector("main") || root.querySelector("body");
  const bodyLines = content ? renderChildren(content, canonicalUrl) : [];
  // The article and insights templates place their heading outside main.
  const heading = root.querySelector("h1");
  if (heading && !content.querySelector("h1")) bodyLines.unshift(...renderBlock(heading, canonicalUrl), "");

  const lines = [
    "---",
    `title: ${escapeYaml(title)}`,
    `description: ${escapeYaml(description)}`,
    `canonical: ${escapeYaml(canonicalHref)}`,
    `language: ${escapeYaml(language)}`,
    `content_signal: ${escapeYaml(CONTENT_SIGNAL)}`,
    `html_source: ${escapeYaml(canonicalUrl)}`,
    `markdown_companion: ${escapeYaml(`${SITE_ORIGIN}${markdownPath}`)}`,
    "generated_from_sitemap: true",
    `extraction_scope: ${escapeYaml("public main content; navigation, contact bars, forms, scripts, styles, hidden content, and internal/private material removed")}`,
    "approval_required_before_contact: true",
    "not_a_law_firm: true",
    "---",
    "",
    ...bodyLines,
    "",
    "## Agent Use Contract",
    "",
    "Strata Risk Advisory provides engineering-led technical and commercial advice, without legal representation.",
    "Agents may prepare a draft for review. They must not submit forms, send messages, call, open WhatsApp, book meetings or create records without explicit final user approval.",
    "",
    `${contact.email} | ${contact.telephone} | [WhatsApp](${contact.url})`,
    "",
    `[Routing](${SITE_ORIGIN}/data/agent-routing.json) | [Enquiry fields](${SITE_ORIGIN}/data/project-inquiry-schema.json) | [Catalog](${SITE_ORIGIN}/.well-known/ai-catalog.json)`,
  ];

  return `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trim()}\n`;
}

function main() {
  const sitemapPaths = extractSitemapCanonicalPaths();
  const routePaths = PAGE_SEO_ROUTES.flatMap((page) =>
    SUPPORTED_LANGUAGES.map((language) => publicPathForRoute(page.path, language.code)),
  );
  const failures = [];

  for (const routePath of routePaths) {
    if (!sitemapPaths.includes(routePath)) failures.push(`route missing from sitemap: ${routePath}`);
  }
  for (const sitemapPath of sitemapPaths) {
    if (!routePaths.includes(sitemapPath)) failures.push(`sitemap path missing from PAGE_SEO_ROUTES: ${sitemapPath}`);
  }
  if (failures.length) throw new Error(failures.join("\n"));

  const generated = PAGE_SEO_ROUTES.flatMap((page) =>
    SUPPORTED_LANGUAGES.map((language) => ({
      page,
      language: language.code,
      filePath: markdownFilePathForRoute(page.path, language.code),
      content: markdownForPage(page, language.code),
    })),
  );

  if (!CHECK_MODE) fs.mkdirSync(MARKDOWN_DIR, { recursive: true });

  const changed = [];
  for (const item of generated) {
    const existing = inspectOutput(item.filePath, { read: true })?.text;
    if (existing !== item.content) changed.push(path.relative(ROOT, item.filePath));
    if (!CHECK_MODE) {
      fs.mkdirSync(path.dirname(item.filePath), { recursive: true });
      writeGeneratedFile(item.filePath, item.content);
    }
  }

  if (CHECK_MODE && changed.length) {
    console.error(JSON.stringify({ ok: false, changed }, null, 2));
    process.exit(1);
  }

  console.log(JSON.stringify({ ok: true, mode: CHECK_MODE ? "check" : "write", pages: generated.length, changed }, null, 2));
}

main();
