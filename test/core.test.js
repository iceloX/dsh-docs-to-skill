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
    text: async () => '<script>parent.location.href="/x/register/login.html?visit=";</script>',
  });
  await assert.rejects(
    previewPage({ url: "http://10.0.0.1/handbook/index.html", fetchImpl: loginWall }),
    /login required/,
  );
});

test("login-wall error carries code and the resolved login page URL", async () => {
  const loginWall = async () => ({
    ok: true, status: 200,
    headers: { get: () => "text/html" },
    text: async () => '<script>parent.location.href="/pdt/register/login.html?visit=";</script>',
  });
  await assert.rejects(
    previewPage({ url: "http://10.0.0.1/pdt/handbook/index.html", fetchImpl: loginWall }),
    (e) => e.code === "LOGIN_REQUIRED" && e.loginUrl === "http://10.0.0.1/pdt/register/login.html?visit=",
  );
  // A login <form> page is detected too, and 401/403 are labelled as login.
  const formWall = async () => ({
    ok: true, status: 200, headers: { get: () => "text/html" },
    text: async () => "<html><body><form action='/login'><input type='password' name='pw'></form></body></html>",
  });
  await assert.rejects(previewPage({ url: "http://10.0.0.1/pdt/", fetchImpl: formWall }), /login required/);
  const unauthorized = async () => ({ ok: false, status: 401, headers: { get: () => "" }, text: async () => "" });
  await assert.rejects(previewPage({ url: "http://10.0.0.1/pdt/", fetchImpl: unauthorized }), /HTTP 401/);
});

test("planDocs reports the login wall for the seed instead of a generic no-pages error", async () => {
  const wall = async () => ({
    ok: true, status: 200, headers: { get: () => "text/html" },
    text: async () => '<script>parent.location.href="/pdt/register/login.html";</script>',
  });
  await assert.rejects(
    planDocs({ url: "http://10.0.0.1/pdt/handbook/index.html", fetchImpl: wall }),
    (e) => e.code === "LOGIN_REQUIRED" && e.loginUrl === "http://10.0.0.1/pdt/register/login.html",
  );
});

test("testLogin tells an accessible page from a login wall", async () => {
  const ok = await testLogin({
    url: "http://10.0.0.1/pdt/handbook/index.html", headers: "Cookie: SID=x",
    fetchImpl: async () => ({ ok: true, status: 200, headers: { get: () => "text/html" }, text: async () => "<h1>Handbook</h1><p>x</p>" }),
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.title, "Handbook");
  const walled = await testLogin({
    url: "http://10.0.0.1/pdt/handbook/index.html",
    fetchImpl: async () => ({ ok: true, status: 200, headers: { get: () => "text/html" }, text: async () => '<script>location.href="/pdt/register/login.html";</script>' }),
  });
  assert.equal(walled.ok, false);
  assert.equal(walled.loginUrl, "http://10.0.0.1/pdt/register/login.html");
  const broken = await testLogin({ url: "http://10.0.0.1/pdt/", fetchImpl: async () => { throw new Error("ECONNREFUSED"); } });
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
  await previewPage({ url: "http://10.0.0.1/handbook/index.html", fetchImpl: authFetch, headers: "Cookie: SID=secret" });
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
