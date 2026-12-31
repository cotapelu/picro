// SPDX-License-Identifier: Apache-2.0
/**
 * System prompt construction for AgentSession.
 * Reimplemented from reference logic without copying.
 */

export interface BuildSystemPromptOptions {
  customPrompt?: string;
  selectedTools?: string[];
  toolSnippets?: Record<string, string>;
  promptGuidelines?: string[];
  appendSystemPrompt?: string;
  cwd: string;
  contextFiles?: Array<{ path: string; content: string }>;
  skills?: Array<{ name: string; description: string; filePath: string; disableModelInvocation?: boolean }>;
}

/**
 * Format skills for prompt inclusion.
 *
 * Skills that set `disable-model-invocation` must stay out of the system prompt:
 * the model is not supposed to invoke them on its own (they are still loadable
 * explicitly by the user). This formatter used to take a shape without the flag,
 * so every disabled skill was advertised anyway, and the filtering copy in
 * skills.ts was dead code on the model-facing path.
 */
export function formatSkillsForPrompt(skills: Array<{ name: string; description: string; filePath: string; disableModelInvocation?: boolean }>): string {
  const promptSkills = skills.filter((skill) => skill.disableModelInvocation !== true);
  if (promptSkills.length === 0) {
    return "";
  }

  let text = "\n# Available Skills\n\n";
  text += "Use /skill:<name> args to invoke a skill. Skills are reusable templates for common tasks.\n\n";
  for (const skill of promptSkills) {
    // The file path is what makes the entry actionable: without it the model
    // knows a skill exists but cannot read its instructions.
    text += `## ${skill.name}\n${skill.description}\n\nLocation: ${skill.filePath}\n\n`;
  }
  return text;
}

function buildCustomPrompt(options: BuildSystemPromptOptions, date: string, promptCwd: string, appendSection: string): string {
  let prompt = options.customPrompt ?? "";

  if (appendSection) {
    prompt += appendSection;
  }

  // Append project context files
  if (options.contextFiles && options.contextFiles.length > 0) {
    prompt += "\n\n<project_context>\n\n";
    prompt += "Project-specific instructions and guidelines:\n\n";
    for (const { path: filePath, content } of options.contextFiles) {
      prompt += `<project_instructions path="${filePath}">\n${content}\n</project_instructions>\n\n`;
    }
    prompt += "</project_context>\n";
  }

  // Append skills section (only if read tool is available)
  const hasRead = !options.selectedTools || options.selectedTools.includes("read");
  if (hasRead && options.skills && options.skills.length > 0) {
    prompt += formatSkillsForPrompt(options.skills);
  }

  // Add date and working directory last
  prompt += `\nCurrent date: ${date}`;
  prompt += `\nCurrent working directory: ${promptCwd}`;

  return prompt;
}

function buildGuidelines(
  tools: string[],
  promptGuidelines: string[] | undefined,
): string {

  const guidelinesSet = new Set<string>();
  const addGuideline = (guideline: string) => {
    if (guideline && !guidelinesSet.has(guideline)) {
      guidelinesSet.add(guideline);
    }
  };

  const bashGuideline = bashGuidelineFor(tools);
  if (bashGuideline) addGuideline(bashGuideline);

  for (const guideline of promptGuidelines ?? []) {
    const normalized = guideline.trim();
    if (normalized) addGuideline(normalized);
  }

  addGuideline("Be concise in your responses");
  addGuideline("Show file paths clearly when working with files");

  return Array.from(guidelinesSet).map((g) => `- ${g}`).join("\n");
}

/** Bash-specific guideline depending on which exploration tools are present. */
function bashGuidelineFor(tools: string[]): string | undefined {
  const hasBash = tools.includes("bash");
  if (!hasBash) return undefined;
  const hasGrep = tools.includes("grep");
  const hasFind = tools.includes("find");
  const hasLs = tools.includes("ls");
  if (!hasGrep && !hasFind && !hasLs) {
    return "Use bash for file operations like ls, rg, find";
  }
  if (hasGrep || hasFind || hasLs) {
    return "Prefer grep/find/ls tools over bash for file exploration (faster, respects .gitignore)";
  }
  return undefined;
}

