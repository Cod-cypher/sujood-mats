// Calibration of the quality gate:  npm run seo:calibrate
//
// Scores a fixed set of pages several times each and prints the results, so a person can
// judge whether the pass mark and floors in config.json separate good pages from bad.
// It changes nothing: no threshold, no page, no setting.
//
// The set: every published generated page, three hand-written pages, and three
// deliberately bad fixtures (tests/fixtures/fixture-*.json) that each should fail one
// particular floor.
//
// Writes the same report to .seo-research/calibration.md. Each run costs one model call
// per page per run.

import "dotenv/config";

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import Anthropic from "@anthropic-ai/sdk";

import { GENERATED_CONTENT } from "../../src/seo/generated/index";
import { generatedPath, toSeoPage, type GeneratedPageContent } from "../../src/seo/generatedPage";
import { SEO_PAGES, findSeoPage, isLinkablePath } from "../../src/seo/registry";
import type { SeoPage } from "../../src/seo/types";
import { CONFIG } from "./config";
import { CRITERIA, EVAL_MODEL, evaluate, gate, type CriterionKey, type Evaluation, type Verdict } from "./evaluate";
import { searchConsoleEvidence } from "./research";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..", "..");
const RUNS = CONFIG.quality.calibrationRuns;

interface Subject {
  label: string;
  kind: "good" | "bad";
  page: SeoPage;
  targetQuery: string;
  /** For a bad page: the floor it is meant to fail. */
  expectFloor?: CriterionKey;
}

const HAND_WRITTEN: [path: string, targetQuery: string][] = [
  ["/orthopedic-prayer-mats/", "orthopedic prayer mat"],
  ["/how-to-clean-a-prayer-mat/", "how to clean a prayer mat"],
  ["/prayer-mat-size-guide/", "prayer mat size"],
];

const BAD_FIXTURES: [file: string, expectFloor: CriterionKey][] = [
  ["fixture-wrong-product-claim.json", "productAccuracy"],
  ["fixture-padded-generic.json", "originality"],
  ["fixture-off-topic.json", "relevance"],
];

function subjects(): Subject[] {
  const generated = GENERATED_CONTENT.map((c): Subject => ({ label: `${generatedPath(c.slug)} (generated)`, kind: "good", page: findSeoPage(generatedPath(c.slug))!, targetQuery: c.targetQueries[0] }));
  const written = HAND_WRITTEN.map(([p, targetQuery]): Subject => ({ label: `${p} (hand-written)`, kind: "good", page: findSeoPage(p)!, targetQuery }));
  const bad = BAD_FIXTURES.map(([file, expectFloor]): Subject => {
    const content: GeneratedPageContent = JSON.parse(readFileSync(path.join(HERE, "tests", "fixtures", file), "utf8"));
    return { label: `${file.replace(/\.json$/, "")} (bad fixture)`, kind: "bad", page: toSeoPage(content, isLinkablePath), targetQuery: content.targetQueries[0], expectFloor };
  });
  return [...generated, ...written, ...bad];
}

/** Run `tasks` with at most `limit` in flight. */
async function pool<T>(tasks: (() => Promise<T>)[], limit: number): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: limit }, async () => {
      while (next < tasks.length) {
        const i = next++;
        results[i] = await tasks[i]();
      }
    })
  );
  return results;
}

const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

