// Scores published pages with the quality evaluator:  npm run seo:score -- /path/ [/path/ ...]
//
// Each page is scored as many times as config.json says (quality.runs) and judged on the
// medians, exactly as the gate does. Prints the scorecard; changes nothing.
// Used to check an edited page in a proposal pull request.

import "dotenv/config";

import Anthropic from "@anthropic-ai/sdk";

import { GENERATED_CONTENT } from "../../src/seo/generated/index";
import { generatedPath } from "../../src/seo/generatedPage";
import { SEO_PAGES, findSeoPage } from "../../src/seo/registry";
import { CONFIG } from "./config";
import { CRITERIA, EVAL_MODEL, evaluateRuns, gate } from "./evaluate";
import { searchConsoleEvidence } from "./research";

const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

async function main() {
  const paths = process.argv.slice(2).filter((a) => a.startsWith("/"));
  if (!paths.length) throw new Error("give at least one page path, for example: npm run seo:score -- /prayer-mats-for-kids/");
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set. Put it in .env or the environment.");
  const client = new Anthropic();

  for (const p of paths) {
    const page = findSeoPage(p);
    if (!page) throw new Error(`${p} is not a page on the site`);
    // A generated page records its target query; for other pages the heading stands in.
    const targetQuery = GENERATED_CONTENT.find((c) => generatedPath(c.slug) === p)?.targetQueries[0] ?? page.h1.toLowerCase();
    const runs = await evaluateRuns(client, { page, targetQuery, evidence: searchConsoleEvidence(targetQuery), otherPages: SEO_PAGES.filter((o) => o.path !== p) });
    const v = gate(runs);

    console.log(`## ${p}

Target query: ${targetQuery}. Model \`${EVAL_MODEL}\`, ${runs.length} runs.

**${v.pass ? "Pass" : "FAIL"}: ${v.total} of 100** (pass mark ${CONFIG.quality.passMark}; totals per run ${v.runTotals.join(" / ")}).${v.pass ? "" : ` Failed on: ${v.failedOn.join("; ")}.`}

| Criterion | Each run | Median | Floor | Justification (from a median run) |
|---|---|---|---|---|
${CRITERIA.map((c) => {
  const floor = CONFIG.quality.floors[c.key];
  return `| ${c.name} | ${runs.map((e) => e[c.key].score).join(" / ")} | ${v.medians[c.key]} / ${c.max} | ${floor ?? "-"} | ${cell(runs.find((e) => e[c.key].score === v.medians[c.key])![c.key].justification)} |`;
}).join("\n")}

Invented facts per run: ${runs.map((e) => e.inventedFacts.length).join(" / ")}
${[...new Set(runs.flatMap((e) => e.inventedFacts))].map((f) => `- ${f}`).join("\n")}

Accuracy justification, every run:
${runs.map((e, i) => `${i + 1}. (${e.accuracy.score}) ${e.accuracy.justification}`).join("\n")}
`);
  }
}

main().catch((error: unknown) => {
  console.error(`seo:score failed: ${error instanceof Anthropic.APIError ? `Claude API error ${error.status}: ${error.message}` : error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
