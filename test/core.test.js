import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { defaultSkillsDir, docsToSkill, htmlToMarkdown, parseHeaders, planDocs, previewPage, testLogin } from "../lib/core.js";

const PAGES = {
  "https://example.com/docs/": `<html><head><title>Docs</title></head><body>
    <nav><a href="/docs/nav-only/">nav</a></nav>
    <main><h1>Docs Home</h1><p>Welcome. See <a href="/docs/button/">Button</a> and
    <a href="https://other.example/x">external</a>.</p></main></body></html>`,
  "https://example.com/docs/button/": `<html><body><main><h1>Button</h1>
    <p>A button.</p><table><tr><th>Name</th><th>Default</th></tr>
    <tr><td>disabled</td><td>false</td></tr></table>
    <pre><code>&lt;button&gt;OK&lt;/button&gt;</code></pre></main></body></html>`,
};

const fakeFetch = async (url) => {
  const body = PAGES[url];
  return {
    ok: Boolean(body), status: body ? 200 : 404,
    headers: { get: () => "text/html" },
    text: async () => body || "",
  };
};

test("htmlToMarkdown keeps tables and code, drops nav", () => {
  const md = htmlToMarkdown(PAGES["https://example.com/docs/button/"], "https://example.com/docs/button/");
  assert.match(md, /\| Name \| Default \|/);
  assert.match(md, /disabled/);
  assert.match(md, /```/);
});

test("docsToSkill crawls same-prefix only and writes index + references", async () => {
  const out = await mkdtemp(path.join(tmpdir(), "d2s-"));
  const r = await docsToSkill({ url: "https://example.com/docs/", outputDir: out, skillName: "example-docs", fetchImpl: fakeFetch });
  assert.equal(r.pages.length, 2);
  const skill = await readFile(path.join(r.skillDir, "SKILL.md"), "utf8");
  assert.match(skill, /name: example-docs/);
  assert.match(skill, /references\/button\.md/);
  const refs = await readdir(path.join(r.skillDir, "references"));
  assert.deepEqual(refs.sort(), ["button.md", "index.md"]);
});

import { autoPrefix } from "../lib/core.js";
test("autoPrefix widens leaf section to sibling parent", () => {
  assert.equal(autoPrefix("/docs/frame/", ["/docs/components/datagrid/","/docs/guide/","/docs/faq/"]), "/docs/");
  assert.equal(autoPrefix("/docs/", ["/docs/a/","/docs/b/"]), "/docs/");
});

const SITE = {
  "https://example.com/docs/": `<html><body><main><h1>Docs Home</h1><p>Start:
    <a href="/docs/guide/intro/">Intro</a> <a href="/docs/components/button/">Button</a>
    <a href="/docs/faq/">FAQ</a></p></main></body></html>`,
  "https://example.com/docs/guide/intro/": `<html><body><main><h1>Intro</h1>
    <p>Getting started. Next: <a href="/docs/guide/advanced/">Advanced</a></p></main></body></html>`,
  "https://example.com/docs/guide/advanced/": `<html><body><main><h1>Advanced</h1><p>Deep dive.</p></main></body></html>`,
  "https://example.com/docs/components/button/": `<html><body><main><h1>Button</h1><p>A button.</p></main></body></html>`,
  "https://example.com/docs/faq/": `<html><body><main><h1>FAQ</h1><p>Questions.</p></main></body></html>`,
};
const siteFetch = async (url) => {
  const body = SITE[url];
  return {
    ok: Boolean(body), status: body ? 200 : 404,
    headers: { get: () => "text/html" },
    text: async () => body || "",
  };
};

test("planDocs builds a directory tree with sections, writes nothing", async () => {
  const plan = await planDocs({ url: "https://example.com/docs/", fetchImpl: siteFetch });
  assert.equal(plan.prefix, "/docs/");
  assert.equal(plan.total, 5);
  assert.deepEqual(plan.sections, { "(root)": 1, guide: 2, components: 1, faq: 1 });
  assert.match(plan.tree, /https:\/\/example\.com\/docs\/ \(5 pages\)/);
  assert.match(plan.tree, /guide\/ \(2 pages\)/);
  assert.match(plan.tree, /Intro — \/docs\/guide\/intro\//);
  assert.match(plan.tree, /Button — \/docs\/components\/button\//);
  const intro = plan.pages.find((p) => p.title === "Intro");
  assert.equal(intro.section, "guide");
  assert.equal(intro.depth, 1);
  assert.equal(plan.pages.find((p) => p.title === "Advanced").depth, 2);
});

test("docsToSkill excludeSections drops a whole section", async () => {
  const out = await mkdtemp(path.join(tmpdir(), "d2s-"));
  const r = await docsToSkill({
    url: "https://example.com/docs/", outputDir: out, skillName: "example-docs",
    fetchImpl: siteFetch, excludeSections: ["faq", "components"],
  });
  assert.deepEqual(r.pages.map((p) => p.title).sort(), ["Advanced", "Docs Home", "Intro"]);
  assert.ok(r.excluded >= 2);
  const skill = await readFile(path.join(r.skillDir, "SKILL.md"), "utf8");
  assert.match(skill, /excluded \d+ \(sections: faq, components\)/);
  assert.doesNotMatch(skill, /FAQ/);
});

test("docsToSkill include pulls only confirmed pages, no link expansion", async () => {
  const out = await mkdtemp(path.join(tmpdir(), "d2s-"));
  const r = await docsToSkill({
    url: "https://example.com/docs/", outputDir: out, skillName: "example-docs",
    fetchImpl: siteFetch,
    include: ["https://example.com/docs/guide/intro/", "https://example.com/docs/components/button/"],
  });
  // Intro links to Advanced, but include mode must not expand beyond the list.
  assert.deepEqual(r.pages.map((p) => p.title).sort(), ["Button", "Intro"]);
  const refs = await readdir(path.join(r.skillDir, "references"));
  assert.equal(refs.length, 2);
});

// amWiki-style handbook: index.html is an SPA shell (one shared site title),
// chapters are .md files reached via #file= routes, direct .md links, and a
// $navigation.md the shell loads with JS.
const HANDBOOK = {
  "https://example.com/handbook/index.html": `<html><head><title>Example Handbook</title></head><body>
    <nav><a href="index.html#file=guide/start">Start</a>
    <a href="#file=guide/install">Install</a>
    <a href="index.html#file=guide/start">Start again</a>
    <a href="library/api/reference.md">API Reference</a></nav>
    <main><h1>Example Handbook</h1></main></body></html>`,
  "https://example.com/handbook/library/guide/start.md":
    "# Getting Started\n\nWelcome. Next: [Install](install.md).\n",
  "https://example.com/handbook/library/guide/install.md":
    "# Installation\n\nRun the installer.\n",
  "https://example.com/handbook/library/api/reference.md":
    "# API Reference\n\n| Name | Type |\n| --- | --- |\n| id | string |\n",
};
const handbookFetch = (seenHeaders) => async (url, init) => {
  seenHeaders?.push(init?.headers || {});
  const body = HANDBOOK[url];
  return {
    ok: Boolean(body), status: body ? 200 : 404,
    headers: { get: () => url.endsWith(".md") ? "text/markdown" : "text/html" },
    text: async () => body || "",
  };
};

test("planDocs expands amWiki #file= routes to .md chapters, titles distinct", async () => {
  const headers = [];
  const plan = await planDocs({
    url: "https://example.com/handbook/index.html",
    fetchImpl: handbookFetch(headers),
    cookie: "session=abc123",
  });
  // Shell itself is not a page; duplicate #file= links collapse.
  assert.equal(plan.total, 3);
  assert.deepEqual(plan.pages.map((p) => p.title).sort(),
    ["API Reference", "Install", "Start"]);
  assert.equal(new Set(plan.pages.map((p) => p.title)).size, 3);
  assert.ok(plan.pages.every((p) => p.url.endsWith(".md") && p.kind === "markdown"));
  assert.deepEqual(plan.sections, { guide: 2, api: 1 });
  assert.match(plan.tree, /guide\/ \(2 pages\)/);
  // Cookie reaches every fetch (shell, navigation probe, chapters).
  assert.ok(headers.length >= 3);
  assert.ok(headers.every((h) => h.cookie === "session=abc123"));
});

test("planDocs finds chapters via $navigation.md when the shell has no links", async () => {
  const pages = {
    ...HANDBOOK,
    "https://example.com/handbook/index.html":
      `<html><head><title>Example Handbook</title></head><body><div id="app"></div>
       <script src="amWiki.js"></script></body></html>`,
    "https://example.com/handbook/library/$navigation.md": [
      "# Example Handbook",
      "- [Start](?file=guide/start)",
      "- [Install](?file=guide/install)",
      "- [API Reference](?file=api/reference)",
    ].join("\n"),
  };
  const fetchImpl = async (url) => {
    const body = pages[url];
    return {
      ok: Boolean(body), status: body ? 200 : 404,
      headers: { get: () => url.endsWith(".md") ? "text/markdown" : "text/html" },
      text: async () => body || "",
    };
  };
  const plan = await planDocs({ url: "https://example.com/handbook/index.html", fetchImpl });
  assert.equal(plan.total, 3);
  assert.deepEqual(plan.pages.map((p) => p.title).sort(),
    ["API Reference", "Install", "Start"]);
});

test("previewPage returns raw markdown for .md and #file= URLs, with cookie", async () => {
  const headers = [];
  const fetchImpl = handbookFetch(headers);
  const direct = await previewPage({
    url: "https://example.com/handbook/library/guide/start.md",
    fetchImpl, cookie: "Cookie: session=abc123",
  });
  assert.equal(direct.title, "Getting Started");
  assert.match(direct.markdown, /^# Getting Started/);
  const routed = await previewPage({
    url: "https://example.com/handbook/index.html#file=guide/install",
    fetchImpl, cookie: "session=abc123",
  });
  assert.equal(routed.url, "https://example.com/handbook/library/guide/install.md");
  assert.equal(routed.title, "Installation");
  assert.ok(headers.every((h) => h.cookie === "session=abc123"));
});

test("docsToSkill generates from confirmed .md chapters without the shell", async () => {
  const out = await mkdtemp(path.join(tmpdir(), "d2s-"));
  const plan = await planDocs({
    url: "https://example.com/handbook/index.html",
    fetchImpl: handbookFetch(),
  });
  const r = await docsToSkill({
    url: "https://example.com/handbook/index.html",
    outputDir: out, skillName: "example-handbook",
    fetchImpl: handbookFetch(),
    include: plan.pages.map((p) => p.url),
    cookie: "session=abc123",
  });
  assert.equal(r.pages.length, 3);
  const refs = await readdir(path.join(r.skillDir, "references"));
  assert.equal(refs.length, 3);
  const skill = await readFile(path.join(r.skillDir, "SKILL.md"), "utf8");
  assert.doesNotMatch(skill, /Example Handbook \(/);
  const start = await readFile(path.join(r.skillDir, "references", "guide-start.md"), "utf8");
  assert.match(start, /^# Getting Started/);
});

// amWiki canonical entry form: index.html?file=000-Index/001-todo, where the
// file value is the path under library/ without .md. The shell has no
// chapter links; the tree comes from library/$navigation.md.
const QUERY_HANDBOOK = {
  "https://example.com/handbook/index.html":
    `<html><head><title>Example Handbook</title></head><body><div id="app"></div>
     <script src="amWiki.js"></script></body></html>`,
  "https://example.com/handbook/library/$navigation.md": [
    "# Example Handbook",
    "- [Todo](?file=000-Index/001-todo)",
    "- [Start](?file=guide/start)",
    "- [Install](index.html?file=guide/install)",
  ].join("\n"),
  "https://example.com/handbook/library/000-Index/001-todo.md":
    "# Todo List\n\nFirst chapter.\n",
  "https://example.com/handbook/library/guide/start.md":
    "# Getting Started\n\nNext: [Install](?file=guide/install) and [Todo](?file=000-Index/001-todo).\n",
  "https://example.com/handbook/library/guide/install.md":
    "# Installation\n\nRun the installer.\n",
};
const queryHandbookFetch = (seen) => async (url, init) => {
  seen?.push({ url, cookie: init?.headers?.cookie });
  const body = QUERY_HANDBOOK[url];
  return {
    ok: Boolean(body), status: body ? 200 : 404,
    headers: { get: () => url.endsWith(".md") ? "text/markdown" : "text/html" },
    text: async () => body || "",
  };
};

test("planDocs recognizes ?file= entry, builds tree from $navigation.md", async () => {
  const seen = [];
  const plan = await planDocs({
    url: "https://example.com/handbook/index.html?file=000-Index/001-todo",
    fetchImpl: queryHandbookFetch(seen),
    cookie: "session=abc123",
  });
  assert.equal(plan.total, 3);
  assert.deepEqual(plan.pages.map((p) => p.title).sort(),
    ["Install", "Start", "Todo"]);
  assert.ok(plan.pages.every((p) => p.url.endsWith(".md") && p.kind === "markdown"));
  assert.deepEqual(plan.sections, { "000-Index": 1, guide: 2 });
  // Seed normalized to the plain shell; navigation read before chapters,
  // cookie on every request.
  assert.equal(seen[0].url, "https://example.com/handbook/index.html");
  assert.equal(seen[1].url, "https://example.com/handbook/library/$navigation.md");
  assert.ok(seen.every((s) => s.cookie === "session=abc123"));
});

test("previewPage expands ?file= routes to the library .md chapter", async () => {
  const seen = [];
  const routed = await previewPage({
    url: "https://example.com/handbook/index.html?file=000-Index/001-todo",
    fetchImpl: queryHandbookFetch(seen),
    cookie: "session=abc123",
  });
  assert.equal(routed.url,
    "https://example.com/handbook/library/000-Index/001-todo.md");
  assert.equal(routed.title, "Todo List");
  assert.match(routed.markdown, /^# Todo List/);
  assert.ok(seen.every((s) => s.cookie === "session=abc123"));
});

test("parseHeaders accepts a bare cookie value or one 'Header: value' per line", () => {
  assert.deepEqual(parseHeaders(""), {});
  assert.deepEqual(parseHeaders("JSESSIONID=abc; token=xyz"), { cookie: "JSESSIONID=abc; token=xyz" });
  assert.deepEqual(
    parseHeaders("Cookie: a=1; b=2\nAuthorization: Bearer t\nX-Custom: v"),
    { cookie: "a=1; b=2", authorization: "Bearer t", "x-custom": "v" },
  );
});

test("a 200 page that only redirects to login is reported as login required", async () => {
  const loginWall = async () => ({
    ok: true, status: 200,
    headers: { get: () => "text/html" },
    text: async () => '<script>parent.location.href="/register/login.html?visit=";</script>',
  });
  await assert.rejects(
    previewPage({ url: "https://example.com/handbook/index.html", fetchImpl: loginWall }),
    /login required/,
  );
});

test("login-wall error carries code and the resolved login page URL", async () => {
  const loginWall = async () => ({
    ok: true, status: 200,
    headers: { get: () => "text/html" },
    text: async () => '<script>parent.location.href="/register/login.html?visit=";</script>',
  });
  await assert.rejects(
    previewPage({ url: "https://example.com/handbook/index.html", fetchImpl: loginWall }),
    (e) => e.code === "LOGIN_REQUIRED" && e.loginUrl === "https://example.com/register/login.html?visit=",
  );
  // A login <form> page is detected too, and 401/403 are labelled as login.
  const formWall = async () => ({
    ok: true, status: 200, headers: { get: () => "text/html" },
    text: async () => "<html><body><form action='/login'><input type='password' name='pw'></form></body></html>",
  });
  await assert.rejects(previewPage({ url: "https://example.com/docs/", fetchImpl: formWall }), /login required/);
  const unauthorized = async () => ({ ok: false, status: 401, headers: { get: () => "" }, text: async () => "" });
  await assert.rejects(previewPage({ url: "https://example.com/docs/", fetchImpl: unauthorized }), /HTTP 401/);
});

test("planDocs reports the login wall for the seed instead of a generic no-pages error", async () => {
  const wall = async () => ({
    ok: true, status: 200, headers: { get: () => "text/html" },
    text: async () => '<script>parent.location.href="/register/login.html";</script>',
  });
  await assert.rejects(
    planDocs({ url: "https://example.com/handbook/index.html", fetchImpl: wall }),
    (e) => e.code === "LOGIN_REQUIRED" && e.loginUrl === "https://example.com/register/login.html",
  );
});

test("testLogin tells an accessible page from a login wall", async () => {
  const ok = await testLogin({
    url: "https://example.com/handbook/index.html", headers: "Cookie: SID=x",
    fetchImpl: async () => ({ ok: true, status: 200, headers: { get: () => "text/html" }, text: async () => "<h1>Handbook</h1><p>x</p>" }),
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.title, "Handbook");
  const walled = await testLogin({
    url: "https://example.com/handbook/index.html",
    fetchImpl: async () => ({ ok: true, status: 200, headers: { get: () => "text/html" }, text: async () => '<script>location.href="/register/login.html";</script>' }),
  });
  assert.equal(walled.ok, false);
  assert.equal(walled.loginUrl, "https://example.com/register/login.html");
  const broken = await testLogin({ url: "https://example.com/docs/", fetchImpl: async () => { throw new Error("ECONNREFUSED"); } });
  assert.equal(broken.ok, false);
  assert.match(broken.error, /ECONNREFUSED/);
});

test("headers are forwarded to every fetch so authenticated sites can be crawled", async () => {
  const seen = [];
  const authFetch = async (url, init) => {
    seen.push(init?.headers?.cookie);
    return {
      ok: true, status: 200,
      headers: { get: () => "text/html" },
      text: async () => `<html><body><main><h1>Page</h1><p>Body.</p></main></body></html>`,
    };
  };
  await previewPage({ url: "https://example.com/handbook/index.html", fetchImpl: authFetch, headers: "Cookie: SID=secret" });
  assert.deepEqual(seen, ["SID=secret"]);
});

test("defaultSkillsDir honors DSH_HOME, defaulting under .dsh/skills", () => {
  const prev = process.env.DSH_HOME;
  try {
    process.env.DSH_HOME = path.join(tmpdir(), "dsh-home-test");
    assert.equal(defaultSkillsDir(), path.join(tmpdir(), "dsh-home-test", "skills"));
    delete process.env.DSH_HOME;
    assert.match(defaultSkillsDir(), /\.dsh[\\/]skills$/);
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prev;
  }
});
