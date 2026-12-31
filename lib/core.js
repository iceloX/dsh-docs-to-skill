// Core crawler/converter for dsh-docs-to-skill.
// Zero dependencies: uses Node >=22 global fetch.
// Concept adapted from AmanSikarwar/agent-skills-generator (MIT, see NOTICE):
// crawl a docs site and emit agent-ready SKILL.md files. Unlike the original
// (one consolidated SKILL.md per page), this emits one skill whose SKILL.md
// is an index, with one references/*.md file per page, so agents load only
// the page they need.
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import path from "node:path";

const SKIP_EXT = /\.(png|jpe?g|gif|svg|webp|ico|css|js|json|xml|pdf|zip|gz|mp4|mp3|woff2?|ttf|eot)$/i;

// Default output root for generated skills: the DSH skills directory
// (DSH_HOME/skills, default ~/.dsh/skills), so generated skills are picked up
// by DSH without manual copying.
export function defaultSkillsDir() {
  const home = process.env.DSH_HOME || path.join(homedir(), ".dsh");
  return path.join(home, "skills");
}

export function sanitizeSkillName(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "docs-skill";
}

function decodeEntities(s) {
  return s
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

function stripTags(html) {
  return decodeEntities(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").replace(/\s*¶\s*$/, "").trim();
}

// Inline HTML -> Markdown (links, code, emphasis).
function inline(html, baseUrl) {
  let s = html;
  s = s.replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, text) => {
    const t = stripTags(text);
    if (!t) return "";
    try {
      const abs = new URL(decodeEntities(href), baseUrl).href;
      return `[${t}](${abs})`;
    } catch { return t; }
  });
  s = s.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, t) => "`" + stripTags(t) + "`");
  s = s.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, _t, inner) => "**" + stripTags(inner) + "**");
  s = s.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, _t, inner) => "*" + stripTags(inner) + "*");
  s = s.replace(/<br\s*\/?>/gi, "\n");
  return decodeEntities(s.replace(/<[^>]+>/g, "")).replace(/[ \t]+/g, " ").trim();
}

function tableToMarkdown(tableHtml, baseUrl) {
  const rows = [...tableHtml.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) =>
    [...m[1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) =>
      inline(c[1], baseUrl).replace(/\|/g, "\\|").replace(/\n/g, " ")));
  const clean = rows.filter((r) => r.length);
  if (!clean.length) return "";
  const width = Math.max(...clean.map((r) => r.length));
  const norm = clean.map((r) => [...r, ...Array(width - r.length).fill("")]);
  const [head, ...body] = norm;
  return [
    "| " + head.join(" | ") + " |",
    "| " + head.map(() => "---").join(" | ") + " |",
    ...body.map((r) => "| " + r.join(" | ") + " |"),
  ].join("\n");
}

// Extract main content and convert block-level HTML to Markdown.
export function htmlToMarkdown(html, baseUrl) {
  let s = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|svg|iframe|form|button|select|textarea|input)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<(script|style|link|meta)\b[^>]*>/gi, "");
  // Prefer <main>/<article>; drop site chrome either way.
  const main = s.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i) || s.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
  if (main) s = main[1];
  s = s.replace(/<(nav|header|footer|aside)\b[\s\S]*?<\/\1>/gi, "");

  const blocks = [];
  // Tokenize top-level-ish blocks in document order.
  const re = /<(h[1-6]|p|pre|table|ul|ol|blockquote)\b[^>]*>([\s\S]*?)<\/\1>|<hr\s*\/?>/gi;
  let m;
  while ((m = re.exec(s)) !== null) {
    if (!m[1]) { blocks.push("---"); continue; }
    const tag = m[1].toLowerCase(), inner = m[2];
    if (/^h[1-6]$/.test(tag)) {
      const t = stripTags(inner);
      if (t) blocks.push("#".repeat(Number(tag[1])) + " " + t);
    } else if (tag === "pre") {
      const code = decodeEntities(inner.replace(/<[^>]+>/g, "")).replace(/\n+$/, "");
      if (code.trim()) blocks.push("```\n" + code + "\n```");
    } else if (tag === "table") {
      const t = tableToMarkdown(inner, baseUrl);
      if (t) blocks.push(t);
    } else if (tag === "ul" || tag === "ol") {
      const items = [...inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)]
        .map((li, i) => (tag === "ol" ? `${i + 1}. ` : "- ") + inline(li[1], baseUrl))
        .filter((x) => x.trim().length > 2);
      if (items.length) blocks.push(items.join("\n"));
    } else if (tag === "blockquote") {
      const t = inline(inner, baseUrl);
      if (t) blocks.push(t.split("\n").map((l) => "> " + l).join("\n"));
    } else {
      const t = inline(inner, baseUrl);
      if (t) blocks.push(t);
    }
  }
  if (!blocks.length) {
    const t = stripTags(s);
    if (t) blocks.push(t);
  }
  return blocks.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function extractTitle(html, url) {
  const h1 = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  if (h1 && stripTags(h1[1])) return stripTags(h1[1]);
  const title = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (title && stripTags(title[1])) return stripTags(title[1]);
  return new URL(url).pathname;
}

