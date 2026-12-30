import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { docsToSkill, htmlToMarkdown, planDocs } from "../lib/core.js";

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
