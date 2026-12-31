#!/usr/bin/env node
// Standalone CLI (no DSH needed), three-stage flow:
//   node bin/cli.js <url> --plan                      # stage 1: print directory tree only
//   node bin/cli.js <url> --exclude faq,changelog     # stage 2+3: pull confirmed scope, write skill
//   node bin/cli.js <url> [--out DIR] [--name NAME] [--max N] [--prefix /docs/]
//   --out defaults to the DSH skills directory (DSH_HOME/skills or ~/.dsh/skills).
import { defaultSkillsDir, docsToSkill, planDocs } from "../lib/core.js";

const args = process.argv.slice(2);
const url = args.find((a) => !a.startsWith("--"));
const opt = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
if (!url) {
  console.error("Usage: dsh-docs-to-skill <docs-url> [--plan] [--exclude section1,section2] [--out DIR] [--name NAME] [--max N] [--prefix /path/] [--header 'Cookie: ...']");
  process.exit(2);
}

if (args.includes("--plan")) {
  const plan = await planDocs({
    url,
    maxPages: Number(opt("--max", "200")),
    prefix: opt("--prefix"),
    headers: opt("--header") || process.env.DSH_DOCS_COOKIE,
  });
  console.log(plan.tree);
  if (plan.skippedUrls.length) {
    console.log("\nUnreachable:");
    for (const u of plan.skippedUrls.slice(0, 20)) console.log("- " + u);
  }
  console.log("\nConfirm the scope, then re-run without --plan (add --exclude section1,section2 to drop sections).");
} else {
  const exclude = opt("--exclude");
  const result = await docsToSkill({
    url,
    outputDir: opt("--out", defaultSkillsDir()),
    skillName: opt("--name"),
    maxPages: Number(opt("--max", "200")),
    prefix: opt("--prefix"),
    headers: opt("--header") || process.env.DSH_DOCS_COOKIE,
    excludeSections: exclude ? exclude.split(",").map((s) => s.trim()).filter(Boolean) : undefined,
    onPage: (p, n) => console.log(`[${n}] ${p.title} -> ${p.file}`),
  });
  console.log(`Done: ${result.skillDir} (${result.pages.length} pages, ${result.skipped} skipped, ${result.excluded} excluded)`);
}