export function isMarkdownUrl(url) {
  try { return /\.(md|markdown)$/i.test(new URL(url).pathname); } catch { return false; }
}

function safeDecode(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

function cleanLinkText(s) {
  return stripTags(String(s || ""))
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[`*_~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// Handbook root = directory holding index.html; for a page already inside
// library/, walk back above it so #file= params resolve from the root.
function handbookRoot(baseUrl) {
  const u = new URL(baseUrl);
  const marker = "/library/";
  const at = u.pathname.indexOf(marker);
  if (at >= 0) return u.origin + u.pathname.slice(0, at + 1);
  return u.origin + u.pathname.slice(0, u.pathname.lastIndexOf("/") + 1);
}

// amWiki file params (?file= or #file=): the value is the path under
// library/ without .md, e.g. ?file=000-Index/001-todo ->
// library/000-Index/001-todo.md. A .md suffix or library/ prefix in the
// value is tolerated and normalized to the same file.
export function fileParamToUrl(param, baseUrl) {
  let value = safeDecode(String(param || "")).trim().replace(/^\.?\//, "");
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return value;
  const root = handbookRoot(baseUrl);
  if (!value.startsWith("library/")) value = "library/" + value;
  if (!/\.(md|markdown)$/i.test(value)) value += ".md";
  try { return new URL(value, root).href; } catch { return null; }
}

// Normalize any href to the real document URL: hash/query file routes
// expand to the underlying .md file, other hashes are dropped.
export function normalizeLink(href, baseUrl) {
  const raw = decodeEntities(String(href || "")).trim();
  if (!raw || /^(javascript|mailto|tel|data):/i.test(raw)) return null;
  const file = raw.match(/(?:^|[?#&])file=([^&#]+)/);
  if (file) return fileParamToUrl(file[1], baseUrl);
  if (raw.startsWith("#")) return null;
  try {
    const u = new URL(raw, baseUrl);
    u.hash = "";
    return u.href;
  } catch { return null; }
}

// Links with their visible text; link text names the page in the tree.
export function extractLinkEntries(html, baseUrl) {
  const out = [];
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const url = normalizeLink(m[1], baseUrl);
    if (url) out.push({ url, text: cleanLinkText(m[2]), raw: m[1] });
  }
  return out;
}

export function extractLinks(html, baseUrl) {
  return extractLinkEntries(html, baseUrl).map((e) => e.url);
}

// Markdown links, incl. amWiki navigation files whose targets are
// ?file= routes or extensionless paths under library/.
export function extractMarkdownLinkEntries(markdown, baseUrl) {
  const out = [];
  const isNav = /(^|\/)\$?navigation\.md$/i.test(new URL(baseUrl).pathname);
  for (const m of String(markdown).matchAll(/(?<!!)\[([^\]]+)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
    let target = m[2].trim();
    if (isNav && !/^(https?:|#|\?)/i.test(target) && !/\.(md|markdown|html?)$/i.test(target)) {
      target = "?file=" + target;
    }
    const url = normalizeLink(target, baseUrl);
    if (url) out.push({ url, text: cleanLinkText(m[1]), raw: m[2] });
  }
  return out;
}

export function markdownTitle(markdown) {
  const m = String(markdown).match(/^#\s+(.+?)\s*#*\s*$/m);
  return m ? cleanLinkText(m[1]) : "";
}

function titleFromUrl(url) {
  const parts = safeDecode(new URL(url).pathname).split("/").filter(Boolean);
  let last = parts[parts.length - 1] || "";
  if (/^index\.html?$/i.test(last)) last = parts[parts.length - 2] || last;
  return last.replace(/\.(md|markdown|html?)$/i, "") || new URL(url).pathname;
}

function pageSlug(url, prefix) {
  const p = new URL(url).pathname;
  let rel = p.startsWith(prefix) ? p.slice(prefix.length) : p;
  rel = rel.replace(/\/index\.html?$/i, "").replace(/\.(md|markdown|html?)$/i, "");
  if (!rel.replace(/\//g, "")) return "index";
  const slug = sanitizeSkillName(safeDecode(rel));
  return slug === "docs-skill"
    ? "page-" + createHash("sha256").update(url).digest("hex").slice(0, 8)
    : slug;
}


function commonDirPrefix(paths) {
  if (!paths.length) return "/";
  const split = paths.map((x) => x.split("/").filter(Boolean));
  const first = split[0]; let i = 0;
  while (i < first.length && split.every((a) => a[i] === first[i])) i++;
  return "/" + first.slice(0, i).join("/") + (i ? "/" : "");
}
// If seed is a leaf section (e.g. /docs/frame/) but its nav links to
// sibling sections (/components/, /guide/, /faq/), widen to their common
// parent so the whole docs set is crawled, not just one section.
export function autoPrefix(seedPath, linkPaths) {
  const base = seedPath.endsWith("/") ? seedPath : seedPath.slice(0, seedPath.lastIndexOf("/") + 1);
  const siblings = linkPaths.filter((x) => !x.startsWith(base));
  if (siblings.length < 3) return base;
  const common = commonDirPrefix([base, ...siblings]);
  // Only widen one level up from base, and never to site root.
  const parent = base.replace(/[^/]+\/$/, "");
  return common === parent && parent !== "/" ? parent : base;
}
export function extractIframes(html, baseUrl) {
  const out = [];
  for (const m of html.matchAll(/<iframe\b[^>]*src=["']([^"']+)["']/gi)) {
    try { out.push(new URL(decodeEntities(m[1]), baseUrl).href); } catch {}
  }
  return [...new Set(out)];
}

function normalizeCookie(cookie) {
  const value = String(cookie || "").trim().replace(/^cookie:\s*/i, "");
  return value || undefined;
}

// A login wall that answers 200 with a JS redirect instead of 401/302. Such
// a page has no content to extract and must be reported as "needs login",
// otherwise the crawler silently produces a skill full of empty pages. The
// capture group yields the login page URL so the panel can offer to open it.
const LOGIN_REDIRECT = /<script[^>]*>\s*(?:window\.|top\.|parent\.|self\.)?location(?:\.href)?\s*=\s*["']([^"']*\/(?:register\/)?login[^"']*)["']/i;
// Pages whose whole body is a login form (no redirect script) also count.
const LOGIN_FORM = /<form\b[^>]*>(?:(?!<\/form>)[\s\S])*?type=["']?password["']?/i;

/** Build the structured error thrown when a page is behind a login wall. */
function loginRequiredError(pageUrl, html, status) {
  const m = html?.match(LOGIN_REDIRECT);
  let loginUrl = null;
  if (m) { try { loginUrl = new URL(decodeEntities(m[1]), pageUrl).href; } catch {} }
  const err = new Error(status ? `login required (HTTP ${status})` : "login required (page redirects to login)");
  err.code = "LOGIN_REQUIRED";
  err.loginUrl = loginUrl || pageUrl;
  return err;
}

// Parse a pasted "Cookie: a=1; b=2" / "Authorization: Bearer x" block (one
// header per line, or a bare cookie value) into a headers object.
export function parseHeaders(input) {
  const out = {};
  const text = String(input || "").trim();
  if (!text) return out;
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const looksLikeHeader = (l) => /^[A-Za-z][A-Za-z0-9-]*\s*:\s*\S/.test(l);
  if (lines.length === 1 && !looksLikeHeader(lines[0])) {
    // Bare cookie value: "JSESSIONID=abc; token=xyz"
    out.cookie = lines[0];
    return out;
  }
  for (const line of lines) {
    const m = line.match(/^([A-Za-z][A-Za-z0-9-]*)\s*:\s*(.*)$/);
    if (m) out[m[1].toLowerCase()] = m[2].trim();
  }
  return out;
}

// Auth may arrive as a bare `cookie` value or a pasted `headers` block;
// both are merged (explicit cookie wins) so panel, tools and CLI agree.
function makeFetchPage(signal, fetchImpl, { cookie, headers } = {}) {
  const extraHeaders = { ...parseHeaders(headers) };
  const cookieHeader = normalizeCookie(cookie);
  if (cookieHeader) extraHeaders.cookie = cookieHeader;
  return async (current) => {
    const res = await fetchImpl(current, {
      signal, redirect: "follow",
      headers: {
        "user-agent": "dsh-docs-to-skill/0.4.7 (+https://github.com/iceloX/dsh-docs-to-skill)",
        ...extraHeaders,
      },
    });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) throw loginRequiredError(current, null, res.status);
      throw new Error("HTTP " + res.status);
    }
    const type = res.headers.get("content-type") || "";
    const okType = !type || /text\/|application\/xhtml|application\/octet-stream/i.test(type);
    if (!okType && !isMarkdownUrl(current)) throw new Error("not html");
    const body = await res.text();
    // Login-wall sniffing only applies to HTML pages; .md chapters are raw
    // markdown and may legitimately contain a password field example.
    if ((LOGIN_REDIRECT.test(body) && stripTags(body).length < 200) ||
        (!isMarkdownUrl(current) && LOGIN_FORM.test(body) && stripTags(body).length < 400)) {
      throw loginRequiredError(current, body);
    }
    return body;
  };
}

// Probe seed first to auto-widen prefix to sibling sections.
async function probeSeed(seed, prefix, fetchPage) {
  let seedHtml = null;
  let seedError = null;
  try { seedHtml = await fetchPage(seed.href); } catch (e) { seedError = e; /* counted in loop */ }
  let basePrefix = prefix;
  if (!basePrefix) {
    const linkPaths = seedHtml && !isMarkdownUrl(seed.href)
      ? extractLinkEntries(seedHtml, seed.href)
        .filter((e) => { try { return new URL(e.url).origin === seed.origin && !SKIP_EXT.test(new URL(e.url).pathname); } catch { return false; } })
        .map((e) => new URL(e.url).pathname)
      : [];
    basePrefix = autoPrefix(seed.pathname, linkPaths);
  }
  return { seedHtml, basePrefix, seedError };
}

function sectionOf(url, basePrefix, seedDir) {
  const p = new URL(url).pathname;
  let rel;
  if (p.startsWith(basePrefix)) rel = p.slice(basePrefix.length);
  else if (seedDir && p.startsWith(seedDir)) rel = p.slice(seedDir.length);
  else rel = p.replace(/^\//, "");
  return safeDecode(rel.split("/")[0] || "(root)");
}

function dedupeEntries(entries, origin) {
  const seen = new Set();
  return entries.filter((e) => {
    if (!e?.url || seen.has(e.url)) return false;
    try { if (new URL(e.url).origin !== origin) return false; } catch { return false; }
    if (SKIP_EXT.test(new URL(e.url).pathname)) return false;
    seen.add(e.url);
    return true;
  });
}

// Detect an amWiki / SPA handbook: index.html is only a shell and the real
// chapters are .md files, reached via #file= routes, direct .md links, or a
// $navigation.md the shell loads with JS (so the shell HTML may have no
// chapter links at all). Returns the chapter entries, or null.
async function discoverHandbook(seed, seedHtml, fetchPage, seedFile) {
  if (isMarkdownUrl(seed.href)) return null;
  if (!seedHtml && !seedFile) return null;
  const entries = seedHtml ? extractLinkEntries(seedHtml, seed.href) : [];
  const fileEntries = entries.filter((e) =>
    /(?:^|[?#&])file=/.test(e.raw) || isMarkdownUrl(e.url));
  // An entry URL carrying ?file=/#file= is amWiki by definition.
  const shellLike = Boolean(seedFile) ||
    /(^|\/)index\.html?$/i.test(seed.pathname) ||
    /amwiki|\$navigation|library\//i.test(seedHtml || "");
  if (!shellLike && fileEntries.length < 2) return null;

  const root = handbookRoot(seed.href);
  for (const candidate of ["library/$navigation.md", "$navigation.md",
                           "library/navigation.md", "navigation.md"]) {
    try {
      const navUrl = new URL(candidate, root).href;
      const navText = await fetchPage(navUrl);
      const navEntries = dedupeEntries(
        extractMarkdownLinkEntries(navText, navUrl)
          .filter((e) => isMarkdownUrl(e.url)),
        seed.origin);
      if (navEntries.length) return { entries: navEntries, navigationUrl: navUrl };
    } catch { /* try next candidate */ }
  }
  const direct = dedupeEntries(
    seedFile ? [...fileEntries, { url: seedFile, text: "", raw: "?file=" }] : fileEntries,
    seed.origin);
  if (direct.length >= 2 || (shellLike && direct.length >= 1)) {
    return { entries: direct, navigationUrl: null };
  }
  return null;
}

function commonEntryPrefix(entries, fallback) {
  if (!entries.length) return fallback;
  const dirs = entries.map((e) => {
    const p = new URL(e.url).pathname;
    return p.slice(0, p.lastIndexOf("/") + 1);
  });
  const common = commonDirPrefix(dirs);
  return common === "/" ? fallback : common;
}

// Same title twice (SPA shells all share the site title) is useless in a
// tree: keep the first, suffix the rest with their path.
function disambiguateTitles(pages, basePrefix) {
  const counts = new Map();
  for (const page of pages) counts.set(page.title, (counts.get(page.title) || 0) + 1);
  if ([...counts.values()].every((n) => n === 1)) return;
  const used = new Set();
  for (const page of pages) {
    if (counts.get(page.title) > 1 || used.has(page.title)) {
      const p = safeDecode(new URL(page.url).pathname);
      const rel = (p.startsWith(basePrefix) ? p.slice(basePrefix.length) : p)
        .replace(/\.(md|markdown|html?)$/i, "").replace(/\/$/, "");
      page.title = `${page.title} (${rel || p})`;
    }
    used.add(page.title);
  }
}

// Render pages as an indented tree by URL path hierarchy under the prefix.
function renderTree(seed, basePrefix, pages, sections) {
  const root = { dirs: new Map(), pages: [] };
  for (const page of [...pages].sort((a, b) => a.url.localeCompare(b.url))) {
    const rel = new URL(page.url).pathname.slice(basePrefix.length).replace(/\/$/, "");
    const parts = rel ? rel.split("/") : [];
    let node = root;
    for (const part of parts.slice(0, -1)) {
      if (!node.dirs.has(part)) node.dirs.set(part, { dirs: new Map(), pages: [] });
      node = node.dirs.get(part);
    }
    node.pages.push(page);
  }
  const count = (node) => node.pages.length + [...node.dirs.values()].reduce((a, d) => a + count(d), 0);
  const lines = [
    `${seed.origin}${basePrefix} (${pages.length} pages)`,
    "Sections: " + Object.entries(sections).map(([k, v]) => `${k} ${v}`).join(", "),
  ];
  const walk = (node, indent) => {
    const entries = [
      ...[...node.dirs.entries()].map(([name, dir]) => ({ name: name + "/", dir })),
      ...node.pages.map((p) => ({ page: p })),
    ];
    entries.forEach((e, i) => {
      const last = i === entries.length - 1;
      const branch = indent + (last ? "└── " : "├── ");
      if (e.dir) {
        lines.push(`${branch}${e.name} (${count(e.dir)} pages)`);
        walk(e.dir, indent + (last ? "    " : "│   "));
      } else {
        lines.push(`${branch}${e.page.title} — ${safeDecode(new URL(e.page.url).pathname)}`);
      }
    });
  };
  walk(root, "");
  return lines.join("\n");
}

// Shared crawl for plan + generate. Handles plain HTML docs sites and
// amWiki/SPA handbooks (shell index.html + .md chapters) alike.
async function crawlDocs({
  url, prefix, maxPages = 200, signal, fetchImpl = fetch, cookie, headers,
  include, excludeSections, onPage, collectMarkdown = false,
} = {}) {
  if (!url) throw new Error("url is required");
  const seed = new URL(url);
  // amWiki entry URLs look like index.html?file=000-Index/001-todo (or the
  // #file= hash variant): the chapter is library/000-Index/001-todo.md and
  // the handbook root is the plain index.html beside it. Normalize the seed
  // back to that shell so navigation discovery runs from the root; keep the
  // chapter itself as a fallback entry.
  const hasFileParam = /(?:^|[?#&])file=/.test(seed.search) ||
    /(?:^|[?#&])file=/.test(seed.hash);
  const seedFile = hasFileParam
    ? normalizeLink(seed.hash || seed.search, seed.href)
    : null;
  seed.hash = "";
  if (seedFile) seed.search = "";
  const fetchPage = makeFetchPage(signal, fetchImpl, { cookie, headers });
  const { seedHtml, basePrefix: probedPrefix, seedError } = await probeSeed(seed, prefix, fetchPage);
  const seedDir = handbookRoot(seed.href);

  const includeEntries = include?.length
    ? dedupeEntries(include.map((u) => ({ url: normalizeLink(u, seed.href) || u, text: "" })), seed.origin)
    : null;
  const handbook = includeEntries ? null : await discoverHandbook(seed, seedHtml, fetchPage, seedFile);

  let basePrefix = prefix;
  if (!basePrefix && handbook) basePrefix = commonEntryPrefix(handbook.entries, seedDir.replace(seed.origin, ""));
  if (!basePrefix && includeEntries?.length && includeEntries.every((e) => isMarkdownUrl(e.url))) {
    basePrefix = commonEntryPrefix(includeEntries, seedDir.replace(seed.origin, ""));
  }
  if (!basePrefix) basePrefix = probedPrefix;

  const excludeSet = new Set(excludeSections || []);
  const pathDepth = (u) => {
    const p = new URL(u).pathname;
    const rel = p.startsWith(basePrefix) ? p.slice(basePrefix.length) : "";
    return Math.max(0, rel.split("/").filter(Boolean).length - 1);
  };

  let initial;
  if (includeEntries) initial = includeEntries;
  else if (handbook) initial = handbook.entries;
  else if (seedFile && seedFile !== seed.href) initial = [{ url: seedFile, text: "" }];
  else initial = [{ url: seed.href, text: "" }];

  const seen = new Set(initial.map((e) => e.url));
  const queue = initial.map((e) => ({
    url: e.url, text: e.text || "",
    depth: handbook || includeEntries ? pathDepth(e.url) : 0,
  }));
  const pages = [];
  const skippedUrls = [];
  const contentHashes = new Set();
  let skipped = 0, duplicates = 0, excluded = 0;
  // Login page URL when the seed itself hit a login wall (probe or crawl).
  let seedLogin = seedError?.code === "LOGIN_REQUIRED"
    ? seedError.loginUrl || seed.href : null;
  const cache = new Map(seedHtml ? [[seed.href, seedHtml]] : []);

  const allowed = (entry) => {
    let u;
    try { u = new URL(entry.url); } catch { return false; }
    if (u.origin !== seed.origin || SKIP_EXT.test(u.pathname)) return false;
    if (handbook) {
      return u.pathname.startsWith(seedDir.replace(seed.origin, "")) &&
        (isMarkdownUrl(entry.url) || u.pathname.startsWith(basePrefix));
    }
    return u.pathname.startsWith(basePrefix);
  };

  while (queue.length && pages.length < maxPages) {
    const batch = queue.splice(0, Math.min(5, maxPages - pages.length));
    const fetched = await Promise.all(batch.map(async (item) => {
      try { return { ...item, body: cache.get(item.url) ?? await fetchPage(item.url) }; }
      catch (e) { return { ...item, error: String(e.message || e), code: e?.code, loginUrl: e?.loginUrl }; }
    }));
    for (const { url: current, text, depth, body, error, code, loginUrl } of fetched) {
      if (error) {
        skipped++; skippedUrls.push(current + " (" + error + ")");
        if (code === "LOGIN_REQUIRED" && !seedLogin) seedLogin = loginUrl || current;
        continue;
      }
      const looksHtml = /<(html|body|main|article|div|p|h[1-6])[\s>]/i.test(body.slice(0, 4000));
      const isMd = isMarkdownUrl(current) || !looksHtml;

      // Discover links first so an excluded page still leads onwards.
      if (!includeEntries) {
        const links = isMd
          ? extractMarkdownLinkEntries(body, current)
          : extractLinkEntries(body, current);
        for (const entry of links) {
          if (seen.has(entry.url) || !allowed(entry)) continue;
          seen.add(entry.url);
          if (excludeSet.has(sectionOf(entry.url, basePrefix, seedDir.replace(seed.origin, "")))) {
            excluded++;
            continue;
          }
          queue.push({ url: entry.url, text: entry.text, depth: depth + 1 });
        }
      }
      if (excludeSet.has(sectionOf(current, basePrefix, seedDir.replace(seed.origin, "")))) {
        excluded++;
        continue;
      }

      const linkTitle = text && !/^https?:\/\//i.test(text) ? text : "";
      const title = linkTitle ||
        (isMd ? markdownTitle(body) : extractTitle(body, current)) ||
        titleFromUrl(current);

      let markdown = "";
      if (collectMarkdown || isMd) {
        markdown = isMd ? body.trim() : htmlToMarkdown(body, current);
        if (!isMd) {
          const demos = extractIframes(body, current);
          if (demos.length) markdown += "\n\n## Demo pages\n\n" + demos.map((d) => "- " + d).join("\n");
        }
      }
      if (collectMarkdown) {
        if (!markdown.trim()) { skipped++; skippedUrls.push(current + " (empty)"); continue; }
        const hash = createHash("sha256").update(markdown).digest("hex");
        if (contentHashes.has(hash)) { duplicates++; continue; }
        contentHashes.add(hash);
      }
      const firstPara = markdown.split("\n\n")
        .find((b) => b && !/^[#|`>-]/.test(b) && (b.match(/\]\(/g) || []).length < 3) || "";
      pages.push({
        title, url: current, depth,
        section: sectionOf(current, basePrefix, seedDir.replace(seed.origin, "")),
        kind: isMd ? "markdown" : "html",
        markdown,
        summary: firstPara.replace(/\s+/g, " ").slice(0, 120),
      });
      onPage?.(pages[pages.length - 1], pages.length);
    }
  }

  disambiguateTitles(pages, basePrefix);
  return {
    seed, basePrefix, pages, skipped, skippedUrls, duplicates, excluded,
    handbook: Boolean(handbook),
    includeCount: includeEntries?.length || 0,
    excludeSet, seedLogin,
  };
}

