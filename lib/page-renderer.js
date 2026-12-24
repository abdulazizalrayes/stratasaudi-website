const fs = require("fs");
const path = require("path");

const { parse } = require("node-html-parser");
const { renderLocalizedHtml, translateText } = require("./i18n-renderer");
const { metadataForRoute } = require("./page-metadata");

const SITE_DIR = path.join(__dirname, "..", "site");
const SITE_ORIGIN = "https://www.stratasaudi.com";
const SHARE_IMAGE = `${SITE_ORIGIN}/og-image.png?v=20261221`;
const SITE_ORIGIN_PATTERN = "https:\\/\\/www\\.stratasaudi\\.com";

const SUPPORTED_LANGUAGES = [
  { code: "en", hreflang: "en", dir: "ltr" },
  { code: "ar", hreflang: "ar", dir: "rtl" },
  { code: "fr", hreflang: "fr", dir: "ltr" },
  { code: "es", hreflang: "es", dir: "ltr" },
  { code: "it", hreflang: "it", dir: "ltr" },
  { code: "de", hreflang: "de", dir: "ltr" },
];

const OG_LOCALES = {
  en: "en_US",
  ar: "ar_SA",
  fr: "fr_FR",
  es: "es_ES",
  it: "it_IT",
  de: "de_DE",
};

const PAGE_SEO_ROUTES = [
  { path: "/", file: "index.html", lastmod: "2026-12-23", changefreq: "weekly", priority: "1.0" },
  { path: "/about", file: "about.html", lastmod: "2026-12-24", changefreq: "monthly", priority: "0.8" },
  { path: "/services", file: "services.html", lastmod: "2026-12-23", changefreq: "weekly", priority: "0.9" },
  { path: "/counterparties", file: "counterparties.html", lastmod: "2026-12-24", changefreq: "monthly", priority: "0.8" },
  { path: "/why-saudi", file: "why-saudi.html", lastmod: "2026-12-24", changefreq: "monthly", priority: "0.8" },
  { path: "/insights", file: "insights.html", lastmod: "2026-12-23", changefreq: "weekly", priority: "0.8" },
  { path: "/faq", file: "faq.html", lastmod: "2026-12-24", changefreq: "monthly", priority: "0.8" },
  { path: "/ethics", file: "ethics.html", lastmod: "2026-12-24", changefreq: "monthly", priority: "0.7" },
  { path: "/contact", file: "contact.html", lastmod: "2026-12-24", changefreq: "monthly", priority: "0.8" },
  { path: "/privacy", file: "privacy.html", lastmod: "2026-12-24", changefreq: "monthly", priority: "0.6" },
  { path: "/terms", file: "terms.html", lastmod: "2026-12-24", changefreq: "monthly", priority: "0.6" },
  { path: "/mandate-checklist", file: "mandate-checklist.html", lastmod: "2026-12-24", changefreq: "monthly", priority: "0.7" },
  { path: "/fidic-claims-saudi-arabia", file: "fidic-claims-saudi-arabia.html", lastmod: "2026-12-23", articleModified: "2026-12-21", changefreq: "monthly", priority: "0.8" },
];

const ROUTE_TO_FILE = {
  "/": "index.html",
  "/about": "about.html",
  "/about.html": "about.html",
  "/services": "services.html",
  "/services.html": "services.html",
  "/counterparties": "counterparties.html",
  "/counterparties.html": "counterparties.html",
  "/why-saudi": "why-saudi.html",
  "/why-saudi.html": "why-saudi.html",
  "/ethics": "ethics.html",
  "/ethics.html": "ethics.html",
  "/insights": "insights.html",
  "/insights.html": "insights.html",
  "/faq": "faq.html",
  "/faq.html": "faq.html",
  "/contact": "contact.html",
  "/contact.html": "contact.html",
  "/mandate-checklist": "mandate-checklist.html",
  "/mandate-checklist.html": "mandate-checklist.html",
  "/thank-you": "thank-you.html",
  "/thank-you.html": "thank-you.html",
  "/privacy": "privacy.html",
  "/privacy.html": "privacy.html",
  "/terms": "terms.html",
  "/terms.html": "terms.html",
  "/fidic-claims-saudi-arabia": "fidic-claims-saudi-arabia.html",
  "/fidic-claims-saudi-arabia.html": "fidic-claims-saudi-arabia.html",
};