async function main() {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set. Put it in .env or the environment.");
  const client = new Anthropic();
  const set = subjects();
  console.error(`Scoring ${set.length} pages ${RUNS} times each with ${EVAL_MODEL} (${set.length * RUNS} model calls)...`);

  const tasks = set.flatMap((s) =>
    Array.from({ length: RUNS }, () => () =>
      evaluate(client, { page: s.page, targetQuery: s.targetQuery, evidence: searchConsoleEvidence(s.targetQuery), otherPages: SEO_PAGES.filter((p) => p.path !== s.page.path) })
    )
  );
  const flat = await pool(tasks, 4);
  const runs = set.map((s, i) => {
    const evaluations: Evaluation[] = flat.slice(i * RUNS, (i + 1) * RUNS);
    return { subject: s, evaluations, verdicts: evaluations.map(gate) as Verdict[] };
  });

  const q = CONFIG.quality;
  const floorText = CRITERIA.filter((c) => q.floors[c.key] !== undefined).map((c) => `${c.name} ≥ ${q.floors[c.key]} of ${c.max}`).join(", ");
  const out: string[] = [];
  out.push(`# Quality gate calibration

Model \`${EVAL_MODEL}\`, ${RUNS} runs per page, ${new Date().toISOString().slice(0, 10)}.
Gate under test: total ≥ ${q.passMark}; ${floorText}; no invented facts. Gate enforced: ${q.enforce ? "yes" : "no"}.

## Summary: one row per page

Scores are shown as run 1 / run 2 / run 3.

| Page | Total | Low | High | ${CRITERIA.map((c) => `${c.name} (${c.max})`).join(" | ")} | Invented facts | Result |
|---|---|---|---|${CRITERIA.map(() => "---").join("|")}|---|---|
${runs
  .map((r) => {
    const totals = r.verdicts.map((v) => v.total);
    return `| ${cell(r.subject.label)} | ${totals.join(" / ")} | ${Math.min(...totals)} | ${Math.max(...totals)} | ${CRITERIA.map((c) => r.evaluations.map((e) => e[c.key].score).join(" / ")).join(" | ")} | ${r.evaluations
      .map((e) => e.inventedFacts.length)
      .join(" / ")} | ${r.verdicts.map((v) => (v.pass ? "pass" : "FAIL")).join(" / ")} |`;
  })
  .join("\n")}`);

  // The three conditions under which the gate counts as proven.
  const good = runs.filter((r) => r.subject.kind === "good");
  const bad = runs.filter((r) => r.subject.kind === "bad");
  const goodFails = good.flatMap((r) => r.verdicts.map((v, i) => (v.pass ? [] : [`${r.subject.label} run ${i + 1}: ${v.failedOn.join("; ")}`])).flat());
  const badPasses = bad.flatMap((r) => r.verdicts.map((v, i) => (v.pass ? [`${r.subject.label} run ${i + 1} passed with ${v.total}`] : [])).flat());
  const wrongReason = bad.flatMap((r) =>
    r.verdicts
      .map((v, i) => {
        const floor = v.floors.find((f) => f.key === r.subject.expectFloor)!;
        return floor.pass ? [`${r.subject.label} run ${i + 1}: ${floor.name} scored ${floor.score}, at or above its floor of ${floor.min}${v.pass ? "" : ` (it failed on: ${v.failedOn.join("; ")})`}`] : [];
      })
      .flat()
  );
  const verdict = (holds: boolean, problems: string[]) => (holds ? "**HOLDS**" : `**DOES NOT HOLD**\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  out.push(`## Is the gate proven?

1. Every good page passes on all ${RUNS} runs: ${verdict(goodFails.length === 0, goodFails)}
2. Every bad page fails on all ${RUNS} runs: ${verdict(badPasses.length === 0, badPasses)}
3. Each bad page fails the floor it was built to fail (wrong claim: Product accuracy; padded: Originality; off-topic: Relevance) on all ${RUNS} runs: ${verdict(wrongReason.length === 0, wrongReason)}

${goodFails.length + badPasses.length + wrongReason.length === 0 ? "All three conditions hold." : "Not all conditions hold. No threshold, floor or rubric text has been changed."}`);

  out.push(`## Justifications, per page and run`);
  for (const r of runs) {
    out.push(`### ${r.subject.label}\n\nTarget query: ${r.subject.targetQuery}`);
    r.evaluations.forEach((e, i) => {
      const v = r.verdicts[i];
      out.push(`**Run ${i + 1}: ${v.total} of 100, ${v.pass ? "pass" : `FAIL (${v.failedOn.join("; ")})`}**

| Criterion | Score | Justification |
|---|---|---|
${CRITERIA.map((c) => `| ${c.name} | ${e[c.key].score} / ${c.max} | ${cell(e[c.key].justification)} |`).join("\n")}
${e.inventedFacts.length ? `\nInvented facts:\n${e.inventedFacts.map((f) => `- ${f}`).join("\n")}` : ""}${e.unsupportedClaims.length ? `\nUnsupported claims:\n${e.unsupportedClaims.map((f) => `- ${f}`).join("\n")}` : ""}`);
    });
  }

  const report = out.join("\n\n") + "\n";
  const file = path.join(ROOT, ".seo-research", "calibration.md");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, report);
  console.log(report);
  console.error(`Saved to ${path.relative(ROOT, file)}`);
}

main().catch((error: unknown) => {
  console.error(`seo:calibrate failed: ${error instanceof Anthropic.APIError ? `Claude API error ${error.status}: ${error.message}` : error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