/**
 * Stage 1 of the three-stage flow: visit the docs site and build a
 * directory tree (titles + links only, nothing written) so the user can
 * confirm scope before anything is pulled into a skill.
 * @returns {Promise<{prefix:string,total:number,tree:string,
 *   pages:Array<{title:string,url:string,depth:number,section:string}>,
 *   sections:Object<string,number>,skippedUrls:string[]}>}
 */
export async function planDocs(options = {}) {
  const { seed, basePrefix, pages, skippedUrls, seedLogin } = await crawlDocs(options);
  if (!pages.length) {
    // Surface the real cause when the seed hit a login wall, so the panel can
    // offer to open the login page instead of a generic "nothing fetched".
    if (seedLogin) {
      const err = loginRequiredError(seed.href, null);
      err.loginUrl = seedLogin;
      throw err;
    }
    throw new Error(`No pages fetched from ${options.url} (skipped ${skippedUrls.length})`);
  }
  const publicPages = pages.map(({ markdown, summary, ...rest }) => rest);
  const sections = publicPages.reduce((a, p) => (a[p.section] = (a[p.section] || 0) + 1, a), {});
  return {
    prefix: basePrefix,
    total: publicPages.length,
    tree: renderTree(seed, basePrefix, publicPages, sections),
    pages: publicPages,
    sections,
    skippedUrls,
  };
}