const FILE_TO_CANONICAL_PATH = PAGE_SEO_ROUTES.reduce((map, page) => {
  map[page.file] = page.path;
  return map;
}, {});

function normalizePath(inputPath) {
  if (!inputPath || inputPath === "") return "/";
  const clean = inputPath.split("?")[0].replace(/\/$/, "");
  return clean === "" ? "/" : clean;
}

function basePathForRoute(inputPath) {
  const route = normalizePath(inputPath);
  const localized = route.match(/^\/(ar|fr|es|it|de)(?=\/|$)(.*)$/);
  if (!localized) return route;
  return localized[2] || "/";
}

function routeToFilePath(inputPath) {
  const route = basePathForRoute(inputPath);
  const file = ROUTE_TO_FILE[route];
  if (!file) return null;
  return path.join(SITE_DIR, file);
}

function languageFromPath(inputPath) {
  try {
    const url = new URL(String(inputPath || "/"), SITE_ORIGIN);
    const prefixed = url.pathname.match(/^\/(ar|fr|es|it|de)(?=\/|$)/);
    if (prefixed) return prefixed[1];
    const requested = url.searchParams.get("lang");
    if (SUPPORTED_LANGUAGES.some((language) => language.code === requested)) return requested;
  } catch (_error) {}
  return "en";
}

function canonicalPathForRoute(inputPath) {
  const route = basePathForRoute(inputPath);
  const file = ROUTE_TO_FILE[route];
  return FILE_TO_CANONICAL_PATH[file] || (route.endsWith(".html") ? route.slice(0, -5) : route);
}

function publicPathForRoute(inputPath, languageCode = "en") {
  const pathName = canonicalPathForRoute(inputPath);
  if (languageCode === "en") return pathName === "/" ? "/" : pathName;
  return pathName === "/" ? `/${languageCode}` : `/${languageCode}${pathName}`;
}

function publicUrlForRoute(inputPath, languageCode = "en") {
  return `${SITE_ORIGIN}${publicPathForRoute(inputPath, languageCode)}`;
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function languageConfig(languageCode) {
  return SUPPORTED_LANGUAGES.find((language) => language.code === languageCode) || SUPPORTED_LANGUAGES[0];
}

function hreflangTags(inputPath) {
  const tags = SUPPORTED_LANGUAGES.map(
    (language) =>
      `  <link rel="alternate" hreflang="${language.hreflang}" href="${escapeHtml(publicUrlForRoute(inputPath, language.code))}">`,
  );
  tags.push(`  <link rel="alternate" hreflang="x-default" href="${escapeHtml(publicUrlForRoute(inputPath, "en"))}">`);
  return tags.join("\n");
}

function normalizeAbsoluteStrataUrls(html) {
  let next = html.replace(/https:\/\/stratasaudi\.com/g, SITE_ORIGIN);
  const pagePaths = PAGE_SEO_ROUTES
    .map((page) => page.path)
    .filter((pagePath) => pagePath !== "/")
    .sort((a, b) => b.length - a.length);

  for (const pagePath of pagePaths) {
    const escaped = pagePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    next = next.replace(
      new RegExp(`${SITE_ORIGIN_PATTERN}${escaped}\\.html(?=([?#"'\\s<]|&quot;|$))`, "g"),
      `${SITE_ORIGIN}${pagePath}`,
    );
    next = next.replace(
      new RegExp(`(["'])${escaped}\\.html(?=([?#"'\\s<]|&quot;|$))`, "g"),
      `$1${pagePath}`,
    );
  }

  return next;
}

function replaceOrInsertMetaProperty(html, property, content) {
  const escapedProperty = property.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    `<meta\\s+property=(["'])${escapedProperty}\\1\\s+content=(["'])([\\s\\S]*?)\\2\\s*\\/?>`,
    "i",
  );
  const tag = `<meta property="${property}" content="${escapeHtml(content)}">`;
  if (pattern.test(html)) return html.replace(pattern, tag);
  return html.replace("</head>", `  ${tag}\n</head>`);
}

