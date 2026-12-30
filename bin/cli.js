#!/usr/bin/env node
// Standalone CLI (no DSH needed): node bin/cli.js <url> [--out DIR] [--name NAME] [--max N] [--prefix /docs/]
import { docsToSkill } from "../lib/core.js";

const args = process.argv.slice(2);
const url = args.find((a) => !a.startsWith("--"));
const opt = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
if (!url) {
  console.error("Usage: dsh-docs-to-skill <docs-url> [--out DIR] [--name NAME] [--max N] [--prefix /path/]");
  process.exit(2);
}
const result = await docsToSkill({
  url,
  outputDir: opt("--out", "."),
  skillName: opt("--name"),
  maxPages: Number(opt("--max", "200")),
  prefix: opt("--prefix"),
  onPage: (p, n) => console.log(`[${n}] ${p.title} -> ${p.file}`),
});
console.log(`Done: ${result.skillDir} (${result.pages.length} pages, ${result.skipped} skipped)`);