/**
 * Stage 2+3: crawl a docs site (same origin, same path prefix, BFS) and
 * write a skill. Pass `include` (confirmed page URLs from planDocs) to pull
 * only those pages, and/or `excludeSections` (section names) to drop whole
 * sections. Neither given = crawl everything under the prefix (unchanged).
 * @returns {Promise<{skillDir:string, skillName:string, pages:Array, skipped:number}>}
 */
export async function docsToSkill({
  url, outputDir = ".", skillName, maxPages = 200, prefix, signal,
  fetchImpl = fetch, cookie, headers, onPage, include, excludeSections,
} = {}) {
  const crawl = await crawlDocs({
    url, prefix, maxPages, signal, fetchImpl, cookie, headers,
    include, excludeSections, collectMarkdown: true,
  });
  const { seed, basePrefix, skipped, skippedUrls, duplicates, excluded, excludeSet, seedLogin } = crawl;
  if (!crawl.pages.length) {
    if (seedLogin) {
      const err = loginRequiredError(seed.href, null);
      err.loginUrl = seedLogin;
      throw err;
    }
    throw new Error(`No pages fetched from ${url} (skipped ${skipped})`);
  }
  const name = sanitizeSkillName(skillName || seed.hostname + basePrefix);
  const skillDir = path.join(outputDir, name);
  const refDir = path.join(skillDir, "references");
  await mkdir(refDir, { recursive: true });

  const pages = [];
  const usedSlugs = new Map();
  for (const page of crawl.pages) {
    let slug = pageSlug(page.url, basePrefix);
    if (usedSlugs.has(slug) && usedSlugs.get(slug) !== page.url) {
      let i = 2;
      while (usedSlugs.has(`${slug}-${i}`)) i++;
      slug = `${slug}-${i}`;
    }
    usedSlugs.set(slug, page.url);
    const file = `references/${slug}.md`;
    // Raw markdown already starts with its own heading; don't stack another.
    const body = page.kind === "markdown" && /^#\s/.test(page.markdown)
      ? page.markdown
      : `# ${page.title}\n\n${page.markdown}`;
    await writeFile(path.join(skillDir, file),
      `${body}\n\nSource: ${page.url}\n`, "utf8");
    const { markdown, depth, kind, ...rest } = page;
    pages.push({ ...rest, file });
    onPage?.(pages[pages.length - 1], pages.length);
  }

  const indexRows = pages.map((p) =>
    `| ${p.title.replace(/\|/g, "\\|")} | [${p.file}](${p.file}) | ${p.summary.replace(/\|/g, "\\|")} |`).join("\n");
  const skillMd = `---
name: ${name}
description: Reference docs generated from ${seed.origin}${basePrefix} (${pages.length} pages). Use when working with this documentation set; read the matching references/*.md file instead of guessing APIs or options.
---

# ${name}

Generated by dsh-docs-to-skill from ${seed.href} on ${new Date().toISOString().slice(0, 10)}.
${pages.length} pages under \`${seed.origin}${basePrefix}\` (prefix auto-widened from seed if sibling sections were linked).
Coverage by section: ${Object.entries(pages.reduce((a,p)=>(a[p.section]=(a[p.section]||0)+1,a),{})).map(([k,v])=>k+" "+v).join(", ")}.
Skipped ${skipped}, duplicates ${duplicates}${excluded ? `, excluded ${excluded} (sections: ${[...excludeSet].join(", ")})` : ""}${crawl.includeCount ? `, limited to ${crawl.includeCount} user-confirmed pages` : ""}.${skippedUrls.length ? "\nSkipped URLs:\n" + skippedUrls.slice(0,20).map(u=>"- "+u).join("\n") : ""}

## How to use

1. Find the relevant page in the index below.
2. Read only that \`references/*.md\` file; do not load all of them.
3. Treat tables (attributes / methods / events / options) as authoritative.
   Do not invent APIs, attributes, or options that are not in the reference.
4. If the reference does not cover it, say so instead of guessing.

## Index

| Page | File | Summary |
| --- | --- | --- |
${indexRows}
`;
  await writeFile(path.join(skillDir, "SKILL.md"), skillMd, "utf8");
  return { skillDir, skillName: name, pages, skipped, skippedUrls, duplicates, excluded, prefix: basePrefix };
}