function insertOgLocaleAlternates(html, languageCode) {
  const currentLocale = OG_LOCALES[languageCode] || OG_LOCALES.en;
  let next = replaceOrInsertMetaProperty(html, "og:locale", currentLocale);
  next = next.replace(/\s*<meta\s+property=["']og:locale:alternate["']\s+content=["'][^"']*["']\s*\/?>/gi, "\n");
  const alternateTags = SUPPORTED_LANGUAGES
    .map((language) => OG_LOCALES[language.code])
    .filter((locale) => locale && locale !== currentLocale)
    .map((locale) => `  <meta property="og:locale:alternate" content="${locale}">`)
    .join("\n");
  return next.replace(
    new RegExp(`(<meta\\s+property=["']og:locale["']\\s+content=["']${currentLocale}["']\\s*\\/?>)`, "i"),
    `$1\n${alternateTags}`,
  );
}

// Build each page from the translated HTML, keeping shared company IDs stable.
function entitySchemaScript(html, route, language) {
  const metadata = metadataForRoute(route, language);
  const url = publicUrlForRoute(route, language);
  const organization = { "@id": `${SITE_ORIGIN}/#organization` };
  const website = { "@id": `${SITE_ORIGIN}/#website` };
  const page = {
    "@type": "WebPage", "@id": `${url}#webpage`, url, inLanguage: language,
    name: metadata.title, description: metadata.description, isPartOf: website, publisher: organization,
  };
  const nodes = [page];
  const articlePath = "/fidic-claims-saudi-arabia";
  const insights = publicUrlForRoute("/insights", language);
  const servicePage = publicUrlForRoute("/services", language);
  const labels = {
    "/faq": "FAQ", "/counterparties": "Counterparties", "/services": "Services",
    "/insights": "Insights", [articlePath]: "Understanding FIDIC Claims in Saudi Arabia",
  };
  if (labels[route]) {
    const trail = route === articlePath ? ["/", "/insights", route] : ["/", route];
    page.breadcrumb = {
      "@type": "BreadcrumbList",
      itemListElement: trail.map((path, index) => ({
        "@type": "ListItem", position: index + 1, name: translateText(labels[path] || "Home", language),
        item: publicUrlForRoute(path, language),
      })),
    };
  }
  if (route === "/faq") {
    page["@type"] = "FAQPage";
    page.mainEntity = parse(html).querySelectorAll("main article.card").map((card) => ({
      "@type": "Question", name: card.querySelector("h2").text.trim(),
      acceptedAnswer: { "@type": "Answer", text: card.querySelector("p").text.trim() },
    }));
  } else if (route === "/insights") {
    page["@type"] = "CollectionPage";
    page.mainEntity = {
      "@type": "ItemList",
      itemListElement: [{
        "@type": "ListItem", position: 1, url: publicUrlForRoute(articlePath, language),
        name: translateText(labels[articlePath], language),
      }],
    };
  } else if (route === articlePath) {
    page.mainEntity = { "@id": `${url}#article` };
    nodes.push({
      "@type": "Article", ...page.mainEntity, url, inLanguage: language,
      headline: parse(html).querySelector("h1").text.trim(), description: metadata.description,
      author: organization, publisher: organization, image: SHARE_IMAGE, mainEntityOfPage: url,
      isPartOf: { "@id": `${insights}#webpage` }, datePublished: "2026-03-01",
      dateModified: PAGE_SEO_ROUTES.find((entry) => entry.path === route).articleModified,
    });
  }
  if (route === "/" || route === "/services") {
    const headings = parse(html).querySelectorAll(route === "/" ? "#services .service-card h3" : ".service-content h2");
    page.mainEntity = { "@id": `${servicePage}#service-catalog` };
    nodes.push({
      "@type": "Service", ...page.mainEntity, url: servicePage, provider: organization,
      name: metadataForRoute("/services", language).title, areaServed: "Saudi Arabia",
      hasOfferCatalog: {
        "@type": "OfferCatalog", name: translateText("Services", language),
        itemListElement: headings.map((heading) => ({
          "@type": "Offer",
          itemOffered: {
            "@type": "Service", name: heading.text.trim(), provider: organization, areaServed: "Saudi Arabia",
            termsOfService: publicUrlForRoute("/terms", language),
          },
        })),
      },
    });
  }
  const graph = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": `${SITE_ORIGIN}/#organization`,
        name: "Strata Risk Advisory",
        alternateName: ["Strata Saudi", "Strata Risk Advisory Saudi Arabia"],
        url: `${SITE_ORIGIN}/`,
        logo: `${SITE_ORIGIN}/assets/strata-512.png`,
        image: SHARE_IMAGE,
        location: { "@type": "Place", name: "Riyadh, Saudi Arabia" },
        email: "advisory@stratasaudi.com",
        telephone: "+966500067865",
        sameAs: ["https://www.linkedin.com/company/stratasaudi"],
        founder: {
          "@id": `${SITE_ORIGIN}/#abdulaziz-alrayes`,
        },
        contactPoint: {
          "@type": "ContactPoint",
          email: "advisory@stratasaudi.com",
          telephone: "+966500067865",
          url: "https://wa.me/966500067865?text=Hello%20Strata%20Risk%20Advisory.%20I%20am%20contacting%20you%20through%20the%20Strata%20Saudi%20website%20regarding%20an%20enquiry.",
          contactType: "confidential advisory enquiries",
          availableLanguage: ["English", "Arabic", "French", "Spanish", "Italian", "German"],
          areaServed: ["SA", "GB", "US", "EU", "AE", "QA", "KW", "BH", "OM"],
        },
        knowsAbout: [
          "Saudi-governed construction contracts",
          "FIDIC notice compliance",
          "Contract risk advisory",
          "Project risk oversight",
          "Pre-litigation technical advisory",
          "Technical evidence mapping",
          "Delay and disruption analysis",
          "Supply chain and vendor risk assessment",
        ],
        subjectOf: [
          { "@id": `${SITE_ORIGIN}/data/company.json#company-data` },
          { "@id": `${SITE_ORIGIN}/llms-full.txt#agent-brief` },
          { "@id": `${SITE_ORIGIN}/.well-known/agent-card.json#agent-card` },
          { "@id": `${SITE_ORIGIN}/data/authority-evidence.json#authority-evidence` },
          { "@id": `${SITE_ORIGIN}/data/procurement-readiness.json#procurement-readiness` },
        ],
      },
      {
        "@type": "Person",
        "@id": `${SITE_ORIGIN}/#abdulaziz-alrayes`,
        name: "Eng Abdulaziz Alrayes",
        givenName: "Abdulaziz",
        familyName: "Alrayes",
        honorificPrefix: "Eng",
        jobTitle: "Founder and Principal Advisor",
        worksFor: {
          "@id": `${SITE_ORIGIN}/#organization`,
        },
        alumniOf: {
          "@type": "CollegeOrUniversity",
          name: "California State University",
        },
        description:
          "Founder and Principal Advisor of Strata Risk Advisory, a dual-qualified engineer with over two decades of Saudi project delivery, commercial management, governance, and dispute-exposure experience.",
        knowsAbout: [
          "Saudi construction project risk",
          "Engineering-led contract risk",
          "Commercial pre-litigation advisory",
          "Technical evidence review",
          "Saudi project governance",
        ],
      },
      ...nodes,
      {
        "@type": "WebSite",
        "@id": `${SITE_ORIGIN}/#website`,
        url: `${SITE_ORIGIN}/`,
        name: "Strata Risk Advisory",
        publisher: {
          "@id": `${SITE_ORIGIN}/#organization`,
        },
      },
    ],
  };

  return `<script type="application/ld+json" data-strata-entity-schema>\n${JSON.stringify(graph, null, 2).replace(/</g, "\\u003c")}\n</script>`;
}

