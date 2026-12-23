"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const handler = require("../api/page");
const { PAGE_SEO_ROUTES, SUPPORTED_LANGUAGES, publicPathForRoute } = require("../lib/page-renderer");
const routes = require("../vercel.json").routes;
const form = require("../data/project-inquiry-schema.json");
const { ProjectInquiry } = require("../openapi.json").components.schemas;

const fields = ["name", "email", "company", "message", "conflictCheckAcknowledged"];
assert.deepEqual(ProjectInquiry.required, fields);
assert.deepEqual(Object.keys(form.fields).filter((key) => form.fields[key].required_for_submission), fields);
assert.equal(form.approval_required_before_submission, true);
assert.equal(form.fields.conflictCheckAcknowledged.required_value, true);
assert.equal(ProjectInquiry.properties.conflictCheckAcknowledged.const, true);
for (const file of ["data/company.json", "llms-full.txt", "llms.txt", "openapi.json", "auth.md",
  "docs/agent-markdown-layer.md", "docs/agent-concierge.md", "STRATA_PROJECT_OPERATING_INSTRUCTION.md"]) {
  const body = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  assert.ok(!/@gmail\.com|google_system_owner|account_ownership/i.test(body), file);
}

async function check(url, destination) {
  const pathname = url.split("?")[0];
  const route = routes.find((entry) => new RegExp("^(?:" + entry.src + ")$").test(pathname));
  assert.equal(route?.dest, "/api/page.js", url);
  const req = { method: "GET", url, headers: {}, query: {} };
  const headers = {};
  const response = { setHeader(name, value) { headers[name] = value; }, end() {} };
  await handler(req, response);
  assert.equal(response.statusCode, 308, url);
  assert.equal(headers.Location, destination, url);
}

(async () => {
  let tested = 0;
  const query = "?utm_campaign=riyadh%20review&utm_source=search";
  for (const { file, path: canonical } of PAGE_SEO_ROUTES) {
    await check("/site/" + file + query, canonical + query);
    tested++;
    if (canonical === "/") continue;
    for (const { code } of SUPPORTED_LANGUAGES) {
      const clean = publicPathForRoute(canonical, code);
      await check(clean + ".html" + query, clean + query);
      tested++;
    }
  }
  await check("/services.html?lang=ar&utm_source=search", "/ar/services?utm_source=search");
  await check("/ar/services.html?lang=fr", "/ar/services");
  await check("/site/thank-you.html", "/thank-you");
  console.log(JSON.stringify({ aliases: tested, extras: 3, requiredFields: fields.length, publicIdentity: "checked" }));
})().catch((error) => { console.error(error); process.exitCode = 1; });
