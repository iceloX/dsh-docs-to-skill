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