function insertEntitySchema(html, route, language) {
  if (!metadataForRoute(route, language)) return html;
  if (html.includes("data-strata-entity-schema")) return html;
  return html.replace("</head>", () => `  ${entitySchemaScript(html, route, language)}\n</head>`);
}

function replaceOrInsertMetaName(html, name, content) {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    `<meta\\s+name=(["'])${escapedName}\\1\\s+content=(["'])([\\s\\S]*?)\\2\\s*\\/?>`,
    "i",
  );
  const tag = `<meta name="${name}" content="${escapeHtml(content)}">`;
  if (pattern.test(html)) return html.replace(pattern, tag);
  return html.replace("</head>", `  ${tag}\n</head>`);
}

function replaceOrInsertTitle(html, title) {
  const tag = `<title>${escapeHtml(title)}</title>`;
  if (/<title>[\s\S]*?<\/title>/i.test(html)) return html.replace(/<title>[\s\S]*?<\/title>/i, tag);
  return html.replace("</head>", `  ${tag}\n</head>`);
}

function applySocialMetadata(inputPath, languageCode, html) {
  const route = canonicalPathForRoute(inputPath);
  const metadata = metadataForRoute(route, languageCode);
  if (!metadata) return html;

  let next = replaceOrInsertTitle(html, metadata.title);
  next = replaceOrInsertMetaName(next, "description", metadata.description);
  next = replaceOrInsertMetaProperty(next, "og:type", metadata.type);
  next = replaceOrInsertMetaProperty(next, "og:title", metadata.title);
  next = replaceOrInsertMetaProperty(next, "og:description", metadata.description);
  next = replaceOrInsertMetaProperty(next, "og:site_name", "Strata Risk Advisory");
  next = replaceOrInsertMetaProperty(next, "og:image", SHARE_IMAGE);
  next = replaceOrInsertMetaProperty(next, "og:image:width", "1200");
  next = replaceOrInsertMetaProperty(next, "og:image:height", "630");
  next = replaceOrInsertMetaProperty(next, "og:image:alt", "Strata Risk Advisory");
  next = replaceOrInsertMetaName(next, "twitter:card", "summary_large_image");
  next = replaceOrInsertMetaName(next, "twitter:title", metadata.title);
  next = replaceOrInsertMetaName(next, "twitter:description", metadata.description);
  next = replaceOrInsertMetaName(next, "twitter:image", SHARE_IMAGE);
  next = replaceOrInsertMetaName(next, "twitter:image:alt", "Strata Risk Advisory");
  return next;
}

