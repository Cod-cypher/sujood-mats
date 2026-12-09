// Builds the pull request description for a generated page from the pipeline's run data.
// The layout is fixed and nothing here is written by the model. Every part must be
// supplied: a stage that did not run is passed as { notRun: reason } and printed as
// "Not run", never left out and never shown as passed. A missing part throws, and the
// caller must then not open the pull request.

import type { InboundLink } from "../../src/seo/generatedPage";
import type { CheckResult } from "./validate";

export interface NotRun {
  notRun: string;
}

export interface TopicReport {
  targetQuery: string;
  supportingQueries: string[];
  /** "Search Console", "autocomplete", "competitor sitemap" or "manual list". */
  source: string;
  /** Impressions, average position and date range; or the seeds or sites behind it. */
  evidence: string;
  exclusionsTested: string[];
}

export interface OverlapReport {
  /** Similarity is 0 to 100, judged by a model: how much of the topic's question the page already answers. */
  closest: { path: string; score: number; reason: string; /** Present when it was judged three times; `score` is then the median. */ runs?: number[] }[];
  /** A similarity at or above this rejects the topic. */
  limit: number;
  searchConsoleCheck: string;
}

export interface QualityReport {
  attempt: 1 | 2;
  /** Each run's total. The gate decides on the medians. */
  runTotals: number[];
  /** `score` is the median of `runs`; the justification comes from a run that gave the median. */
  criteria: { name: string; runs: number[]; score: number; max: number; justification: string }[];
  total: number;
  passMark: number;
  floors: { name: string; score: string; min: string; pass: boolean }[];
  pass: boolean;
  /** False while the gate is switched off in config.json: a fail is reported but does not block. */
  enforced: boolean;
  /** On a second attempt: what the first failed on and what changed. */
  firstAttempt?: { failedOn: string; changed: string };
}

export interface ClaimsReport {
  /** Statements that contradict the catalogue or assert product facts it does not contain. */
  invented: string[];
  unsupported: string[];
  religiousOrHealth: string[];
}

export interface ProductsReport {
  ids: string[];
  priceRendering: string;
}

export interface ImageReport {
  source: string;
  alt: string;
  width: number;
  height: number;
  bytes: number;
}

export interface RunReport {
  page: { url: string; title: string; description: string; model: string };
  topic: TopicReport | NotRun;
  overlap: OverlapReport | NotRun;
  checks: CheckResult[];
  quality: QualityReport | NotRun;
  claims: ClaimsReport | NotRun;
  products: ProductsReport | NotRun;
  images: ImageReport[] | { none: string } | NotRun;
  /** `sectionBefore` is the older page's section as it reads now, line by line, so the insertion is shown in context. */
  links: { out: string[]; inbound: (InboundLink & { sectionBefore?: string[] })[] } | NotRun;
}

const PARTS = ["page", "topic", "overlap", "checks", "quality", "claims", "products", "images", "links"] as const;

const isNotRun = (part: unknown): part is NotRun => typeof part === "object" && part !== null && "notRun" in part;
const notRun = (part: NotRun) => `**Not run.** ${part.notRun}`;
// Keep table cells on one line; a pipe in the text is escaped so it does not split the cell.
const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
const list = (items: string[], empty: string) => (items.length ? items.map((i) => `- ${i}`).join("\n") : empty);

