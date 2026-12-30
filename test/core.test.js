import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { docsToSkill, htmlToMarkdown } from "../lib/core.js";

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
