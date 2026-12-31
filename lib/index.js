// DSH (DeepSeek Harness) plugin entry: registers docs_plan + docs_to_skill
// tools, plus /api/docs-to-skill/* routes the browser panel (lib/client.js)
// talks to. Routes go through the host `connection` service so the harness
// trust fence + browser cookie check apply; resolved defensively so profiles
// without the web app still get the tools.
// Three-stage flow: docs_plan builds a directory tree for the user to
// confirm, then docs_to_skill pulls the confirmed pages and writes the skill.
import { defineTool } from "@deepseek-ai/dsh-tools";
import { docsToSkill, planDocs, previewPage } from "./core.js";

export const name = "dsh-docs-to-skill";
export const inject = ["tools"];

const output = {
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      text: { type: "string", required: true },
    },
  },
  render: (_args, value) => [{ type: "text", text: value.text || "" }],
};

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: "docs_plan",
    description:
      "Stage 1 of turning docs into a skill: visit a documentation website and return its " +
      "directory tree (sections, page titles, page counts) WITHOUT writing anything. " +
      "Always call this first and show the tree to the user for confirmation. Only after the " +
      "user confirms the scope, call docs_to_skill, passing include (confirmed page URLs) " +
      "and/or exclude_sections (section names to drop).",
    parameters: {
      url: { type: "string", required: true, description: "Docs entry URL, e.g. https://example.com/docs/" },
      max_pages: { type: "number", description: "Max pages to discover. Defaults to 200." },
      prefix: { type: "string", description: "Path prefix to stay under. Defaults to the entry URL's directory (auto-widened to sibling sections)." },
      cookie: { type: "string", description: "Optional Cookie header value for login-protected docs, only when the user provides it. Sent only to the docs site, never stored." },
    },
    output,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const plan = await planDocs({
        url: args.url,
        maxPages: args.max_pages || 200,
        prefix: args.prefix,
        cookie: args.cookie,
        signal: exec?.signal,
      });
      return {
        text: [
          plan.tree,
          "",
          `Total ${plan.total} pages under ${plan.prefix}. Show this tree to the user and ask which sections to keep.`,
          "After confirmation, call docs_to_skill with include=[confirmed page URLs] or exclude_sections=[section names to drop].",
          plan.skippedUrls.length ? `Unreachable during planning: ${plan.skippedUrls.slice(0, 10).join("; ")}` : "",
        ].filter(Boolean).join("\n"),
      };
    },
  }));

  ctx.tools.register(defineTool({
    name: "docs_to_skill",
    description:
      "Stage 2+3 of turning docs into a skill: pull documentation pages and generate an Agent " +
      "Skill (SKILL.md index plus references/*.md, one file per page). Before calling this, " +
      "call docs_plan first and show the directory tree to the user for confirmation; then pass " +
      "include (the confirmed page URLs) and/or exclude_sections (section names to drop). " +
      "Without include/exclude_sections it crawls everything under the prefix. " +
      "Only crawl sites the user points at; intranet docs work when this machine can reach them.",
    parameters: {
      url: { type: "string", required: true, description: "Docs entry URL, e.g. https://example.com/docs/" },
      output_dir: { type: "string", description: "Directory to write the skill folder into. Defaults to current directory." },
      skill_name: { type: "string", description: "Skill folder/name. Defaults to host + path." },
      max_pages: { type: "number", description: "Max pages to crawl. Defaults to 200." },
      prefix: { type: "string", description: "Path prefix to stay under. Defaults to the entry URL's directory." },
      include: {
        type: "array", items: { type: "string" },
        description: "Confirmed page URLs from docs_plan; only these pages are pulled (no link expansion).",
      },
      exclude_sections: {
        type: "array", items: { type: "string" },
        description: "Section names from the docs_plan tree to drop entirely, e.g. [\"faq\", \"changelog\"].",
      },
      cookie: { type: "string", description: "Optional Cookie header value for login-protected docs, only when the user provides it. Sent only to the docs site, never stored." },
    },
    output,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const result = await docsToSkill({
        url: args.url,
        outputDir: args.output_dir || ".",
        skillName: args.skill_name,
        maxPages: args.max_pages || 200,
        prefix: args.prefix,
        include: args.include,
        excludeSections: args.exclude_sections,
        cookie: args.cookie,
        signal: exec?.signal,
      });
      const lines = result.pages.slice(0, 50).map((p) => `- ${p.title} -> ${p.file}`);
      return {
        text: [
          `Skill generated: ${result.skillDir} (${result.pages.length} pages under ${result.prefix}, ${result.skipped} skipped, ${result.duplicates} duplicates, ${result.excluded} excluded)`,
          ...lines,
          result.pages.length > 50 ? `- ... and ${result.pages.length - 50} more (see SKILL.md index)` : "",
          "Install it by copying the folder into the DSH skills directory, then enable it in Settings -> Skills.",
        ].filter(Boolean).join("\n"),
      };
    },
  }));
  registerPanelRoutes(ctx);
}

