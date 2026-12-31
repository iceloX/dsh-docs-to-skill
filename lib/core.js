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

export function extractLinks(html, baseUrl) {
  const out = [];
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"']+)["']/gi)) {
    try {
      const u = new URL(decodeEntities(m[1]), baseUrl);
      u.hash = "";
      out.push(u.href);
    } catch { /* ignore */ }
  }
  return out;
}

function pageSlug(url, prefix) {
  const p = new URL(url).pathname;
  let rel = p.startsWith(prefix) ? p.slice(prefix.length) : p;
  rel = rel.replace(/\/index\.html?$/i, "").replace(/\.html?$/i, "");
  return sanitizeSkillName(rel) === "docs-skill" ? "index" : sanitizeSkillName(rel);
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

function makeFetchPage(signal, fetchImpl, extraHeaders = {}) {
  return async (current) => {
    const res = await fetchImpl(current, {
      signal, redirect: "follow",
      headers: {
        "user-agent": "dsh-docs-to-skill/0.4 (+https://github.com/iceloX/dsh-docs-to-skill)",
        ...extraHeaders,
      },
    });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) throw loginRequiredError(current, null, res.status);
      throw new Error("HTTP " + res.status);
    }
    const type = res.headers.get("content-type") || "";
    if (type && !/text\/html|application\/xhtml/i.test(type)) throw new Error("not html");
    const html = await res.text();
    if ((LOGIN_REDIRECT.test(html) && stripTags(html).length < 200) ||
        (LOGIN_FORM.test(html) && stripTags(html).length < 400)) {
      throw loginRequiredError(current, html);
    }
    return html;
  };
}

// Probe seed first to auto-widen prefix to sibling sections.
async function probeSeed(seed, prefix, fetchPage) {
  let seedHtml = null;
  try { seedHtml = await fetchPage(seed.href); } catch { /* counted in loop */ }
  let basePrefix = prefix;
  if (!basePrefix) {
    const linkPaths = seedHtml ? extractLinks(seedHtml, seed.href)
      .filter((l) => { try { return new URL(l).origin === seed.origin && !SKIP_EXT.test(new URL(l).pathname); } catch { return false; } })
      .map((l) => new URL(l).pathname) : [];
    basePrefix = autoPrefix(seed.pathname, linkPaths);
  }
  return { seedHtml, basePrefix };
}

function sectionOf(url, basePrefix) {
  const p = new URL(url).pathname;
  const rel = p.startsWith(basePrefix) ? p.slice(basePrefix.length) : p.replace(/^\//, "");
  return rel.split("/")[0] || "(root)";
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
        lines.push(`${branch}${e.page.title} — ${new URL(e.page.url).pathname}`);
      }
    });
  };
  walk(root, "");
  return lines.join("\n");
}

/**
 * Stage 1 of the three-stage flow: visit the docs site and build a
 * directory tree (titles + links only, nothing written) so the user can
 * confirm scope before anything is pulled into a skill.
 * @returns {Promise<{prefix:string,total:number,tree:string,
 *   pages:Array<{title:string,url:string,depth:number,section:string}>,
 *   sections:Object<string,number>,skippedUrls:string[]}>}
 */
