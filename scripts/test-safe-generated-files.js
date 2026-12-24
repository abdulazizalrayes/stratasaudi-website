#!/usr/bin/env node

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { writeGeneratedFile } = require("./safe-generated-files");

const exec = promisify(execFile);
const root = path.join(__dirname, "..");
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "strata-output-"));
const local = (file) => path.join(workspace, file);
const read = (file) => fs.readFileSync(local(file), "utf8");
function fixture(file, data) {
  fs.mkdirSync(path.dirname(local(file)), { recursive: true });
  fs.writeFileSync(local(file), data, { flag: "wx" });
}

async function run(script, env = {}, args = []) {
  const { stdout } = await exec(process.execPath, [local("scripts/" + script), ...args], {
    cwd: workspace,
    env: { NODE_PATH: path.join(root, "node_modules"), ...env },
    timeout: 30000,
  });
  return stdout;
}

function testPublication() {
  const file = local("existing");
  fixture("existing", "original");
  fs.chmodSync(file, 0o640);
  assert.equal(writeGeneratedFile(file, "skipped", { overwrite: false }), false);
  assert.equal(read("existing"), "original");
  assert.throws(() => writeGeneratedFile(file, null), /data/i);
  assert.equal(read("existing"), "original");
  writeGeneratedFile(file, "replacement");
  assert.equal(fs.statSync(file).mode & 0o777, 0o640);
  assert.equal(read("existing"), "replacement");
  fs.symlinkSync(file, local("linked"));
  assert.throws(() => writeGeneratedFile(local("linked"), "wrong"));
  assert.throws(() => writeGeneratedFile(local("scripts"), "wrong"));
  assert.equal(read("existing"), "replacement");

  // Model a competing creator between linkSync and removal of its staging link.
  const stage = local("competing-stage");
  fs.linkSync(file, stage);
  const fstat = fs.fstatSync;
  let observed;
  try {
    fs.fstatSync = (fd) => {
      const stat = fstat(fd);
      if (stat.isFile() && stat.nlink === 2 && observed === undefined) {
        observed = fd;
        fs.unlinkSync(stage);
      } else if (observed !== undefined) {
        assert.equal(fd, observed, "recheck the original descriptor");
      }
      return stat;
    };
    assert.equal(writeGeneratedFile(file, "skipped", { overwrite: false }), false);
    assert.notEqual(observed, undefined);
  } finally {
    fs.fstatSync = fstat;
  }
  fs.linkSync(file, stage);
  assert.throws(() => writeGeneratedFile(file, "wrong", { overwrite: false }), /Unsafe output file/);
  assert.throws(() => writeGeneratedFile(file, "wrong"), /Unsafe output file/);
  fs.unlinkSync(stage);
  assert.equal(read("existing"), "replacement");

  // A competing creator wins between staging and publication.
  const link = fs.linkSync;
  try {
    fs.linkSync = (source, target) => {
      fs.writeFileSync(target, "owner text", { flag: "wx" });
      link(source, target);
    };
    assert.equal(writeGeneratedFile(local("raced"), "skipped", { overwrite: false }), false);
  } finally {
    fs.linkSync = link;
  }
  assert.equal(read("raced"), "owner text");
  assert(!fs.readdirSync(workspace).some((name) => name.startsWith(".strata-")));
}

async function testCSV() {
  const runBatch = (input, output = "result.csv") => run("data_cleanup_enrichment.js", {
    DATA_CLEAN_INPUT: local(input),
    DATA_CLEAN_OUTPUT: local(output),
  });
  const header = "id,email,country";
  fixture("batch1.csv", header + "\n1, A@EXAMPLE.COM ,\n1,duplicate,\n");
  fixture("batch2.csv", header + "\n2,B@example.com,SA\n");
  await Promise.all(["batch1.csv", "batch2.csv", "batch1.csv", "batch2.csv"].map((name) => runBatch(name)));
  const rows = read("result.csv").trimEnd().split("\n");
  assert.equal(rows.shift(), header);
  assert.deepEqual(rows.sort(), ["1,a@example.com,Unknown", "2,b@example.com,SA"]);
  fixture("prior.csv", header + "\n0,initial,SA");
  await runBatch("batch1.csv", "prior.csv");
  assert.equal(read("prior.csv"), header + "\n0,initial,SA\n1,a@example.com,Unknown\n");
  fixture("bad.csv", "id,address\n87,prior\n");
  await assert.rejects(runBatch("batch1.csv", "bad.csv"), /headers do not match/);
  assert.equal(read("bad.csv"), "id,address\n87,prior\n");
  await assert.rejects(runBatch("batch1.csv", "linked"));
  assert.equal(read("existing"), "replacement");
  assert(!fs.readdirSync(workspace).some((name) => name.endsWith(".lock")));
}

async function testPaperclip() {
  const skill = { id: "fresh", name: "Sample", purpose: "Verify output", outputs: ["Sample"] };
  const agent = { id: "test_agent", name: "Test", responsibilities: [], requiredSkills: [], kpiOwnership: [] };
  const script = "generate-paperclip-assets.js";
  const legacy = "paperclip/company-skills/legacy";
  const prompt = "paperclip/agents/prompts/test_agent.md";
  fixture("STRATA_PROJECT_OPERATING_INSTRUCTION.md", "Test policy");
  fixture("paperclip/skills/registry.json", JSON.stringify({ skills: [skill, { ...skill, id: "legacy" }] }));
  fixture("paperclip/agents/registry.json", JSON.stringify({ agents: [agent] }));
  fixture(legacy, "custom skill");
  fixture(prompt, "custom prompt");
  await run(script);
  assert.equal(read(legacy), "custom skill");
  assert.equal(read(prompt), "custom prompt");
  assert.match(read("paperclip/company-skills/fresh/SKILL.md"), /name: fresh/);
  const force = { STRATA_FORCE_REGENERATE_COMPANY_SKILLS: "true", STRATA_FORCE_REGENERATE_AGENT_PROMPTS: "true" };
  await run(script, force);
  assert.match(read(legacy), /name: legacy/);
  assert.match(read(prompt), /Test policy/);
  fs.unlinkSync(local(prompt));
  await Promise.all([run(script), run(script)]);
  assert.match(read(prompt), /Test policy/);
  fs.unlinkSync(local(prompt));
  fs.symlinkSync(local("existing"), local(prompt));
  await assert.rejects(run(script, force));
  assert.equal(read("existing"), "replacement");
}

async function testMarkdown() {
  for (const file of ["site", "sitemap.xml", "assets/i18n-dictionary.js", "lib"]) {
    fs.cpSync(path.join(root, file), local(file), { recursive: true });
  }
  const script = "generate-markdown-companions.js";
  const generated = JSON.parse(await run(script));
  assert.equal(generated.changed.length, generated.pages);
  assert(generated.pages > 0);
  for (const file of generated.changed) {
    assert.equal(read(file), fs.readFileSync(path.join(root, file), "utf8"), file);
  }
  assert.deepEqual(JSON.parse(await run(script, {}, ["--check"])).changed, []);
  console.log("Verified Markdown output and read-only check for", generated.pages, "pages.");
}

async function main() {
  try {
    for (const name of ["safe-generated-files.js", "data_cleanup_enrichment.js", "generate-paperclip-assets.js", "generate-markdown-companions.js"]) {
      fs.cpSync(path.join(__dirname, name), local("scripts/" + name));
    }
    testPublication();
    await testCSV();
    await testPaperclip();
    await testMarkdown();
    console.log("Safe generated file tests passed.");
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