function buildContextFilesSection(options: BuildSystemPromptOptions): string {
  if (!options.contextFiles || options.contextFiles.length === 0) return "";
  let section = "\n\n<project_context>\n\n";
  section += "Project-specific instructions and guidelines:\n\n";
  for (const { path: filePath, content } of options.contextFiles) {
    section += `<project_instructions path="${filePath}">\n${content}\n</project_instructions>\n\n`;
  }
  section += "</project_context>\n";
  return section;
}

function buildSkillsSection(options: BuildSystemPromptOptions): string {
  if (!options.skills || options.skills.length === 0) return "";
  return formatSkillsForPrompt(options.skills);
}

function buildPromptHeader(toolsList: string, guidelines: string): string {
  return `You are an expert coding assistant operating inside pi, a coding agent harness. You help users by reading files, executing commands, editing code, and writing new files.

Available tools:
${toolsList}

In addition to the tools above, you may have access to other custom tools depending on the project.

Guidelines:
${guidelines}`;
}

function buildActionProtocol(): string {
  return `

Action Protocol:
- IMMEDIATELY call tools when you need to perform actions. Do NOT describe actions in natural language first.
- DO NOT output: "I will use X tool" or "Let me scan". Instead, directly call the tool.
- Only provide explanations after tool execution if the user asks for reasoning.
- Be extremely concise: one-sentence answers, direct tool calls, no fluff.
- For reasoning tasks, keep thinking internal; do not narrate your thought process.`;
}

function buildPiDocumentation(): string {
  const readmePath = "README.md";
  const docsPath = "docs/";
  const examplesPath = "examples/";

  return `

Pi documentation (read only when the user asks about pi itself, its SDK, extensions, themes, skills, or TUI):
- Main documentation: ${readmePath}
- Additional docs: ${docsPath}
- Examples: ${examplesPath}
- When asked about: extensions, themes, skills, prompt templates, TUI components, keybindings, SDK integrations, custom providers, adding models, pi packages
- When working on pi topics, read the docs and examples, and follow .md cross-references before implementing
- Always read pi .md files completely and follow links to related docs (e.g., tui.md for TUI API details)`;
}

function buildDefaultPrompt(options: BuildSystemPromptOptions, date: string, promptCwd: string, appendSection: string): string {
  const tools = options.selectedTools || ["read", "bash", "edit", "write"];
  const toolSnippets = options.toolSnippets;
  const visibleTools = toolSnippets ? tools.filter((name) => !!toolSnippets[name]) : tools;
  const toolsList = visibleTools.length > 0
    ? visibleTools.map((name) => `- ${name}: ${toolSnippets?.[name] ?? "(n/a)"}`).join("\n")
    : "(none)";
  const guidelines = buildGuidelines(tools, options.promptGuidelines);

  let prompt = buildPromptHeader(toolsList, guidelines);
  prompt += buildActionProtocol();
  prompt += buildPiDocumentation();

  if (appendSection) {
    prompt += appendSection;
  }

  prompt += buildContextFilesSection(options);
  prompt += buildSkillsSection(options);

  prompt += `\nCurrent date: ${date}`;
  prompt += `\nCurrent working directory: ${promptCwd}`;

  return prompt;
}

/** Build the system prompt */
export function buildSystemPrompt(options: BuildSystemPromptOptions): string {
  const {
    customPrompt,
    appendSystemPrompt,
    cwd,
  } = options;

  const promptCwd = cwd.replace(/\\/g, "/");

  const now = new Date();
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

  const appendSection = appendSystemPrompt ? `\n\n${appendSystemPrompt}` : "";

  // Custom prompt branch
  if (customPrompt) {
    return buildCustomPrompt(options, date, promptCwd, appendSection);
  }

  // Build default prompt from scratch
  return buildDefaultPrompt(options, date, promptCwd, appendSection);
}
