#!/usr/bin/env node
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const root = path.join(__dirname, "..");
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "strata-dictionary-"));
const asset = "assets/i18n-dictionary.js";
const original = fs.readFileSync(path.join(root, asset), "utf8");
const readOutput = () => fs.readFileSync(path.join(fixture, asset), "utf8");

function run(args, expected = 0) {
  const result = spawnSync(process.execPath, ["--require", "./offline.js", "scripts/generate-i18n-dictionary.js", ...args], {
    cwd: fixture,
    env: { NODE_PATH: path.join(root, "node_modules") },
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });
  assert.equal(result.status, expected, result.stderr);
  return result;
}

function apply(reviewed, expected) {
  fs.writeFileSync(path.join(fixture, "reviewed.json"), JSON.stringify(reviewed));
  const result = run(["--apply-reviewed", "reviewed.json"], expected);
  if (expected === 1) {
    assert.match(result.stderr, /expected languages and source strings|plain-text translation/);
    assert.equal(readOutput(), original);
  }
}

try {
  for (const item of [asset, "site", "lib/page-metadata.js", "lib/i18n-renderer.js",
    "scripts/generate-i18n-dictionary.js", "scripts/safe-generated-files.js"]) {
    fs.cpSync(path.join(root, item), path.join(fixture, item), { recursive: true });
  }
  fs.writeFileSync(path.join(fixture, "offline.js"), `
    global.fetch = async () => {
      if (!process.argv.includes("--suggest")) throw new Error("Unexpected network access");
      return { ok: true, json: async () => [[["Draft text"]]] };
    };
  `);

  const existing = JSON.parse(run([]).stdout);
  apply(existing, 0);
  assert.equal(readOutput(), original, "Regeneration must preserve every dictionary entry byte for byte");

  const source = "Dictionary review fixture";
  fs.writeFileSync(path.join(fixture, "site", "test.html"), `<p>${source}</p>`);
  const pending = JSON.parse(run([]).stdout);
  assert.equal(pending.ar[source], null);
  apply(pending, 1);
  const suggestions = JSON.parse(run(["--suggest"]).stdout);
  for (const translations of Object.values(suggestions)) assert.equal(translations[source], "Draft text");
  run(["--suggest", "--apply-reviewed", "reviewed.json"], 1);
  assert.equal(readOutput(), original, "Suggestions cannot publish themselves");

  apply({ ...suggestions, extra: {} }, 1);
  apply({ ...suggestions, fr: { ...suggestions.fr, unexpected: "extra" } }, 1);
  for (const value of [[], " ", "text\nline", "<b>markup</b>", "x".repeat(4097)]) {
    apply({ ...suggestions, ar: { ...suggestions.ar, [source]: value } }, 1);
  }
  suggestions.ar[source] = 'مراجعة "النص"';
  apply(suggestions, 0);
  assert.equal(readOutput(), `window.StrataI18nDictionary = ${JSON.stringify(suggestions, null, 2)};\n`);
  console.log("PASS dictionary round trip, offline drafts, explicit reviewed import, rejected unsafe input");
} finally {
  fs.rmSync(fixture, { recursive: true, force: true });
}
