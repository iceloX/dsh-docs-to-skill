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

    // Resolve a chapter-relative image target to the host asset route, which
    // fetches it with the pasted Cookie (panel <img> requests carry no intranet
    // session, so images must be proxied to be visible).
    function assetSrc(src, baseUrl, cookie) {
      try {
        // Document-relative on purpose: the browser resolves it against the
        // GUI page, so no dependency on document.baseURI here.
        const abs = new URL(src.replace(/&amp;/g, "&"), baseUrl || undefined).href;
        return "api/docs-to-skill/asset?url=" + encodeURIComponent(abs) +
          "&cookie=" + encodeURIComponent(cookie || "");
      } catch { return null; }
    }

    // Inline markdown (code, links, images, bold, italic) on escaped text.
    // baseUrl/cookie enable image resolution; without them images stay links.
    function inlineHtml(escaped, baseUrl, cookie) {
      return escaped
        .replace(/`([^`]+)`/g, "<code>$1</code>")
        .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (mm, alt, src) => {
          const proxied = baseUrl ? assetSrc(src, baseUrl, cookie) : null;
          return proxied
            ? '<img src="' + proxied + '" alt="' + alt + '" style="max-width:100%">'
            : "[" + alt + "](" + src + ")";
        })
        .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g,
          '<a href="$2" target="_blank" rel="noreferrer">$1</a>')
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/\*([^*]+)\*/g, "<em>$1</em>");
    }

    // amWiki chapters embed raw HTML for cross references and inline pictures:
    // <a href='...'>text</a> and <img src='...'>. Convert them to Markdown
    // link/image syntax BEFORE escaping, so they render as real links/images
    // instead of escaped literal tags with giant URLs.
    function preprocessRawHtml(md) {
      return String(md ?? "")
        .replace(/<a\s[^>]*href=(['"])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi,
          (m, q, href, text) => "[" + text.trim() + "](" + href.trim() + ")")
        .replace(/<img\s[^>]*src=(['"])(.*?)\1[^>]*>/gi,
          (m, q, src) => "![image](" + src.trim() + ")");
    }

    // Minimal, safe Markdown -> HTML for the preview pane: headings,
    // tables, fenced code, lists, blockquotes, paragraphs. All source text
    // is escaped first, so doc HTML can never inject markup.
    function markdownToHtml(md, opts = {}) {
      const inline = (t) => inlineHtml(t, opts.baseUrl, opts.cookie);
      const lines = preprocessRawHtml(md).split("\n");
      const out = [];
      let i = 0;
      const isTableRow = (l) => /^\s*\|.*\|\s*$/.test(l);
      const cells = (l) => l.trim().replace(/^\||\|$/g, "").split("|")
        .map((c) => inline(escapeHtml(c.trim().replace(/\\\|/g, "|"))));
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
          out.push(`<h${level}>` + inline(escapeHtml(line.replace(/^#+\s*/, ""))) + `</h${level}>`);
          i++;
        } else if (/^\s*[-*]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
          const ordered = /^\s*\d+\.\s+/.test(line);
          const items = [];
          while (i < lines.length && (/^\s*[-*]\s+/.test(lines[i]) || /^\s*\d+\.\s+/.test(lines[i]))) {
            items.push("<li>" + inline(escapeHtml(lines[i].replace(/^\s*(?:[-*]|\d+\.)\s+/, ""))) + "</li>");
            i++;
          }
          out.push((ordered ? "<ol>" : "<ul>") + items.join("") + (ordered ? "</ol>" : "</ul>"));
        } else if (/^>\s?/.test(line)) {
          const buf = [];
          while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ""));
          out.push("<blockquote>" + inline(escapeHtml(buf.join(" "))) + "</blockquote>");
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
          out.push("<p>" + inline(escapeHtml(buf.join(" "))) + "</p>");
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

    // --------------------------------------------------------- persistence --
    // The panel is unmounted whenever the user switches to another page, which
    // drops every useState. Persist the user's work in sessionStorage so coming
    // back restores it. Only durable state is kept; in-flight flags (planning,
    // previewing) and the running poll are not, since they cannot be resumed.
    const STORE_KEY = "dsh-docs-to-skill:panel";
    const PERSIST_KEYS = ["url", "plan", "selected", "activeUrl", "preview",
      "skillName", "outputDir", "headers", "job", "message", "error"];
    function serializePanel(state) {
      try {
        return JSON.stringify(state, (key, value) => (value instanceof Set ? [...value] : value));
      } catch { return null; }
    }
    function deserializePanel(raw) {
      if (!raw) return null;
      try {
        const obj = JSON.parse(raw);
        if (!obj || typeof obj !== "object") return null;
        if (Array.isArray(obj.selected)) obj.selected = new Set(obj.selected);
        return obj;
      } catch { return null; }
    }
    function loadPanelState() {
      try { return deserializePanel(sessionStorage.getItem(STORE_KEY)); } catch { return null; }
    }
    function savePanelState(state) {
      const raw = serializePanel(state);
      if (!raw) return;
      try { sessionStorage.setItem(STORE_KEY, raw); } catch { /* quota / disabled */ }
    }
    function clearPanelState() {
      try { sessionStorage.removeItem(STORE_KEY); } catch {}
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
.d2s .d2s-btn-dir{background:transparent;border:1px solid var(--dsw-alias-border-l3,#c9cdd6);color:inherit}
.d2s .d2s-btn-dir:hover{background:var(--dsw-alias-interactive-bg-hover,#eceef2)}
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
.d2s-bottom .d2s-headers{width:260px;font-family:ui-monospace,Consolas,monospace}
.d2s .d2s-login{margin:8px 16px;padding:12px 14px;border:1px solid var(--dsw-alias-border-l3,#d6d9e0);border-left:3px solid #e6a23c;border-radius:8px;background:var(--dsw-alias-bg-layer-1,#f6f7fa);display:flex;flex-direction:column;gap:10px}
.d2s .d2s-login-title{font-weight:600;font-size:13px}
.d2s .d2s-login-step{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.d2s .d2s-login-num{flex:none;width:20px;height:20px;border-radius:50%;background:#2f6fed;color:#fff;font-size:12px;display:inline-flex;align-items:center;justify-content:center}
.d2s .d2s-login-hint{color:var(--dsw-alias-label-tertiary,#8a90a0);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:520px}
.d2s .d2s-login-fail{color:#c45656;font-size:12px}
.d2s .d2s-login-cancel{display:flex;justify-content:flex-end}
.d2s .d2s-login code{background:var(--dsw-alias-bg-layer-2,#eceef2);border-radius:4px;padding:1px 5px;color:#1f2329}
.d2s-progress{flex:1;min-width:120px;height:8px;border-radius:4px;background:var(--dsw-alias-bg-layer-2,#232733);overflow:hidden}
.d2s-progress>div{height:100%;background:#1f9d55;transition:width .3s}
.d2s-msg{padding:8px 16px;color:var(--dsw-alias-label-secondary,#c3c8d4)}
.d2s-msg.d2s-error{color:#ff7a7a}
.d2s-preview h1{font-size:20px}.d2s-preview h2{font-size:16px}.d2s-preview h3{font-size:14px}
.d2s-preview table{border-collapse:collapse;margin:10px 0;display:block;overflow:auto}
.d2s-preview th,.d2s-preview td{border:1px solid var(--dsw-alias-border-l3,#333845);padding:5px 9px;text-align:left}
.d2s .d2s-preview pre{background:#f4f5f8 !important;border:1px solid #d6d9e0;border-radius:8px;padding:12px;overflow:auto;color:#1f2329}
.d2s .d2s-preview code{background:#eceef2 !important;border-radius:4px;padding:1px 5px;font-size:12px;color:#1f2329}
.d2s .d2s-preview pre code{background:transparent !important;padding:0;color:inherit}
.d2s-preview a{color:var(--dsw-alias-accent,#2f6fed)}
.d2s-preview blockquote{border-left:3px solid var(--dsw-alias-border-l3,#c9cdd6);margin:10px 0;padding:2px 12px;color:var(--dsw-alias-label-secondary,#5a6070)}
`;
    function ensureStyle() {
      try {
        // Always refresh: a hot-reloaded module reuses the page DOM, and an
        // existing <style> from an older version would otherwise never update.
        let el = document.getElementById(STYLE_ID);
        if (!el) {
          el = document.createElement("style");
          el.id = STYLE_ID;
          document.head.appendChild(el);
        }
        if (el.textContent !== CSS) el.textContent = CSS;
      } catch {}
    }

    // ----------------------------------------------------------- host API --
    // Document-relative: the GUI may be deployed below a path prefix.
    const apiUrl = (relative) => new URL(relative, document.baseURI).toString();
    async function request(relative, init) {
      const response = await fetch(apiUrl(relative), init);
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload || payload.ok === false) {
        const err = new Error(payload?.error ?? `HTTP ${response.status}`);
        if (payload?.code) err.code = payload.code;
        if (payload?.loginUrl) err.loginUrl = payload.loginUrl;
        throw err;
      }
      return payload;
    }
    const postJson = (body) => ({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    const api = {
      plan: (url, headers) => request("api/docs-to-skill/plan", postJson({ url, headers })),
      testLogin: (url, headers) => request("api/docs-to-skill/test-login", postJson({ url, headers })),
      openLogin: (url) => request("api/docs-to-skill/open-login", postJson({ url })),
      preview: (url, headers) => request("api/docs-to-skill/preview", postJson({ url, headers })),
      generate: (body) => request("api/docs-to-skill/generate", postJson(body)),
      generateStatus: (id) => request(`api/docs-to-skill/generate-status?id=${encodeURIComponent(id)}`),
      skillMd: (id) => request(`api/docs-to-skill/skill-md?id=${encodeURIComponent(id)}`),
      openDir: (id) => request("api/docs-to-skill/open-dir", postJson({ id })),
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

    // Show render errors in the panel (instead of a blank page) and offer a
    // reset: restored sessionStorage from an older version is the usual cause.
    class PanelBoundary extends React.Component {
      constructor(props) { super(props); this.state = { error: null }; }
      static getDerivedStateFromError(error) { return { error }; }
      render() {
        if (!this.state.error) return this.props.children;
        return h("div", { style: { padding: 24, whiteSpace: "pre-wrap", fontSize: 12 } },
          h("div", { className: "d2s-msg d2s-error" }, "面板渲染出错：\n" + (this.state.error?.stack || this.state.error)),
          h("button", {
            type: "button", className: "d2s-btn-primary",
            onClick: () => { try { sessionStorage.removeItem(STORE_KEY); } catch {} location.reload(); },
          }, "清空面板状态并重载"),
        );
      }
    }
    function DocsPanel() {
      // Restore the previous session so switching pages and coming back does
      // not reset the panel to the empty "enter a URL" state.
      const [saved] = useState(loadPanelState);
      const [url, setUrl] = useState(saved?.url || "");
      const [planning, setPlanning] = useState(false);
      const [plan, setPlan] = useState(saved?.plan || null); // {prefix,total,pages,sections,skippedUrls}
      const [selected, setSelected] = useState(() => saved?.selected || new Set());
      const [activeUrl, setActiveUrl] = useState(saved?.activeUrl || "");
      const [preview, setPreview] = useState(saved?.preview || null); // {title,url,markdown}
      const [previewing, setPreviewing] = useState(false);
      const [skillName, setSkillName] = useState(saved?.skillName || "");
      const [outputDir, setOutputDir] = useState(saved?.outputDir || "");
      const [headers, setHeaders] = useState(saved?.headers || ""); // login cookie / auth headers
      const [loginWall, setLoginWall] = useState(null); // {url, loginUrl} when the site needs login
      const [loginResult, setLoginResult] = useState(null); // {ok, loginUrl?, error?} of the last Cookie test
      const [testing, setTesting] = useState(false);
      const [job, setJob] = useState(saved?.job || null); // {id,done,total,finished,result,error}
      const [message, setMessage] = useState(saved?.message || "");
      const [error, setError] = useState(saved?.error || "");
      const pollRef = useRef(null);
      const runPlanRef = useRef(null); // latest runPlan, callable from later callbacks

      useEffect(() => { ensureStyle(); }, []);
      useEffect(() => () => { if (pollRef.current) clearInterval(pollRef.current); }, []);
      // Persist whenever durable state changes. A job that was still running
      // when the page was left is dropped: its poll is gone and cannot resume,
      // so showing a frozen progress bar would be misleading.
      useEffect(() => {
        const durableJob = job && job.finished ? job : null;
        savePanelState({
          url, plan, selected, activeUrl, preview, skillName, outputDir, headers,
          job: durableJob, message, error,
        });
      }, [url, plan, selected, activeUrl, preview, skillName, outputDir, headers, job, message, error]);

      const runPlan = useCallback(async () => {
        const target = url.trim();
        if (!target || planning) return;
        setPlanning(true); setError(""); setMessage("正在访问文档、生成目录树…"); setLoginWall(null);
        try {
          const result = await api.plan(target, headers.trim() || undefined);
          setPlan(result);
          setSelected(new Set(result.pages.map((p) => p.url)));
          setActiveUrl(""); setPreview(null); setJob(null);
          setMessage(`目录树已生成：共 ${result.total} 页（${result.prefix}），勾选要保留的页面，点页面名看正文。` +
            (result.skippedUrls?.length ? ` ${result.skippedUrls.length} 页访问失败。` : ""));
        } catch (e) {
          // A login wall is not a failure to report: switch to the guided
          // login card (open login page, paste Cookie, test and continue).
          if (e?.code === "LOGIN_REQUIRED") {
            setLoginWall({ url: target, loginUrl: e.loginUrl || target });
            setMessage("");
          } else {
            setError("生成目录树失败：" + (e?.message ?? e));
            setMessage("");
          }
        } finally { setPlanning(false); }
      }, [url, planning, headers]);
      useEffect(() => { runPlanRef.current = runPlan; }, [runPlan]);

      // Step B: with the pasted Cookie, probe once; on success continue straight
      // into generating the tree so the user does not have to click twice.
      const testAndContinue = useCallback(async () => {
        const target = (loginWall?.url || url).trim();
        const cookie = headers.trim();
        if (!target) return;
        setTesting(true); setError(""); setLoginResult(null);
        try {
          const r = await api.testLogin(target, cookie || undefined);
          if (!r.ok) {
            setLoginResult({ ok: false, loginUrl: r.loginUrl || target, error: r.error });
            setLoginWall({ url: target, loginUrl: r.loginUrl || target });
            return;
          }
          setLoginResult({ ok: true });
          setLoginWall(null);
          setUrl(target);
          runPlanRef.current?.();
        } catch (e) {
          setError("测试登录失败：" + (e?.message ?? e));
        } finally { setTesting(false); }
      }, [loginWall, url, headers]);

      const openPreview = useCallback(async (page) => {
        setActiveUrl(page.url); setPreviewing(true); setError("");
        try {
          setPreview(await api.preview(page.url, headers.trim() || undefined));
        } catch (e) {
          setPreview(null);
          setError("预览失败：" + (e?.message ?? e));
        } finally { setPreviewing(false); }
      }, [headers]);

      const runGenerate = useCallback(async () => {
        if (!plan || selected.size === 0) return;
        setError(""); setMessage("");
        try {
          const { jobId } = await api.generate({
            url: url.trim(),
            include: [...selected],
            skillName: skillName.trim() || undefined,
            outputDir: outputDir.trim() || undefined,
            headers: headers.trim() || undefined,
          });
          setJob({ id: jobId, done: 0, total: selected.size, finished: false, result: null, error: null });
          if (pollRef.current) clearInterval(pollRef.current);
          pollRef.current = setInterval(async () => {
            try {
              const status = await api.generateStatus(jobId);
              setJob({ ...status, id: jobId });
              if (status.finished) {
                clearInterval(pollRef.current);
                pollRef.current = null;
                if (status.error && status.code === "LOGIN_REQUIRED") {
                  setLoginWall({ url: url.trim(), loginUrl: status.loginUrl || url.trim() });
                } else if (status.error) setError("生成失败：" + status.error);
                else if (status.result) {
                  setMessage(`已生成 ${status.result.pages} 页 → ${status.result.skillDir}` +
                    `（跳过 ${status.result.skipped}，重复 ${status.result.duplicates}）。` +
                    "（默认输出到 DSH 技能目录）; 若未出现在技能列表，在 设置 → 技能 里启用。");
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
      }, [plan, selected, url, skillName, outputDir, headers]);

      const viewSkill = useCallback(async () => {
        if (!job?.id || !job.result) return;
        setError("");
        try {
          const result = await api.skillMd(job.id);
          setActiveUrl("");
          setPreview({ title: "SKILL.md", url: result.path, markdown: result.markdown });
        } catch (e) {
          setError("读取 SKILL.md 失败：" + (e?.message ?? e));
        }
      }, [job]);

      const openDir = useCallback(async () => {
        if (!job?.id || !job.result) return;
        setError("");
        try {
          await api.openDir(job.id);
        } catch (e) {
          setError("打开目录失败：" + (e?.message ?? e));
        }
      }, [job]);

      const groups = plan ? groupSections(plan.pages) : [];
      const generating = job && !job.finished;
      // A finished job is 100% even when some pages were skipped or deduped:
      // done counts written pages, total counts selected pages, so they differ
      // on any skipped/duplicate page and the bar would never reach the end.
      const progressPct = job?.finished
        ? 100
        : job && job.total > 0 ? Math.min(100, Math.round((job.done / job.total) * 100)) : 0;

      return h(PanelBoundary, null, h("div", { className: "d2s" },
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
        loginWall ? h("div", { className: "d2s-login" },
          h("div", { className: "d2s-login-title" }, "该文档站需要登录"),
          h("div", { className: "d2s-login-step" },
            h("span", { className: "d2s-login-num" }, "1"),
            h("button", {
              type: "button", className: "d2s-btn-primary",
              onClick: () => api.openLogin(loginWall.loginUrl).catch((e) => setError("打开登录页失败：" + (e?.message ?? e))),
            }, "在浏览器中打开登录页"),
            h("span", { className: "d2s-login-hint" }, "→ " + loginWall.loginUrl),
          ),
          h("div", { className: "d2s-login-step" },
            h("span", { className: "d2s-login-num" }, "2"),
            h("span", null, "登录后按 F12 → Network → 点任意请求 → 复制 ",
              h("code", null, "Cookie"), " 的值，粘贴到下面（也支持每行一个 Header: value）"),
          ),
          h("div", { className: "d2s-login-step" },
            h("span", { className: "d2s-login-num" }, "3"),
            h("input", {
              type: "password", className: "d2s-headers", value: headers, autoFocus: true,
              placeholder: "Cookie: JSESSIONID=...; token=...",
              onChange: (e) => { setHeaders(e.target.value); setLoginResult(null); },
              onKeyDown: (e) => { if (e.key === "Enter") testAndContinue(); },
              spellCheck: false,
            }),
            h("button", {
              type: "button", className: "d2s-btn-go", disabled: testing || !headers.trim(),
              onClick: testAndContinue,
            }, testing ? "测试中…" : "测试并继续"),
            loginResult?.ok === false
              ? h("span", { className: "d2s-login-fail" },
                  loginResult.error ? "仍无法访问：" + loginResult.error : "仍需登录：Cookie 可能未生效或已过期")
              : null,
          ),
          h("div", { className: "d2s-login-cancel" },
            h("button", { type: "button", className: "d2s-btn-dir", onClick: () => setLoginWall(null) }, "关闭"),
          ),
        ) : null,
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
                    h("div", { dangerouslySetInnerHTML: { __html: markdownToHtml(preview.markdown, { baseUrl: preview.url, cookie: headers }) } }),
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
              type: "text", value: outputDir, placeholder: "默认 ~/.dsh/skills",
              onChange: (e) => setOutputDir(e.target.value),
            })),
          !loginWall ? h("label", { title: "需要登录的文档站：浏览器登录后 F12 → Network → 任意请求 → 复制 Cookie 值粘贴到这里；也支持每行一个 'Header: value'" },
            "Cookie",
            h("input", {
              type: "password", className: "d2s-headers", value: headers,
              placeholder: "需要登录时填 Cookie（如 JSESSIONID=...）",
              onChange: (e) => setHeaders(e.target.value),
              spellCheck: false,
            })) : null,
          job
            ? h("div", { className: "d2s-progress", title: job.finished ? `完成：生成 ${job.done} 页（共选 ${job.total} 页）` : `${job.done}/${job.total}` },
                h("div", { style: { width: progressPct + "%" } }))
            : h("div", { className: "d2s-progress" }, h("div", { style: { width: "0%" } })),
          job?.finished && job?.result
            ? h("button", {
                type: "button", className: "d2s-btn-dir", onClick: openDir,
                title: "用系统文件管理器打开生成的 skill 文件夹",
              }, "打开目录")
            : null,
          h("button", {
            type: "button", className: "d2s-btn-go",
            disabled: !plan || selected.size === 0 || generating,
            onClick: job?.finished && job?.result ? viewSkill : runGenerate,
          }, generating ? `生成中 ${job.done}/${job.total}`
            : job?.finished && job?.result ? "查看 SKILL" : "生成 Skill"),
        ),
      ));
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
      serializePanel, deserializePanel,
    };
    return module.exports;
  },
});