// ------------------------------------------------------------------ panel --
// HTTP routes for the browser half. Shape follows the host connection
// service: connection.fetch.register({ path, methods, requestBody, fetch })
// where fetch receives a web Request and returns a web Response.
const ROUTE = "/api/docs-to-skill";
const jobs = new Map(); // id -> {done,total,finished,result,error}
let jobSeq = 0;

function registerPanelRoutes(ctx) {
  const json = (value, statusCode = 200) =>
    new Response(JSON.stringify(value), {
      status: statusCode,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });
  const fail = (error, statusCode = 400) =>
    json({ ok: false, error: error?.message ?? String(error) }, statusCode);
  const body = async (request) => (await request.json().catch(() => ({}))) ?? {};

  const routes = [
    {
      path: `${ROUTE}/plan`, methods: ["POST"], requestBody: "buffered",
      fetch: async (request) => {
        try {
          const b = await body(request);
          const plan = await planDocs({
            url: b.url, prefix: b.prefix || undefined,
            maxPages: b.maxPages || 200, cookie: b.cookie || undefined,
            signal: request.signal,
          });
          return json({ ok: true, ...plan });
        } catch (error) { return fail(error); }
      },
    },
    {
      path: `${ROUTE}/preview`, methods: ["POST"], requestBody: "buffered",
      fetch: async (request) => {
        try {
          const b = await body(request);
          return json({ ok: true, ...(await previewPage({ url: b.url, cookie: b.cookie || undefined, signal: request.signal })) });
        } catch (error) { return fail(error); }
      },
    },
    {
      // Starts generation in the background; panel polls /generate-status.
      path: `${ROUTE}/generate`, methods: ["POST"], requestBody: "buffered",
      fetch: async (request) => {
        try {
          const b = await body(request);
          if (!b.url) throw new Error("url is required");
          const id = String(++jobSeq);
          const job = { done: 0, total: b.include?.length || 0, finished: false, result: null, error: null };
          jobs.set(id, job);
          docsToSkill({
            url: b.url,
            outputDir: b.outputDir || ".",
            skillName: b.skillName || undefined,
            maxPages: b.maxPages || 200,
            prefix: b.prefix || undefined,
            include: b.include?.length ? b.include : undefined,
            cookie: b.cookie || undefined,
            onPage: (_page, count) => { job.done = count; },
          }).then((result) => {
            job.result = {
              skillDir: result.skillDir, skillName: result.skillName,
              pages: result.pages.length, skipped: result.skipped,
              duplicates: result.duplicates, excluded: result.excluded,
            };
          }).catch((error) => { job.error = error?.message ?? String(error); })
            .finally(() => { job.finished = true; });
          return json({ ok: true, jobId: id, total: job.total });
        } catch (error) { return fail(error); }
      },
    },
    {
      path: `${ROUTE}/generate-status`, methods: ["GET"], requestBody: "buffered",
      fetch: async (request) => {
        const id = new URL(request.url).searchParams.get("id");
        const job = jobs.get(id);
        if (!job) return fail(new Error("unknown job"), 404);
        return json({ ok: true, ...job });
      },
    },
  ];

  try {
    const connection = ctx.get?.("connection") ?? ctx.connection;
    if (!connection?.fetch?.register) {
      console.warn("[dsh-docs-to-skill] connection service unavailable — panel routes not registered (tools still work)");
      return;
    }
    for (const route of routes) {
      try { connection.fetch.register(route); }
      catch (error) { console.warn("[dsh-docs-to-skill] route registration failed:", route.path, error?.message ?? error); }
    }
  } catch (error) {
    console.warn("[dsh-docs-to-skill] panel routes not registered:", error?.message ?? error);
  }
}
