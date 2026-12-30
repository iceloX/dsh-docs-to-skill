// DSH (DeepSeek Harness) plugin entry: registers the docs_to_skill tool.
import { defineTool } from "@deepseek-ai/dsh-tools";
import { docsToSkill } from "./core.js";

export const name = "dsh-docs-to-skill";
export const inject = ["tools"];

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: "docs_to_skill",
    description:
      "Crawl a documentation website (same origin + path prefix, BFS) and generate an Agent Skill: " +
      "SKILL.md index plus references/*.md, one file per page. Use when the user asks to turn docs " +
      "into a skill. Only crawl sites the user points at; intranet docs work when this machine can reach them.",
    parameters: {
      url: { type: "string", required: true, description: "Docs entry URL, e.g. https://example.com/docs/" },
      output_dir: { type: "string", description: "Directory to write the skill folder into. Defaults to current directory." },
      skill_name: { type: "string", description: "Skill folder/name. Defaults to host + path." },
      max_pages: { type: "number", description: "Max pages to crawl. Defaults to 200." },
      prefix: { type: "string", description: "Path prefix to stay under. Defaults to the entry URL's directory." },
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          text: { type: "string", required: true },
        },
      },
      render: (_args, value) => [{ type: "text", text: value.text || "" }],
    },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const result = await docsToSkill({
        url: args.url,
        outputDir: args.output_dir || ".",
        skillName: args.skill_name,
        maxPages: args.max_pages || 200,
        prefix: args.prefix,
        signal: exec?.signal,
      });
      const lines = result.pages.slice(0, 50).map((p) => `- ${p.title} -> ${p.file}`);
      return {
        text: [
          `Skill generated: ${result.skillDir} (${result.pages.length} pages under ${result.prefix}, ${result.skipped} skipped, ${result.duplicates} duplicates)`,
          ...lines,
          result.pages.length > 50 ? `- ... and ${result.pages.length - 50} more (see SKILL.md index)` : "",
          "Install it by copying the folder into the DSH skills directory, then enable it in Settings -> Skills.",
        ].filter(Boolean).join("\n"),
      };
    },
  }));
}
