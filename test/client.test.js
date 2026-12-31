import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { previewPage } from "../lib/core.js";

// Load the classic-script client bundle the way the harness module loader
// does, with a stubbed React, to reach its pure helpers.
async function loadClient() {
  const source = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");
  let registration = null;
  const window = { __ModuleLoader__: { load: (reg) => { registration = reg; } } };
  const React = {
    createElement: () => null,
    useCallback: (fn) => fn,
    useEffect: () => {},
    useRef: () => ({ current: null }),
    useState: (init) => [typeof init === "function" ? init() : init, () => {}],
    Component: class {},
  };
  new Function("window", source)(window);
  assert.equal(registration.id, "dsh-docs-to-skill");
  return registration.factory((name) => {
    assert.equal(name, "react");
    return React;
  });
}

test("client registers apply/inject and panel id", async () => {
  const client = await loadClient();
  assert.equal(typeof client.apply, "function");
  assert.deepEqual(client.inject, ["slots", "layout"]);
  assert.equal(client.PANEL_ID, "docs-to-skill");
});

test("tree selection: group, toggle page/section, section state", async () => {
  const { groupSections, togglePage, toggleSection, sectionState } =
    (await loadClient()).__test;
  const pages = [
    { title: "Home", url: "https://example.com/docs/", section: "(root)" },
    { title: "Button", url: "https://example.com/docs/components/button/", section: "components" },
    { title: "Input", url: "https://example.com/docs/components/input/", section: "components" },
    { title: "FAQ", url: "https://example.com/docs/faq/", section: "faq" },
  ];
  const groups = groupSections(pages);
  assert.deepEqual(groups.map((g) => [g.section, g.pages.length]),
    [["(root)", 1], ["components", 2], ["faq", 1]]);

  let selected = new Set(pages.map((p) => p.url));
  assert.equal(sectionState(selected, groups[1].pages), "all");
  selected = togglePage(selected, pages[1].url);
  assert.equal(sectionState(selected, groups[1].pages), "some");
  assert.equal(selected.size, 3);
  // Partial section toggles back to all; full section toggles to none.
  selected = toggleSection(selected, groups[1].pages);
  assert.equal(sectionState(selected, groups[1].pages), "all");
  selected = toggleSection(selected, groups[1].pages);
  assert.equal(sectionState(selected, groups[1].pages), "none");
  assert.equal(selected.size, 2);
});

test("markdown preview renders heading/table/code and escapes HTML", async () => {
  const { markdownToHtml } = (await loadClient()).__test;
  const html = markdownToHtml([
    "# Button",
    "",
    "A **button** with `disabled`.",
    "",
    "| Name | Default |",
    "| --- | --- |",
    "| disabled | false |",
    "",
    "```",
    "<script>alert(1)</script>",
    "```",
    "",
    "- one",
    "- two",
  ].join("\n"));
  assert.match(html, /<h1>Button<\/h1>/);
  assert.match(html, /<strong>button<\/strong>/);
  assert.match(html, /<code>disabled<\/code>/);
  assert.match(html, /<th>Name<\/th>/);
  assert.match(html, /<td>false<\/td>/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /<li>one<\/li>/);
});

test("markdown images resolve relative paths through the asset proxy", async () => {
  const { markdownToHtml } = (await loadClient()).__test;
  const opts = { baseUrl: "http://10.0.0.1/pdt/library/guide/start.md", cookie: "SID=x" };
  const html = markdownToHtml(
    "![流程图](image-20230313140003796.png)\n\n![绝对](http://10.0.0.1/pic.png)", opts);
  // Relative targets resolve against the chapter URL and load via /asset.
  const m = html.match(/<img src="([^"]+)" alt="流程图"/);
  assert.ok(m, html);
  const proxied = m[1];
  assert.ok(proxied.includes("api/docs-to-skill/asset?url="), proxied);
  assert.ok(proxied.includes("http%3A%2F%2F10.0.0.1%2Fpdt%2Flibrary%2Fguide%2Fimage-20230313140003796.png"), proxied);
  assert.ok(proxied.includes("cookie=SID%3Dx"), proxied);
  assert.match(html, /alt="绝对"/);
  // Without a baseUrl (unit use) images stay as bracketed text.
  const plain = markdownToHtml("![图](a.png)");
  assert.doesNotMatch(plain, /<img /);
});

test("panel state round-trips through sessionStorage serialization", async () => {
  const { serializePanel, deserializePanel } = (await loadClient()).__test;
  const state = {
    url: "https://example.com/docs/", skillName: "example", outputDir: "",
    selected: new Set(["https://example.com/docs/a/", "https://example.com/docs/b/"]),
    plan: { total: 2, pages: [{ url: "https://example.com/docs/a/" }] },
    job: { id: "1", done: 2, total: 2, finished: true, result: { pages: 2 } },
    preview: null, activeUrl: "", message: "done", error: "",
  };
  const restored = deserializePanel(serializePanel(state));
  assert.equal(restored.url, state.url);
  assert.equal(restored.skillName, "example");
  assert.ok(restored.selected instanceof Set);
  assert.deepEqual([...restored.selected], [...state.selected]);
  assert.equal(restored.plan.total, 2);
  assert.equal(restored.job.finished, true);
  // Garbage / missing input must not throw; the panel just starts empty.
  assert.equal(deserializePanel(null), null);
  assert.equal(deserializePanel("not json"), null);
  assert.equal(deserializePanel('"str"'), null);
});

test("previewPage returns title + markdown without writing", async () => {
  const fetchImpl = async () => ({
    ok: true, status: 200,
    headers: { get: () => "text/html" },
    text: async () => "<html><body><main><h1>Button</h1><p>A button.</p></main></body></html>",
  });
  const page = await previewPage({ url: "https://example.com/docs/button/", fetchImpl });
  assert.equal(page.title, "Button");
  assert.match(page.markdown, /A button\./);
});

test("raw HTML anchors and imgs in chapters become markdown links/images", async () => {
  const { markdownToHtml } = (await loadClient()).__test;
  const md = "7.x：交互数据：<a href='http://10.0.0.1/handbook/index.html?file=guide/x'>工程指南-四</a>\n\n<img src='pic.png'>";
  const html = markdownToHtml(md, { baseUrl: "http://10.0.0.1/handbook/library/guide/a.md", cookie: "SID=x" });
  assert.match(html, /<a href="http:\/\/10\.0\.0\.1\/handbook\/index\.html\?file=guide\/x" target="_blank" rel="noreferrer">工程指南-四<\/a>/);
  assert.match(html, /<img src="api\/docs-to-skill\/asset\?url=/);
  assert.doesNotMatch(html, /&lt;a /);
  // Escaping still applies to normal text (no HTML injection via the attr).
  assert.match(markdownToHtml("<a href='x'><script>alert(1)</script></a>"), /&lt;script&gt;/);
});
