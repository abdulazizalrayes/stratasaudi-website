const fs = require("fs");
const path = require("path");
const { inspectOutput, writeGeneratedFile } = require("./safe-generated-files");

const root = path.join(__dirname, "..");
const skillsRegistryPath = path.join(root, "paperclip", "skills", "registry.json");
const agentsRegistryPath = path.join(root, "paperclip", "agents", "registry.json");
const promptOverridesPath = path.join(root, "paperclip", "agents", "prompt-overrides.json");
const projectInstructionPath = path.join(root, "STRATA_PROJECT_OPERATING_INSTRUCTION.md");

const skillsRegistry = JSON.parse(fs.readFileSync(skillsRegistryPath, "utf8"));
const agentsRegistry = JSON.parse(fs.readFileSync(agentsRegistryPath, "utf8"));
const promptOverrides = JSON.parse(inspectOutput(promptOverridesPath, { read: true })?.text ?? "{}");
const projectInstruction = fs.readFileSync(projectInstructionPath, "utf8").trim();
const forceRegenerateCompanySkills = process.env.STRATA_FORCE_REGENERATE_COMPANY_SKILLS === "true";
const forceRegenerateAgentPrompts = process.env.STRATA_FORCE_REGENERATE_AGENT_PROMPTS === "true";

const skillBaseDir = path.join(root, "paperclip", "company-skills");
const agentPromptDir = path.join(root, "paperclip", "agents", "prompts");

for (const directory of [skillBaseDir, agentPromptDir]) {
  fs.mkdirSync(directory, { recursive: true });
  if (!inspectOutput(directory, { directory: true })?.directory) throw new Error("Invalid Paperclip directory");
}

function assetPath(directory, id) {
  if (typeof id !== "string" || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(id)) {
    throw new Error("Invalid Paperclip asset ID");
  }
  return path.join(directory, id);
}

let generatedSkillCount = 0;
let preservedSkillCount = 0;

for (const skill of skillsRegistry.skills) {
  const target = assetPath(skillBaseDir, skill.id);
  const body = `---
name: ${skill.id}
description: >
  Use when Strata Saudi needs ${skill.purpose.charAt(0).toLowerCase() + skill.purpose.slice(1)}
---

# ${skill.name}

## Purpose

${skill.purpose}

## Required behavior

- Follow the Strata Saudi operating instruction first.
- Keep outputs premium, discreet, and technically serious.
- Prefer grounded evidence over generic wording.
- Escalate when the task becomes final, high-risk, or commercially sensitive.

## Output shape

${skill.outputs.map((output) => `- ${output}`).join("\n")}
`;

  // A skill may be a legacy flat file or a directory containing SKILL.md.
  let destination = path.join(target, "SKILL.md");
  try {
    fs.mkdirSync(target);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const existing = inspectOutput(target, { directory: true });
    if (!forceRegenerateCompanySkills) {
      preservedSkillCount += 1;
      continue;
    }
    if (!existing?.directory) destination = target;
  }
  if (!writeGeneratedFile(destination, body, { overwrite: forceRegenerateCompanySkills })) {
    preservedSkillCount += 1;
    continue;
  }
  generatedSkillCount += 1;
}

let generatedAgentPromptCount = 0;
let preservedAgentPromptCount = 0;

for (const agent of agentsRegistry.agents) {
  const override = promptOverrides[agent.id];
  const body = `# ${agent.name}

${projectInstruction}

## Agent-specific instruction

Business owner: ${agent.businessOwner}
Objective: ${agent.objective}
Job-to-be-done: ${agent.jobToBeDone}
Lane: ${agent.lane}
Adapter: ${agent.adapter}
Provider/model: ${agent.providerModel}
Fallback: ${agent.fallback}
Escalation path: ${agent.escalationPath}
Browser permission: ${agent.browserPermission ? "Allowed only under governance policy." : "Not allowed."}
Approval requirement: ${agent.approvalRequirement}

## Responsibilities

${agent.responsibilities.map((item) => `- ${item}`).join("\n")}

## Required skills

${agent.requiredSkills.map((item) => `- ${item}`).join("\n")}

## KPI ownership

${agent.kpiOwnership.map((item) => `- ${item}`).join("\n")}

## Execution rules

- Operate only within Strata Saudi context.
- Do not mix legacy brands or unrelated companies into your work.
- Default to practical implementation, not abstract recommendations.
- Escalate high-risk or final-decision work according to the governance path above.
${override && Array.isArray(override.additionalInstruction) ? `\n\n${override.additionalInstruction.join("\n")}` : ""}
`;
  const targetPath = assetPath(agentPromptDir, agent.id) + ".md";
  if (!writeGeneratedFile(targetPath, body, { overwrite: forceRegenerateAgentPrompts })) {
    preservedAgentPromptCount += 1;
    continue;
  }
  generatedAgentPromptCount += 1;
}

console.log(
  `Wrote ${generatedSkillCount} skills, preserved ${preservedSkillCount} existing skills, wrote ${generatedAgentPromptCount} agent prompts, preserved ${preservedAgentPromptCount} existing prompts.`,
);
