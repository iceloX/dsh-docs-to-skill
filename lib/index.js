// DSH (DeepSeek Harness) plugin entry: registers docs_plan + docs_to_skill
// tools, plus /api/docs-to-skill/* routes the browser panel (lib/client.js)
// talks to. Routes go through the host `connection` service so the harness
// trust fence + browser cookie check apply; resolved defensively so profiles
// without the web app still get the tools.
// Three-stage flow: docs_plan builds a directory tree for the user to
// confirm, then docs_to_skill pulls the confirmed pages and writes the skill.
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { defaultSkillsDir, docsToSkill, planDocs, previewPage, testLogin } from "./core.js";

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
      headers: { type: "string", description: "Extra request headers for sites that need login, e.g. 'Cookie: JSESSIONID=...' or 'Authorization: Bearer ...'. One header per line, or a bare cookie value." },
    },
    output,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const plan = await planDocs({
        url: args.url,
        maxPages: args.max_pages || 200,
        prefix: args.prefix,
        cookie: args.cookie,
        headers: args.headers,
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
      output_dir: { type: "string", description: "Directory to write the skill folder into. Defaults to the DSH skills directory (~/.dsh/skills)." },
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
      headers: { type: "string", description: "Extra request headers for sites that need login, e.g. 'Cookie: JSESSIONID=...' or 'Authorization: Bearer ...'. One header per line, or a bare cookie value." },
    },
    output,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const result = await docsToSkill({
        url: args.url,
        outputDir: args.output_dir || defaultSkillsDir(),
        skillName: args.skill_name,
        maxPages: args.max_pages || 200,
        prefix: args.prefix,
        include: args.include,
        excludeSections: args.exclude_sections,
        cookie: args.cookie,
        headers: args.headers,
        signal: exec?.signal,
      });
      const lines = result.pages.slice(0, 50).map((p) => `- ${p.title} -> ${p.file}`);
      return {
        text: [
          `Skill generated: ${result.skillDir} (${result.pages.length} pages under ${result.prefix}, ${result.skipped} skipped, ${result.duplicates} duplicates, ${result.excluded} excluded)`,
          ...lines,
          result.pages.length > 50 ? `- ... and ${result.pages.length - 50} more (see SKILL.md index)` : "",
          "Generated under the DSH skills directory by default; if it is not listed yet, enable it in Settings -> Skills.",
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
  // Structured failure: a login wall carries code + loginUrl so the panel can
  // offer to open the login page instead of just showing text.
  const fail = (error, statusCode = 400) =>
    json({
      ok: false, error: error?.message ?? String(error),
      ...(error?.code === "LOGIN_REQUIRED" ? { code: "LOGIN_REQUIRED", loginUrl: error.loginUrl } : {}),
    }, statusCode);
  const body = async (request) => (await request.json().catch(() => ({}))) ?? {};

  const routes = [
    {
      // Probe with the pasted Cookie: tells the panel whether login is done.
      path: `${ROUTE}/test-login`, methods: ["POST"], requestBody: "buffered",
      fetch: async (request) => {
        try {
          const b = await body(request);
          return json({ ok: true, ...(await testLogin({ url: b.url, cookie: b.cookie || undefined, headers: b.headers, signal: request.signal })) });
        } catch (error) { return fail(error); }
      },
    },
    {
      // Open the site's login page in the user's system browser.
      path: `${ROUTE}/open-login`, methods: ["POST"], requestBody: "buffered",
      fetch: async (request) => {
        try {
          const b = await body(request);
          const target = new URL(String(b.url || ""));
          if (!/^https?:$/.test(target.protocol)) return fail(new Error("only http(s) URLs can be opened"));
          // explorer.exe <url> opens a File Explorer window on Windows instead
          // of the browser; cmd start targets the default browser reliably.
          const cmd = process.platform === "win32" ? "cmd.exe"
            : process.platform === "darwin" ? "open" : "xdg-open";
          const args = process.platform === "win32" ? ["/c", "start", "", target.href]
            : [target.href];
          const child = spawn(cmd, args, { detached: true, stdio: "ignore", windowsVerbatimArguments: false });
          child.on("error", () => {});
          child.unref();
          return json({ ok: true, url: target.href });
        } catch (error) { return fail(error); }
      },
    },
    {
      path: `${ROUTE}/plan`, methods: ["POST"], requestBody: "buffered",
      fetch: async (request) => {
        try {
          const b = await body(request);
          const plan = await planDocs({
            url: b.url, prefix: b.prefix || undefined,
            maxPages: b.maxPages || 200, cookie: b.cookie || undefined,
            headers: b.headers, signal: request.signal,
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
          return json({ ok: true, ...(await previewPage({ url: b.url, cookie: b.cookie || undefined, headers: b.headers, signal: request.signal })) });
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
            outputDir: b.outputDir || defaultSkillsDir(),
            skillName: b.skillName || undefined,
            maxPages: b.maxPages || 200,
            prefix: b.prefix || undefined,
            include: b.include?.length ? b.include : undefined,
            cookie: b.cookie || undefined,
            headers: b.headers,
            onPage: (_page, count) => { job.done = count; },
          }).then((result) => {
            job.result = {
              skillDir: result.skillDir, skillName: result.skillName,
              pages: result.pages.length, skipped: result.skipped,
              duplicates: result.duplicates, excluded: result.excluded,
            };
          }).catch((error) => {
            job.error = error?.message ?? String(error);
            if (error?.code === "LOGIN_REQUIRED") { job.code = error.code; job.loginUrl = error.loginUrl; }
          })
            .finally(() => {
              // The job is over once every selected page has been processed,
              // including skipped and duplicate ones, so done == total.
              if (job.total > 0) job.done = job.total;
              job.finished = true;
            });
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
    {
      // Read back the SKILL.md a finished job generated, for the "查看 SKILL" button.
      path: `${ROUTE}/skill-md`, methods: ["GET"], requestBody: "buffered",
      fetch: async (request) => {
        try {
          const id = new URL(request.url).searchParams.get("id");
          const job = jobs.get(id);
          if (!job) return fail(new Error("unknown job"), 404);
          if (!job.result?.skillDir) return fail(new Error("job has no generated skill"), 404);
          const file = path.join(job.result.skillDir, "SKILL.md");
          const markdown = await readFile(file, "utf8");
          return json({ ok: true, path: file, markdown });
        } catch (error) { return fail(error); }
      },
    },
    {
      // Open the generated skill folder in the OS file manager ("打开目录" button).
      path: `${ROUTE}/open-dir`, methods: ["POST"], requestBody: "buffered",
      fetch: async (request) => {
        try {
          const b = await body(request);
          const job = jobs.get(b.id);
          if (!job?.result?.skillDir) return fail(new Error("job has no generated skill"), 404);
          const dir = job.result.skillDir;
          const cmd = process.platform === "win32" ? "explorer.exe"
            : process.platform === "darwin" ? "open" : "xdg-open";
          const child = spawn(cmd, [dir], { detached: true, stdio: "ignore" });
          child.on("error", () => {});
          child.unref();
          return json({ ok: true, dir });
        } catch (error) { return fail(error); }
      },
    },
    {
      // Proxy a chapter image with the pasted Cookie: panel <img> requests
      // carry no intranet session, so preview images must be fetched here.
      path: `${ROUTE}/asset`, methods: ["GET"], requestBody: "buffered",
      fetch: async (request) => {
        try {
          const q = new URL(request.url).searchParams;
          const target = new URL(q.get("url") || "");
          if (!/^https?:$/.test(target.protocol)) return fail(new Error("only http(s) URLs"));
          const cookie = (q.get("cookie") || "").trim();
          const res = await fetch(target.href, {
            signal: request.signal, redirect: "follow",
            headers: {
              "user-agent": "dsh-docs-to-skill/0.4 (+https://github.com/iceloX/dsh-docs-to-skill)",
              ...(cookie ? { cookie } : {}),
            },
          });
          if (!res.ok) return fail(new Error("asset HTTP " + res.status), 502);
          const type = res.headers.get("content-type") || "application/octet-stream";
          if (!/^image\//i.test(type)) return fail(new Error("not an image: " + type), 502);
          return new Response(res.body, {
            status: 200,
            headers: { "content-type": type, "cache-control": "private, max-age=3600" },
          });
        } catch (error) { return fail(error); }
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
