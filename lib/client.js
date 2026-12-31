/**
 * dsh-docs-to-skill — client (browser) half.
 *
 * Registers a sidebar entry (`sidebar.panellist`) and the full page behind
 * it (`main` slot): enter a docs URL, generate the directory tree, tick the
 * pages to keep, preview page content on the right, then generate the skill.
 * Talks to the host half over document-relative `/api/docs-to-skill/*`
 * routes (plan / preview / generate + progress polling).
 *
 * No build step: this classic script is loaded by the harness module loader
 * under the package id below; React comes from the host via require().
 */
window.__ModuleLoader__.load({
  id: "dsh-docs-to-skill",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    const React = require("react");
    const h = React.createElement;
    const { useCallback, useEffect, useRef, useState } = React;

    const PANEL_ID = "docs-to-skill";
    const PANEL_ORDER = 70;

    // ------------------------------------------------------- pure helpers --
    // Kept dependency-free and exported for unit tests.

    function escapeHtml(s) {
      return String(s ?? "")
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    }

    // Inline markdown (code, links, bold, italic) on already-escaped text.
    function inlineHtml(escaped) {
      return escaped
        .replace(/`([^`]+)`/g, "<code>$1</code>")
        .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g,
          '<a href="$2" target="_blank" rel="noreferrer">$1</a>')
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/\*([^*]+)\*/g, "<em>$1</em>");
    }

    // Minimal, safe Markdown -> HTML for the preview pane: headings,
    // tables, fenced code, lists, blockquotes, paragraphs. All source text
    // is escaped first, so doc HTML can never inject markup.
    function markdownToHtml(md) {
      const lines = String(md ?? "").split("\n");
      const out = [];
      let i = 0;
      const isTableRow = (l) => /^\s*\|.*\|\s*$/.test(l);
      const cells = (l) => l.trim().replace(/^\||\|$/g, "").split("|")
        .map((c) => inlineHtml(escapeHtml(c.trim().replace(/\\\|/g, "|"))));
      while (i < lines.length) {
        const line = lines[i];
        if (/^```/.test(line)) {
          const buf = [];
          i++;
          while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
          i++;
          out.push("<pre><code>" + escapeHtml(buf.join("\n")) + "</code></pre>");
        } else if (isTableRow(line) && i + 1 < lines.length &&
                   /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
          const head = cells(line);
          i += 2;
          const rows = [];
          while (i < lines.length && isTableRow(lines[i])) rows.push(cells(lines[i++]));
          out.push("<table><thead><tr>" +
            head.map((c) => "<th>" + c + "</th>").join("") + "</tr></thead><tbody>" +
            rows.map((r) => "<tr>" + r.map((c) => "<td>" + c + "</td>").join("") + "</tr>").join("") +
            "</tbody></table>");
        } else if (/^#{1,6}\s/.test(line)) {
          const level = line.match(/^#+/)[0].length;
          out.push(`<h${level}>` + inlineHtml(escapeHtml(line.replace(/^#+\s*/, ""))) + `</h${level}>`);
          i++;
        } else if (/^\s*[-*]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
          const ordered = /^\s*\d+\.\s+/.test(line);
          const items = [];
          while (i < lines.length && (/^\s*[-*]\s+/.test(lines[i]) || /^\s*\d+\.\s+/.test(lines[i]))) {
            items.push("<li>" + inlineHtml(escapeHtml(lines[i].replace(/^\s*(?:[-*]|\d+\.)\s+/, ""))) + "</li>");
            i++;
          }
          out.push((ordered ? "<ol>" : "<ul>") + items.join("") + (ordered ? "</ol>" : "</ul>"));
        } else if (/^>\s?/.test(line)) {
          const buf = [];
          while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ""));
          out.push("<blockquote>" + inlineHtml(escapeHtml(buf.join(" "))) + "</blockquote>");
        } else if (/^\s*---+\s*$/.test(line)) {
          out.push("<hr>"); i++;
        } else if (line.trim() === "") {
          i++;
        } else {
          const buf = [line.trim()];
          i++;
          while (i < lines.length && lines[i].trim() !== "" &&
                 !/^(#{1,6}\s|```|>\s?|\s*[-*]\s+|\s*\d+\.\s+)/.test(lines[i]) &&
                 !isTableRow(lines[i])) buf.push(lines[i++].trim());
          out.push("<p>" + inlineHtml(escapeHtml(buf.join(" "))) + "</p>");
        }
      }
      return out.join("\n");
    }

    // Group plan pages by section, preserving first-seen section order.
    function groupSections(pages) {
      const order = [];
      const bySection = new Map();
      for (const page of pages || []) {
        const section = page.section || "(root)";
        if (!bySection.has(section)) { bySection.set(section, []); order.push(section); }
        bySection.get(section).push(page);
      }
      return order.map((section) => ({ section, pages: bySection.get(section) }));
    }

    // Selection is a Set of page URLs. Toggling returns a new Set.
    function togglePage(selected, url) {
      const next = new Set(selected);
      if (next.has(url)) next.delete(url); else next.add(url);
      return next;
    }

    // 'all' | 'some' | 'none' for a section's checkbox.
    function sectionState(selected, pages) {
      const picked = pages.filter((p) => selected.has(p.url)).length;
      return picked === 0 ? "none" : picked === pages.length ? "all" : "some";
    }

    function toggleSection(selected, pages) {
      const next = new Set(selected);
      const turnOn = sectionState(selected, pages) !== "all";
      for (const p of pages) { if (turnOn) next.add(p.url); else next.delete(p.url); }
      return next;
    }

    // ------------------------------------------------------------- styles --
    const STYLE_ID = "dsh-docs-to-skill-style";
    const CSS = `
.d2s{position:relative;display:flex;flex-direction:column;flex:1;min-width:0;min-height:0;height:100%;background:var(--dsw-alias-bg-base,#16181d);color:var(--dsw-alias-label-primary,#e8eaf0);font-size:13px}
.d2s-top{display:flex;gap:8px;align-items:center;padding:12px 16px;border-bottom:1px solid var(--dsw-alias-border-l3,#2a2e38)}
.d2s-title{font-size:15px;font-weight:600;white-space:nowrap}
.d2s input[type=text],.d2s input[type=password]{background:var(--dsw-alias-bg-layer-2,#1e2129);border:1px solid var(--dsw-alias-border-l3,#333845);border-radius:8px;color:inherit;padding:7px 10px;font:inherit;min-width:0}
.d2s input[type=text]:focus,.d2s input[type=password]:focus{outline:1px solid var(--dsw-alias-state-business-primary,#4c8dff)}
.d2s-url{flex:1}
.d2s button{border:0;border-radius:8px;padding:7px 14px;font:inherit;cursor:pointer;white-space:nowrap}
.d2s button:disabled{opacity:.45;cursor:default}
.d2s-btn-primary{background:#2f6fed;color:#fff}
.d2s-btn-primary:hover:not(:disabled){background:#3b7bff}
.d2s-btn-go{background:#1f9d55;color:#fff}
.d2s-btn-go:hover:not(:disabled){background:#25b562}
.d2s-body{display:flex;flex:1;min-height:0}
.d2s-tree{width:340px;flex:none;overflow:auto;border-right:1px solid var(--dsw-alias-border-l3,#2a2e38);padding:8px 6px}
.d2s-preview{flex:1;min-width:0;overflow:auto;padding:16px 22px;line-height:1.65}
.d2s-empty{color:var(--dsw-alias-label-tertiary,#8a90a0);padding:24px;text-align:center}
.d2s-section{display:flex;align-items:center;gap:6px;padding:6px 8px;font-weight:600;border-radius:6px}
.d2s-section .d2s-count{color:var(--dsw-alias-label-tertiary,#8a90a0);font-weight:400;font-size:12px}
.d2s-page{display:flex;align-items:center;gap:6px;padding:4px 8px 4px 28px;border-radius:6px;cursor:pointer;color:var(--dsw-alias-label-secondary,#c3c8d4)}
.d2s-page:hover{background:var(--dsw-alias-interactive-bg-hover,#232733)}
.d2s-page.d2s-active{background:#24365e;color:#fff}
.d2s-page span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.d2s-bottom{display:flex;gap:8px;align-items:center;padding:10px 16px;border-top:1px solid var(--dsw-alias-border-l3,#2a2e38);flex-wrap:wrap}
.d2s-bottom label{color:var(--dsw-alias-label-secondary,#c3c8d4);display:flex;gap:6px;align-items:center}
.d2s-progress{flex:1;min-width:120px;height:8px;border-radius:4px;background:var(--dsw-alias-bg-layer-2,#232733);overflow:hidden}
.d2s-progress>div{height:100%;background:#1f9d55;transition:width .3s}
.d2s-msg{padding:8px 16px;color:var(--dsw-alias-label-secondary,#c3c8d4)}
.d2s-msg.d2s-error{color:#ff7a7a}
.d2s-preview h1{font-size:20px}.d2s-preview h2{font-size:16px}.d2s-preview h3{font-size:14px}
.d2s-preview table{border-collapse:collapse;margin:10px 0;display:block;overflow:auto}
.d2s-preview th,.d2s-preview td{border:1px solid var(--dsw-alias-border-l3,#333845);padding:5px 9px;text-align:left}
.d2s-preview pre{background:#0d0f13;border:1px solid var(--dsw-alias-border-l3,#2a2e38);border-radius:8px;padding:12px;overflow:auto}
.d2s-preview code{background:#232733;border-radius:4px;padding:1px 5px;font-size:12px}
.d2s-preview pre code{background:transparent;padding:0}
.d2s-preview a{color:#6aa6ff}
.d2s-preview blockquote{border-left:3px solid #333845;margin:10px 0;padding:2px 12px;color:var(--dsw-alias-label-secondary,#c3c8d4)}
`;
    function ensureStyle() {
      try {
        if (document.getElementById(STYLE_ID)) return;
        const el = document.createElement("style");
        el.id = STYLE_ID;
        el.textContent = CSS;
        document.head.appendChild(el);
      } catch {}
    }

    // ----------------------------------------------------------- host API --
    // Document-relative: the GUI may be deployed below a path prefix.
    const apiUrl = (relative) => new URL(relative, document.baseURI).toString();
    async function request(relative, init) {
      const response = await fetch(apiUrl(relative), init);
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload || payload.ok === false) {
        throw new Error(payload?.error ?? `HTTP ${response.status}`);
      }
      return payload;
    }
    const postJson = (body) => ({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    const api = {
      plan: (url, cookie) => request("api/docs-to-skill/plan", postJson({ url, cookie: cookie || undefined })),
      preview: (url, cookie) => request("api/docs-to-skill/preview", postJson({ url, cookie: cookie || undefined })),
      generate: (body) => request("api/docs-to-skill/generate", postJson(body)),
      generateStatus: (id) => request(`api/docs-to-skill/generate-status?id=${encodeURIComponent(id)}`),
    };

    // -------------------------------------------------------------- panel --
    function PanelIcon(props) {
      const size = props?.size ?? 18;
      return h("svg", {
        width: size, height: size, viewBox: "0 0 24 24", fill: "none",
        stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round",
        strokeLinejoin: "round", "aria-hidden": "true",
      },
        h("path", { d: "M5 3.5h11L20 7.5v13H5z" }),
        h("path", { d: "M15.5 3.5v4.5H20" }),
        h("path", { d: "M8.5 12h7M8.5 15.5h7" }),
      );
    }

    function DocsPanel() {
      const [url, setUrl] = useState("");
      const [planning, setPlanning] = useState(false);
      const [plan, setPlan] = useState(null); // {prefix,total,pages,sections,skippedUrls}
      const [selected, setSelected] = useState(() => new Set());
      const [activeUrl, setActiveUrl] = useState("");
      const [preview, setPreview] = useState(null); // {title,url,markdown}
      const [previewing, setPreviewing] = useState(false);
      const [skillName, setSkillName] = useState("");
      const [outputDir, setOutputDir] = useState("");
      const [cookie, setCookie] = useState("");
      const [job, setJob] = useState(null); // {done,total,finished,result,error}
      const [message, setMessage] = useState("");
      const [error, setError] = useState("");
      const pollRef = useRef(null);

      useEffect(() => () => { if (pollRef.current) clearInterval(pollRef.current); }, []);

      const runPlan = useCallback(async () => {
        const target = url.trim();
        if (!target || planning) return;
        setPlanning(true); setError(""); setMessage("正在访问文档、生成目录树…");
        try {
          const result = await api.plan(target, cookie.trim());
          setPlan(result);
          setSelected(new Set(result.pages.map((p) => p.url)));
          setActiveUrl(""); setPreview(null); setJob(null);
          setMessage(`目录树已生成：共 ${result.total} 页（${result.prefix}），勾选要保留的页面，点页面名看正文。` +
            (result.skippedUrls?.length ? ` ${result.skippedUrls.length} 页访问失败。` : ""));
        } catch (e) {
          setError("生成目录树失败：" + (e?.message ?? e));
          setMessage("");
        } finally { setPlanning(false); }
      }, [url, planning, cookie]);

      const openPreview = useCallback(async (page) => {
        setActiveUrl(page.url); setPreviewing(true); setError("");
        try {
          setPreview(await api.preview(page.url, cookie.trim()));
        } catch (e) {
          setPreview(null);
          setError("预览失败：" + (e?.message ?? e));
        } finally { setPreviewing(false); }
      }, [cookie]);

      const runGenerate = useCallback(async () => {
        if (!plan || selected.size === 0) return;
        setError(""); setMessage("");
        try {
          const { jobId } = await api.generate({
            url: url.trim(),
            include: [...selected],
            skillName: skillName.trim() || undefined,
            outputDir: outputDir.trim() || undefined,
            cookie: cookie.trim() || undefined,
          });
          setJob({ done: 0, total: selected.size, finished: false, result: null, error: null });
          if (pollRef.current) clearInterval(pollRef.current);
          pollRef.current = setInterval(async () => {
            try {
              const status = await api.generateStatus(jobId);
              setJob(status);
              if (status.finished) {
                clearInterval(pollRef.current);
                pollRef.current = null;
                if (status.error) setError("生成失败：" + status.error);
                else if (status.result) {
                  setMessage(`已生成 ${status.result.pages} 页 → ${status.result.skillDir}` +
                    `（跳过 ${status.result.skipped}，重复 ${status.result.duplicates}）。` +
                    "把该文件夹放进 DSH 技能目录，在 设置 → 技能 里启用。");
                }
              }
            } catch (e) {
              clearInterval(pollRef.current);
              pollRef.current = null;
              setError("查询进度失败：" + (e?.message ?? e));
            }
          }, 600);
        } catch (e) {
          setError("生成失败：" + (e?.message ?? e));
        }
      }, [plan, selected, url, skillName, outputDir, cookie]);

      const groups = plan ? groupSections(plan.pages) : [];
      const generating = job && !job.finished;
      const progressPct = job && job.total > 0
        ? Math.min(100, Math.round((job.done / job.total) * 100))
        : job?.finished ? 100 : 0;

      return h("div", { className: "d2s" },
        h("div", { className: "d2s-top" },
          h("span", { className: "d2s-title" }, "文档转 Skill"),
          h("input", {
            type: "text", className: "d2s-url", value: url,
            placeholder: "文档站地址，如 https://example.com/docs/",
            onChange: (e) => setUrl(e.target.value),
            onKeyDown: (e) => { if (e.key === "Enter") runPlan(); },
          }),
          h("button", {
            type: "button", className: "d2s-btn-primary",
            disabled: planning || !url.trim(), onClick: runPlan,
          }, planning ? "生成中…" : "生成目录树"),
        ),
        error ? h("div", { className: "d2s-msg d2s-error" }, error) : null,
        message ? h("div", { className: "d2s-msg" }, message) : null,
        h("div", { className: "d2s-body" },
          h("div", { className: "d2s-tree" },
            !plan
              ? h("div", { className: "d2s-empty" }, "输入文档地址，点「生成目录树」")
              : groups.map(({ section, pages }) => {
                  const state = sectionState(selected, pages);
                  return h("div", { key: section },
                    h("label", { className: "d2s-section" },
                      h("input", {
                        type: "checkbox", checked: state === "all",
                        ref: (el) => { if (el) el.indeterminate = state === "some"; },
                        onChange: () => setSelected((s) => toggleSection(s, pages)),
                      }),
                      h("span", null, section === "(root)" ? "根目录" : section),
                      h("span", { className: "d2s-count" },
                        `${pages.filter((p) => selected.has(p.url)).length}/${pages.length} 页`),
                    ),
                    pages.map((page) =>
                      h("div", {
                        key: page.url,
                        className: "d2s-page" + (page.url === activeUrl ? " d2s-active" : ""),
                        style: { paddingLeft: 28 + (page.depth || 0) * 14 },
                        title: page.url,
                        onClick: () => openPreview(page),
                      },
                        h("input", {
                          type: "checkbox", checked: selected.has(page.url),
                          onClick: (e) => e.stopPropagation(),
                          onChange: () => setSelected((s) => togglePage(s, page.url)),
                        }),
                        h("span", null, page.title || page.url),
                      ),
                    ),
                  );
                }),
          ),
          h("div", { className: "d2s-preview" },
            previewing
              ? h("div", { className: "d2s-empty" }, "正在加载正文…")
              : preview
                ? h("div", null,
                    h("div", { className: "d2s-msg", style: { padding: "0 0 8px" } }, preview.url),
                    h("div", { dangerouslySetInnerHTML: { __html: markdownToHtml(preview.markdown) } }),
                  )
                : h("div", { className: "d2s-empty" }, "点左侧页面，在这里看正文预览"),
          ),
        ),
        h("div", { className: "d2s-bottom" },
          h("span", null, plan ? `已选 ${selected.size}/${plan.total} 页` : "已选 0/0 页"),
          h("label", null, "Skill 名",
            h("input", {
              type: "text", value: skillName, placeholder: "默认按域名生成",
              onChange: (e) => setSkillName(e.target.value),
            })),
          h("label", null, "输出目录",
            h("input", {
              type: "text", value: outputDir, placeholder: "默认当前目录",
              onChange: (e) => setOutputDir(e.target.value),
            })),
          h("label", null, "Cookie",
            h("input", {
              type: "password", value: cookie, placeholder: "可选，登录后文档",
              autoComplete: "off",
              onChange: (e) => setCookie(e.target.value),
            })),
          job
            ? h("div", { className: "d2s-progress", title: `${job.done}/${job.total}` },
                h("div", { style: { width: progressPct + "%" } }))
            : h("div", { className: "d2s-progress" }, h("div", { style: { width: "0%" } })),
          h("button", {
            type: "button", className: "d2s-btn-go",
            disabled: !plan || selected.size === 0 || generating,
            onClick: runGenerate,
          }, generating ? `生成中 ${job.done}/${job.total}` : "生成 Skill"),
        ),
      );
    }

    // --------------------------------------------------------------- wire --
    const inject = ["slots", "layout"];

    function apply(ctx) {
      ensureStyle();
      try {
        const slots = ctx.get?.("slots") ?? ctx.slots;
        if (!slots) {
          console.warn("[dsh-docs-to-skill] slots service unavailable; panel not registered");
          return;
        }
        slots.inject("sidebar.panellist", () =>
          slots.register(
            { name: "sidebar.panellist", id: PANEL_ID, order: PANEL_ORDER, label: () => "文档转 Skill" },
            PanelIcon,
          ),
        );
        slots.inject("main", () =>
          slots.register({ name: "main", key: PANEL_ID }, DocsPanel),
        );
      } catch (error) {
        console.warn("[dsh-docs-to-skill] panel registration failed:", error);
      }
    }

    exports.apply = apply;
    exports.inject = inject;
    exports.PANEL_ID = PANEL_ID;
    // Pure helpers, exported for unit tests.
    exports.__test = {
      escapeHtml, markdownToHtml, groupSections,
      togglePage, toggleSection, sectionState,
    };
    return module.exports;
  },
});