function setHtmlLanguage(html, languageCode) {
  const language = languageConfig(languageCode);
  return html.replace(/<html\b([^>]*)>/i, (_match, rawAttributes) => {
    const attributes = String(rawAttributes || "")
      .replace(/\s+lang=(["']).*?\1/i, "")
      .replace(/\s+dir=(["']).*?\1/i, "")
      .replace(/\s+data-language=(["']).*?\1/i, "")
      .trim();
    return `<html lang="${language.code}" dir="${language.dir}" data-language="${language.code}"${attributes ? ` ${attributes}` : ""}>`;
  });
}

// Keep the navigation usable before scripts load and translate it with the page.
function renderHeader(route) {
  const link = (path, label) =>
    `<a href="${path}"${path === route ? ' aria-current="page"' : ""}>${label}</a>`;
  return `<div data-site-shell="nav">
      <header class="site-header">
        <div class="site-header__inner">
          <a class="wordmark" href="/">
            <span class="wordmark__name">Strata Saudi</span>
            <span class="wordmark__tag">Engineering-led risk advisory</span>
          </a>
          <button class="menu-button" type="button" aria-label="Open navigation" aria-controls="strata-nav" aria-expanded="false" data-menu-button>
            <span></span><span></span><span></span>
          </button>
          <nav class="nav" id="strata-nav" data-menu>
            ${link("/", "Home")}
            ${link("/services", "Mandates")}
            ${link("/counterparties", "Counterparties")}
            ${link("/why-saudi", "Risk Landscape")}
            ${link("/insights", "Insights")}
            ${link("/contact", "Confidential Enquiry")}
            <a class="nav-cta" href="/contact" data-cta="nav_cta">Request advisory review</a>
          </nav>
        </div>
      </header>
    </div>`;
}

function applySeoMetadata(inputPath, html) {
  const languageCode = languageFromPath(inputPath);
  const canonicalUrl = publicUrlForRoute(inputPath, languageCode);
  let next = normalizeAbsoluteStrataUrls(html);

  next = next.replace('<div data-site-shell="nav"></div>', () => renderHeader(canonicalPathForRoute(inputPath)));
  next = renderLocalizedHtml(next, languageCode, publicPathForRoute);
  next = setHtmlLanguage(next, languageCode);
  next = next
    .replace(/\s*<link\s+rel=["']canonical["'][^>]*>\s*/gi, "\n")
    .replace(/\s*<link\s+rel=["']alternate["'][^>]*hreflang=["'][^>]*>\s*/gi, "\n");

  // Pin a distinct URL for the previous icons cached as immutable.
  next = replaceOrInsertMetaName(next, "theme-color", "#ffffff");
  const seoBlock = [
    '  <link rel="icon" type="image/png" sizes="32x32" href="/favicon.png?v=20261221">',
    '  <link rel="icon" type="image/svg+xml" sizes="any" href="/favicon.svg?v=20261221">',
    '  <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png?v=20261221">',
    '  <link rel="manifest" href="/manifest.json?v=20261224-4">',
    `  <link rel="canonical" href="${escapeHtml(canonicalUrl)}">`,
    `  <link rel="ai-catalog" href="${SITE_ORIGIN}/.well-known/ai-catalog.json" type="application/json">`,
    hreflangTags(inputPath),
  ].join("\n");

  if (/<meta\s+name=["']googlebot["'][^>]*>/i.test(next)) {
    next = next.replace(/(<meta\s+name=["']googlebot["'][^>]*>\s*)/i, `$1\n${seoBlock}\n`);
  } else {
    next = next.replace("</head>", `${seoBlock}\n</head>`);
  }

  next = replaceOrInsertMetaProperty(next, "og:url", canonicalUrl);
  next = applySocialMetadata(inputPath, languageCode, next);
  next = insertOgLocaleAlternates(next, languageCode);
  next = insertEntitySchema(next, canonicalPathForRoute(inputPath), languageCode);
  if (canonicalPathForRoute(inputPath) === "/thank-you") {
    next = replaceOrInsertMetaName(next, "robots", "noindex, nofollow");
  }

  return next;
}

function readHtmlForPath(inputPath) {
  const filePath = routeToFilePath(inputPath);
  if (!filePath) return null;
  // Pin matching versions of the immutable styles, scripts and dictionary.
  const html = fs.readFileSync(filePath, "utf8").replace(
    /((?:src|href)="\/assets\/(?:site\.(?:css|js)|standalone-menu\.(?:css|js)|footer-resources\.css|i18n(?:-dictionary)?\.js))"/g,
    '$1?v=20261224-4"',
  );
  return applySeoMetadata(inputPath, html);
}

module.exports = {
  PAGE_SEO_ROUTES,
  SUPPORTED_LANGUAGES,
  SITE_ORIGIN,
  applySeoMetadata,
  basePathForRoute,
  canonicalPathForRoute,
  languageFromPath,
  normalizePath,
  publicPathForRoute,
  publicUrlForRoute,
  readHtmlForPath,
};