/**
 * Fetch one page and return its title + Markdown, for panel preview.
 * Markdown chapters (incl. #file= routes) return their raw source.
 * Nothing is written.
 * @returns {Promise<{title:string,url:string,markdown:string}>}
 */
/**
 * Probe one page with the given auth to tell whether the site is now
 * accessible, so the panel can guide login without a full crawl.
 * @returns {Promise<{ok:boolean, title?:string, loginUrl?:string, error?:string}>}
 */
export async function testLogin({ url, signal, fetchImpl = fetch, cookie, headers } = {}) {
  if (!url) throw new Error("url is required");
  const raw = new URL(url);
  const fileRoute = /(?:^|[?#&])file=/.test(raw.search) ? raw.search
    : /(?:^|[?#&])file=/.test(raw.hash) ? raw.hash : "";
  const target = (fileRoute && normalizeLink(fileRoute, raw.href)) || (() => {
    raw.hash = "";
    return raw.href;
  })();
  try {
    const body = await makeFetchPage(signal, fetchImpl, { cookie, headers })(target);
    const title = isMarkdownUrl(target)
      ? markdownTitle(body) || titleFromUrl(target)
      : extractTitle(body, target);
    return { ok: true, title };
  } catch (e) {
    if (e?.code === "LOGIN_REQUIRED") return { ok: false, loginUrl: e.loginUrl };
    return { ok: false, error: String(e?.message || e) };
  }
}

export async function previewPage({ url, signal, fetchImpl = fetch, cookie, headers } = {}) {
  if (!url) throw new Error("url is required");
  const raw = new URL(url);
  const fileRoute = /(?:^|[?#&])file=/.test(raw.search) ? raw.search
    : /(?:^|[?#&])file=/.test(raw.hash) ? raw.hash : "";
  const target = (fileRoute && normalizeLink(fileRoute, raw.href)) || (() => {
    raw.hash = "";
    return raw.href;
  })();
  const body = await makeFetchPage(signal, fetchImpl, { cookie, headers })(target);
  const looksHtml = /<(html|body|main|article|div|p|h[1-6])[\s>]/i.test(body.slice(0, 4000));
  if (isMarkdownUrl(target) || !looksHtml) {
    return { title: markdownTitle(body) || titleFromUrl(target), url: target, markdown: body.trim() };
  }
  let markdown = htmlToMarkdown(body, target);
  const demos = extractIframes(body, target);
  if (demos.length) markdown += "\n\n## Demo pages\n\n" + demos.map((d) => "- " + d).join("\n");
  return { title: extractTitle(body, target), url: target, markdown };
}