export async function planDocs({
  url, prefix, maxPages = 200, signal, fetchImpl = fetch, headers,
} = {}) {
  if (!url) throw new Error("url is required");
  const seed = new URL(url);
  seed.hash = "";
  const fetchPage = makeFetchPage(signal, fetchImpl, parseHeaders(headers));
  const { seedHtml, basePrefix } = await probeSeed(seed, prefix, fetchPage);

  const seen = new Set([seed.href]);
  const queue = [{ url: seed.href, depth: 0 }];
  const pages = [];
  const skippedUrls = [];
  const cache = new Map(seedHtml ? [[seed.href, seedHtml]] : []);
  let seedLogin = null; // login page URL when the seed itself hit a login wall

  while (queue.length && pages.length < maxPages) {
    const batch = queue.splice(0, Math.min(5, maxPages - pages.length));
    const fetched = await Promise.all(batch.map(async ({ url: current, depth }) => {
      try { return { current, depth, html: cache.get(current) ?? await fetchPage(current) }; }
      catch (e) { return { current, depth, error: String(e.message || e), code: e?.code, loginUrl: e?.loginUrl }; }
    }));
    for (const { current, depth, html, error, code, loginUrl } of fetched) {
      if (error) {
        skippedUrls.push(current + " (" + error + ")");
        if (code === "LOGIN_REQUIRED" && current === seed.href) seedLogin = loginUrl || current;
        continue;
      }
      pages.push({
        title: extractTitle(html, current),
        url: current,
        depth,
        section: sectionOf(current, basePrefix),
      });
      for (const link of extractLinks(html, current)) {
        if (seen.has(link) || SKIP_EXT.test(new URL(link).pathname)) continue;
        const u = new URL(link);
        if (u.origin !== seed.origin || !u.pathname.startsWith(basePrefix)) continue;
        seen.add(link);
        queue.push({ url: link, depth: depth + 1 });
      }
    }
  }

  if (!pages.length) {
    // Surface the real cause when the seed hit a login wall, so the panel can
    // offer to open the login page instead of a generic "nothing fetched".
    if (seedLogin) {
      const err = loginRequiredError(seed.href, null);
      err.loginUrl = seedLogin;
      throw err;
    }
    throw new Error(`No pages fetched from ${url} (skipped ${skippedUrls.length})`);
  }
  const sections = pages.reduce((a, p) => (a[p.section] = (a[p.section] || 0) + 1, a), {});
  return {
    prefix: basePrefix,
    total: pages.length,
    tree: renderTree(seed, basePrefix, pages, sections),
    pages,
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
  fetchImpl = fetch, onPage, include, excludeSections, headers,
} = {}) {
  if (!url) throw new Error("url is required");
  const seed = new URL(url);
  seed.hash = "";
  const fetchPage = makeFetchPage(signal, fetchImpl, parseHeaders(headers));
  const { seedHtml, basePrefix } = await probeSeed(seed, prefix, fetchPage);
  const includeSet = include?.length
    ? new Set(include.map((u) => { const x = new URL(u, seed.href); x.hash = ""; return x.href; }))
    : null;
  const excludeSet = new Set(excludeSections || []);
  const name = sanitizeSkillName(skillName || seed.hostname + basePrefix);
  const skillDir = path.join(outputDir, name);
  const refDir = path.join(skillDir, "references");
  await mkdir(refDir, { recursive: true });

  // include mode: pull exactly the confirmed pages, no link expansion.
  const initial = includeSet
    ? [...includeSet].filter((u) => new URL(u).origin === seed.origin)
    : [seed.href];
  const seen = new Set(initial);
  const queue = [...initial];
  const pages = [];
  const usedSlugs = new Map();
  const contentHashes = new Set();
  const skippedUrls = [];
  let skipped = 0, duplicates = 0, excluded = 0;
  const cache = new Map(seedHtml ? [[seed.href, seedHtml]] : []);

  while (queue.length && pages.length < maxPages) {
    const batch = queue.splice(0, Math.min(5, maxPages - pages.length));
    const fetched = await Promise.all(batch.map(async (current) => {
      try { return { current, html: cache.get(current) ?? await fetchPage(current) }; }
      catch (e) { return { current, error: String(e.message || e) }; }
    }));
    for (const { current, html, error } of fetched) {
      if (error) { skipped++; skippedUrls.push(current + " (" + error + ")"); continue; }
      // Discover links first so an excluded seed page still leads onwards.
      if (!includeSet) {
        for (const link of extractLinks(html, current)) {
          if (seen.has(link) || SKIP_EXT.test(new URL(link).pathname)) continue;
          const u = new URL(link);
          if (u.origin !== seed.origin || !u.pathname.startsWith(basePrefix)) continue;
          if (excludeSet.has(sectionOf(link, basePrefix))) { excluded++; seen.add(link); continue; }
          seen.add(link);
          queue.push(link);
        }
      }
      if (excludeSet.has(sectionOf(current, basePrefix))) { excluded++; continue; }
      const title = extractTitle(html, current);
      let markdown = htmlToMarkdown(html, current);
      const demos = extractIframes(html, current);
      if (demos.length) markdown += "\n\n## Demo pages\n\n" + demos.map((d) => "- " + d).join("\n");
      if (!markdown.trim()) { skipped++; skippedUrls.push(current + " (empty)"); continue; }
      const hash = createHash("sha256").update(markdown).digest("hex");
      if (contentHashes.has(hash)) { duplicates++; continue; }
      contentHashes.add(hash);
      let slug = pageSlug(current, basePrefix);
      if (usedSlugs.has(slug) && usedSlugs.get(slug) !== current) {
        let i = 2;
        while (usedSlugs.has(`${slug}-${i}`)) i++;
        slug = `${slug}-${i}`;
      }
      usedSlugs.set(slug, current);
      const file = `references/${slug}.md`;
      await writeFile(path.join(skillDir, file),
        `# ${title}\n\nSource: ${current}\n\n${markdown}\n`, "utf8");
      const firstPara = markdown.split("\n\n").find((b) => b && !/^[#|`>-]/.test(b) && (b.match(/\]\(/g) || []).length < 3) || "";
      const section = sectionOf(current, basePrefix);
      pages.push({ title, url: current, file, section, summary: firstPara.replace(/\s+/g, " ").slice(0, 120) });
      onPage?.(pages[pages.length - 1], pages.length);
    }
  }

  if (!pages.length) throw new Error(`No pages fetched from ${url} (skipped ${skipped})`);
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
Skipped ${skipped}, duplicates ${duplicates}${excluded ? `, excluded ${excluded} (sections: ${[...excludeSet].join(", ")})` : ""}${includeSet ? `, limited to ${includeSet.size} user-confirmed pages` : ""}.${skippedUrls.length ? "\nSkipped URLs:\n" + skippedUrls.slice(0,20).map(u=>"- "+u).join("\n") : ""}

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
 * Nothing is written.
 * @returns {Promise<{title:string,url:string,markdown:string}>}
 */
/**
 * Probe one page with the given headers to tell whether the site is now
 * accessible, so the panel can guide login without a full crawl.
 * @returns {Promise<{ok:boolean, title?:string, loginUrl?:string, error?:string}>}
 */
export async function testLogin({ url, signal, fetchImpl = fetch, headers } = {}) {
  if (!url) throw new Error("url is required");
  const target = new URL(url);
  target.hash = "";
  try {
    const html = await makeFetchPage(signal, fetchImpl, parseHeaders(headers))(target.href);
    return { ok: true, title: extractTitle(html, target.href) };
  } catch (e) {
    if (e?.code === "LOGIN_REQUIRED") return { ok: false, loginUrl: e.loginUrl };
    return { ok: false, error: String(e?.message || e) };
  }
}

export async function previewPage({ url, signal, fetchImpl = fetch, headers } = {}) {
  if (!url) throw new Error("url is required");
  const target = new URL(url);
  target.hash = "";
  const html = await makeFetchPage(signal, fetchImpl, parseHeaders(headers))(target.href);
  let markdown = htmlToMarkdown(html, target.href);
  const demos = extractIframes(html, target.href);
  if (demos.length) markdown += "\n\n## Demo pages\n\n" + demos.map((d) => "- " + d).join("\n");
  return { title: extractTitle(html, target.href), url: target.href, markdown };
}