export function buildReport(run: RunReport): string {
  for (const part of PARTS) {
    if (run[part] === undefined || run[part] === null) throw new Error(`report part "${part}" is missing; the pull request must not be opened`);
  }
  if (!run.checks.length) throw new Error('report part "checks" is empty; the pull request must not be opened');

  const failed = run.checks.filter((c) => !c.pass);
  const out: string[] = [];

  out.push(`A new guide page from the generator (model \`${run.page.model}\`).

| | |
|---|---|
| URL after merge | ${run.page.url} |
| Title | ${cell(run.page.title)} |
| Description | ${cell(run.page.description)} |

Merging publishes the page. Closing this pull request rejects it.`);

  out.push("## 1. Topic");
  if (isNotRun(run.topic)) out.push(notRun(run.topic));
  else {
    out.push(`| | |
|---|---|
| Target query | ${cell(run.topic.targetQuery)} |
| Supporting queries | ${cell(run.topic.supportingQueries.join("; ") || "none")} |
| Source | ${cell(run.topic.source)} |
| Evidence | ${cell(run.topic.evidence)} |
| Exclusions tested | ${cell(run.topic.exclusionsTested.join("; "))} |`);
  }

  out.push("## 2. Overlap");
  if (isNotRun(run.overlap)) out.push(notRun(run.overlap));
  else {
    out.push(`Closest existing pages:

| Page | Similarity (0 to 100) | Why |
|---|---|---|
${run.overlap.closest.map((c) => `| \`${cell(c.path)}\` | ${c.runs ? `${c.score} (median of ${c.runs.join(" / ")})` : c.score} | ${cell(c.reason)} |`).join("\n")}

A similarity of ${run.overlap.limit} or more would have rejected the topic.${
      run.overlap.closest.some((c) => c.runs) ? " The first score was close to that limit, so the comparison was made three times and the median used." : ""
    }

Search Console check: ${run.overlap.searchConsoleCheck}`);
  }

  out.push(`## 3. Structural checks`);
  out.push(`${failed.length ? `**${failed.length} of ${run.checks.length} failed.**` : `All ${run.checks.length} passed.`}

| Check | Measured | Limit | Result |
|---|---|---|---|
${run.checks.map((c) => `| ${cell(c.name)} | ${cell(c.measured)} | ${cell(c.limit)} | ${c.pass ? "pass" : "**FAIL**"} |`).join("\n")}`);

  out.push("## 4. Quality scorecard");
  if (isNotRun(run.quality)) out.push(notRun(run.quality));
  else {
    const q = run.quality;
    out.push(`**${q.pass ? "Pass" : "FAIL"}: ${q.total} of 100** (pass mark ${q.passMark}). Attempt ${q.attempt} of 2. Scored ${q.runTotals.length} times; totals per run: ${q.runTotals.join(" / ")}. The decision uses the median of each criterion and of the total.${
      q.enforced ? "" : " **The gate is not enforced yet**, so this result did not decide whether the pull request was opened."
    }

| Criterion | Each run | Median | Justification (from a median run) |
|---|---|---|---|
${q.criteria.map((c) => `| ${cell(c.name)} | ${c.runs.join(" / ")} | ${c.score} / ${c.max} | ${cell(c.justification)} |`).join("\n")}

| Floor | Score | Minimum | Result |
|---|---|---|---|
${q.floors.map((f) => `| ${cell(f.name)} | ${f.score} | ${f.min} | ${f.pass ? "pass" : "**FAIL**"} |`).join("\n")}`);
    if (q.attempt === 2) {
      if (!q.firstAttempt) throw new Error('report part "quality.firstAttempt" is missing on a second attempt; the pull request must not be opened');
      out.push(`First attempt failed on: ${q.firstAttempt.failedOn}\n\nWhat changed: ${q.firstAttempt.changed}`);
    }
  }

  out.push("## 5. Claims to verify");
  if (isNotRun(run.claims)) out.push(notRun(run.claims));
  else {
    out.push(`Invented facts (contradict the catalogue, or state product facts it does not contain):\n\n${list(run.claims.invented, "None listed.")}

Unsupported claims:\n\n${list(run.claims.unsupported, "None listed.")}

Statements about religious practice or health:\n\n${list(run.claims.religiousOrHealth, "None listed.")}`);
  }

  out.push("## 6. Products");
  if (isNotRun(run.products)) out.push(notRun(run.products));
  else {
    out.push(`Catalogue IDs referenced: ${run.products.ids.length ? run.products.ids.map((i) => `\`${i}\``).join(", ") : "none"}

Prices: ${run.products.priceRendering}`);
  }

  out.push("## 7. Images");
  if (isNotRun(run.images)) out.push(notRun(run.images));
  else if (!Array.isArray(run.images)) out.push(`None. ${run.images.none}`);
  else {
    out.push(`| Source | Alt text | Dimensions | File size |
|---|---|---|---|
${run.images.map((i) => `| ${cell(i.source)} | ${cell(i.alt)} | ${i.width} × ${i.height} | ${Math.max(1, Math.round(i.bytes / 1024))} KB |`).join("\n")}

Photographs are served as responsive WebP files and loaded lazily; the file size shown is the largest variant. A diagram is drawn by code from the catalogue's numbers, not written by the model: check that it helps.`);
  }

  out.push("## 8. Links");
  if (isNotRun(run.links)) out.push(notRun(run.links));
  else {
    out.push(`Internal links out:\n\n${list(run.links.out.map((l) => `\`${l}\``), "None.")}

Link insertions proposed in older pages. Each is one sentence added at the end of a section; nothing else in that page changes. The sentence is stored in this page's file and inserted when the site is built, so the older page's own file is not edited.\n\n${
      run.links.inbound.length
        ? run.links.inbound
            .map((l) => {
              // The section as it reads now (unchanged lines), then the one added line.
              const context = (l.sectionBefore ?? []).map((line) => `    ${line}`);
              return `- \`${l.from}\`, section "${l.afterHeading}":\n  \`\`\`diff\n${[...context, `  + ${l.sentence}`].join("\n")}\n  \`\`\``;
            })
            .join("\n")
        : "None. No existing page had a natural place for one."
    }`);
  }

  return out.join("\n\n") + "\n";
}
