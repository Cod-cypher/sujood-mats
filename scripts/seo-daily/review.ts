// Performance review of the generated pages, from Search Console.
//
//   npm run seo:review                       run if the last review is old enough
//   npm run seo:review -- --force            run now
//   npm run seo:review -- --dry-run          print the report and proposals; save nothing
//   npm run seo:review -- --out-dir <dir>    also write proposals.json (and pause.md) there
//   npm run seo:review -- --apply <n> --out-dir <dir>
//                                            make the file changes of proposal n from that
//                                            proposals.json and write slug/title/body for
//                                            its pull request
//
// For every generated page it reads impressions, clicks, click-through rate and average
// position for the last 28 and 90 days, whether the page gets impressions for its own
// target query, and whether Google has it in its index. It writes a report to the state
// branch and proposes changes. It never changes or deletes a page itself: every change
// is a proposal pull request for a person to merge or close.
//
//   - older than 90 days with almost no impressions: merge into the closest page with a
//     301 redirect, or, when no page is close enough, noindex
//   - two pages getting impressions for the same query: merge the weaker into the stronger
//   - impressions but almost no clicks: rewrite the title and description
//   - impressions at positions 8 to 20: refresh (handed to the refresh step, which opens
//     its own pull request)
//
// It also decides whether generation should pause: when more than half of the pages
// published in the last 90 days have no impressions, or a page is still not indexed
// after 30 days.

import "dotenv/config";

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

import { GENERATED_CONTENT } from "../../src/seo/generated/index";
import { generatedPath, type GeneratedPageContent } from "../../src/seo/generatedPage";
import { SEO_PAGES, isRefreshed } from "../../src/seo/registry";
import { SITE_URL } from "../../src/seo/site";
import { CONFIG } from "./config";
import { buildContext } from "./context";
import { articleText } from "./evaluate";
import type { QueryEvidence, RecordedCandidate } from "./refresh";
import { defaultKeyFile, inspectUrl, searchConsoleSession, searchRows, type PerformanceRow } from "./research";
import { stateFile } from "./state";
import { overlap, runChecks } from "./validate";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..", "..");
const GENERATED_DIR = path.join(ROOT, "src", "seo", "generated");
const DAY = 24 * 60 * 60 * 1000;
const MODEL = process.env.SEO_MODEL || "claude-opus-5-5";

// ---- Metrics ---------------------------------------------------------------------------

export interface Totals {
  impressions: number;
  clicks: number;
  /** Clicks divided by impressions; 0 when there are no impressions. */
  ctr: number;
  /** Average position, weighted by impressions; 0 when there are no impressions. */
  position: number;
}

export interface PageMetrics {
  path: string;
  title: string;
  /** The date in the page file: when it was written or last refreshed. */
  published: string;
  ageDays: number;
  targetQuery?: string;
  d28: Totals;
  d90: Totals;
  /** The page's queries over 90 days, strongest first. */
  queries: { query: string; impressions: number; clicks: number; position: number }[];
  /** Impressions over 90 days for the page's own target query. */
  ownQueryImpressions: number;
  /** From the URL Inspection API; undefined when it could not be read. */
  index?: { verdict: string; coverage: string };
}

export function totals(rows: PerformanceRow[]): Totals {
  const impressions = rows.reduce((n, r) => n + r.impressions, 0);
  const clicks = rows.reduce((n, r) => n + r.clicks, 0);
  return {
    impressions,
    clicks,
    ctr: impressions ? Math.round((clicks / impressions) * 1000) / 1000 : 0,
    position: impressions ? Math.round((rows.reduce((n, r) => n + r.position * r.impressions, 0) / impressions) * 10) / 10 : 0,
  };
}

export function metricsFor(
  pages: { path: string; title: string; updated: string; targetQuery?: string }[],
  rows28: PerformanceRow[],
  rows90: PerformanceRow[],
  index: Record<string, { verdict: string; coverage: string } | undefined>,
  now = new Date()
): PageMetrics[] {
  return pages.map((p) => {
    const mine90 = rows90.filter((r) => r.page === p.path);
    return {
      path: p.path,
      title: p.title,
      published: p.updated,
      ageDays: Math.floor((now.getTime() - new Date(p.updated).getTime()) / DAY),
      targetQuery: p.targetQuery,
      d28: totals(rows28.filter((r) => r.page === p.path)),
      d90: totals(mine90),
      queries: [...mine90].sort((a, b) => b.impressions - a.impressions).map(({ query, impressions, clicks, position }) => ({ query, impressions, clicks, position })),
      ownQueryImpressions: p.targetQuery ? mine90.filter((r) => r.query.toLowerCase() === p.targetQuery!.toLowerCase()).reduce((n, r) => n + r.impressions, 0) : 0,
      index: index[p.path],
    };
  });
}

// ---- Proposals -------------------------------------------------------------------------

export type ProposalKind = "merge" | "noindex" | "rewrite-title" | "refresh";

export interface Proposal {
  kind: ProposalKind;
  path: string;
  /** For a merge: the page that takes over. */
  target?: string;
  reason: string;
  /** For a refresh: the queries the page should serve better. */
  queries?: QueryEvidence[];
}

const R = () => CONFIG.review;

/**
 * What the numbers call for. At most one proposal per page, the most drastic first:
 * a page proposed for merging is not also proposed for a new title.
 */
export function proposalsFor(metrics: PageMetrics[], rows90: PerformanceRow[], others: { path: string; title: string }[], mergeable: (path: string) => boolean): Proposal[] {
  const proposals: Proposal[] = [];
  const taken = new Set<string>();
  const add = (p: Proposal) => {
    if (!taken.has(p.path)) {
      taken.add(p.path);
      proposals.push(p);
    }
  };

  // Old and unseen: merge into the closest page, or noindex when nothing is close.
  for (const m of metrics) {
    if (m.ageDays < R().oldAfterDays || m.d90.impressions >= R().lowImpressions) continue;
    const closest = others
      .filter((o) => o.path !== m.path)
      .map((o) => ({ path: o.path, score: overlap(m.title.split("|")[0], o.title.split("|")[0]) }))
      .sort((a, b) => b.score - a.score)[0];
    const why = `${m.ageDays} days old with ${m.d90.impressions} impressions in the last 90 days (fewer than ${R().lowImpressions})`;
    if (closest && closest.score >= R().mergeSimilarity && mergeable(m.path)) {
      add({ kind: "merge", path: m.path, target: closest.path, reason: `${why}. The closest page is ${closest.path} (${Math.round(closest.score * 100)}% of topic words shared), so its address would redirect there.` });
    } else {
      add({ kind: "noindex", path: m.path, reason: `${why}. No other page is close enough to merge it into, so it would be kept but hidden from search results.` });
    }
  }

  // Two pages competing for one query: merge the weaker generated page into the stronger page.
  const byQuery = new Map<string, PerformanceRow[]>();
  for (const r of rows90) if (r.impressions >= R().sameQueryMinImpressions) byQuery.set(r.query, [...(byQuery.get(r.query) ?? []), r]);
  for (const [query, rows] of byQuery) {
    if (rows.length < 2) continue;
    const [strong, ...rest] = [...rows].sort((a, b) => b.impressions - a.impressions);
    for (const weak of rest) {
      if (!metrics.some((m) => m.path === weak.page) || !mergeable(weak.page)) continue;
      add({
        kind: "merge",
        path: weak.page,
        target: strong.page,
        reason: `both pages get impressions for "${query}": ${strong.page} has ${strong.impressions} at position ${strong.position}, ${weak.page} has ${weak.impressions} at position ${weak.position}. Two pages for one search split its strength.`,
      });
    }
  }

  // Seen but not clicked: the title and description are not earning the click.
  for (const m of metrics) {
    if (m.d90.impressions >= R().lowCtrMinImpressions && m.d90.ctr < R().lowCtr && m.d90.position > 0 && m.d90.position <= R().lowCtrMaxPosition) {
      add({
        kind: "rewrite-title",
        path: m.path,
        reason: `${m.d90.impressions} impressions at average position ${m.d90.position} in the last 90 days, but ${m.d90.clicks} clicks (a click-through rate of ${(m.d90.ctr * 100).toFixed(1)}%, under ${(R().lowCtr * 100).toFixed(1)}%).`,
      });
    }
  }

  // Close to the first page: a refresh could lift it.
  for (const m of metrics) {
    if (m.d90.impressions >= R().refreshMinImpressions && m.d90.position >= R().refreshPositionMin && m.d90.position <= R().refreshPositionMax) {
      add({
        kind: "refresh",
        path: m.path,
        reason: `${m.d90.impressions} impressions at average position ${m.d90.position} in the last 90 days: positions ${R().refreshPositionMin} to ${R().refreshPositionMax} are within reach of the first page.`,
        queries: m.queries.slice(0, 5).map((q) => ({ ...q, days: 90 })),
      });
    }
  }
  return proposals;
}

/** Reasons to pause generation, if any. */
export function pauseReasons(metrics: PageMetrics[]): string[] {
  const reasons: string[] = [];
  const recent = metrics.filter((m) => m.ageDays <= 90 && m.ageDays >= R().pauseMinAgeDays);
  const unseen = recent.filter((m) => m.d90.impressions === 0);
  if (recent.length && unseen.length > recent.length / 2) {
    reasons.push(`${unseen.length} of the ${recent.length} pages published in the last 90 days (and at least ${R().pauseMinAgeDays} days old) have no impressions: ${unseen.map((m) => m.path).join(", ")}`);
  }
  const unindexed = metrics.filter((m) => m.ageDays >= R().unindexedAfterDays && m.index && m.index.verdict !== "PASS");
  if (unindexed.length) {
    reasons.push(`${unindexed.length} page(s) are still not indexed after ${R().unindexedAfterDays} days: ${unindexed.map((m) => `${m.path} (${m.index!.coverage})`).join(", ")}`);
  }
  return reasons;
}

// ---- Report ----------------------------------------------------------------------------

const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
const pct = (n: number) => `${(n * 100).toFixed(1)}%`;

/** The numbers behind one page, as a block for a report or a pull request. */
export function numbersFor(m: PageMetrics): string {
  return `| | Last 28 days | Last 90 days |
|---|---|---|
| Impressions | ${m.d28.impressions} | ${m.d90.impressions} |
| Clicks | ${m.d28.clicks} | ${m.d90.clicks} |
| Click-through rate | ${pct(m.d28.ctr)} | ${pct(m.d90.ctr)} |
| Average position | ${m.d28.position || "-"} | ${m.d90.position || "-"} |

Page: ${SITE_URL}${m.path} (${m.ageDays} days old, dated ${m.published}). Index status: ${m.index ? `${m.index.coverage} (${m.index.verdict})` : "not read"}. Target query: ${m.targetQuery ? `"${m.targetQuery}", ${m.ownQueryImpressions} impressions in 90 days` : "not recorded"}.

${
  m.queries.length
    ? `| Query (90 days) | Impressions | Clicks | Position |\n|---|---|---|---|\n${m.queries
        .slice(0, 10)
        .map((q) => `| ${cell(q.query)} | ${q.impressions} | ${q.clicks} | ${q.position} |`)
        .join("\n")}`
    : "No queries recorded for this page in the last 90 days."
}`;
}

export function buildReviewReport(date: string, metrics: PageMetrics[], proposals: Proposal[], pause: string[], notes: string[]): string {
  return `# Performance review, ${date}

${metrics.length} generated page(s) reviewed. Search Console data, last 28 and 90 days.

| Page | Age (days) | Impressions 28 / 90 | Clicks 28 / 90 | CTR 90 | Position 90 | Own query, 90 | Index status |
|---|---|---|---|---|---|---|---|
${metrics
  .map(
    (m) =>
      `| \`${m.path}\` | ${m.ageDays} | ${m.d28.impressions} / ${m.d90.impressions} | ${m.d28.clicks} / ${m.d90.clicks} | ${pct(m.d90.ctr)} | ${m.d90.position || "-"} | ${m.targetQuery ? m.ownQueryImpressions : "-"} | ${m.index ? cell(m.index.coverage) : "not read"} |`
  )
  .join("\n")}

## Proposals

${proposals.length ? proposals.map((p) => `- **${p.kind}** \`${p.path}\`${p.target ? ` into \`${p.target}\`` : ""}: ${p.reason}`).join("\n") : "None. No page meets a rule for a change."}

## Generation

${pause.length ? `**Pause proposed.**\n\n${pause.map((r) => `- ${r}`).join("\n")}` : "No reason to pause."}
${notes.length ? `\n## Notes\n\n${notes.map((n) => `- ${n}`).join("\n")}\n` : ""}`;
}

// ---- Applying a proposal ---------------------------------------------------------------

const TitleSchema = z.object({
  title: z.string().describe(`New <title>, ${CONFIG.checks.titleMin} to ${CONFIG.checks.titleMax} characters, ending with " | Sujood Mats"`),
  description: z.string().describe(`New meta description, ${CONFIG.checks.descriptionMin} to ${CONFIG.checks.descriptionMax} characters`),
});

async function newTitle(client: Anthropic, page: GeneratedPageContent, m: PageMetrics, problems: string[]) {
  const response = await client.beta.messages.parse({
    model: MODEL,
    max_tokens: 8000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: `You rewrite the title and meta description of a guide page for a shop that sells Muslim prayer mats. The page appears in search results but people do not click it. Write a title and description that say plainly what the page answers, using the words people search with. Promise only what the page delivers. No hype, no clickbait, no prices, no claims about reviews, delivery, discounts, health or religious rulings.`,
    messages: [
      {
        role: "user",
        content: `Current title: ${page.title}
Current description: ${page.description}

Searches the page appears for (query, impressions, clicks, position):
${m.queries.slice(0, 10).map((q) => `${q.query}\t${q.impressions}\t${q.clicks}\t${q.position}`).join("\n")}

The page:
${articleText(SEO_PAGES.find((p) => p.path === generatedPath(page.slug))!)}
${problems.length ? `\nYour previous answer had these problems; fix them:\n${problems.map((p) => `- ${p}`).join("\n")}` : ""}`,
      },
    ],
    output_config: { effort: "medium", format: betaZodOutputFormat(TitleSchema) },
  });
  if (!response.parsed_output) throw new Error("the title rewrite did not match the schema");
  return response.parsed_output;
}

const readPage = (slug: string): GeneratedPageContent => JSON.parse(readFileSync(path.join(GENERATED_DIR, `${slug}.json`), "utf8"));
const writePage = (page: GeneratedPageContent) => writeFileSync(path.join(GENERATED_DIR, `${page.slug}.json`), JSON.stringify(page, null, 2) + "\n");

/** Make the file changes of one proposal. Returns what was changed, in words. */
async function apply(p: Proposal, m: PageMetrics, today: string): Promise<string> {
  const slug = p.path.replace(/\//g, "");
  if (p.kind === "noindex") {
    writePage({ ...readPage(slug), noindex: true });
    return `Sets \`noindex\` on \`src/seo/generated/${slug}.json\`. The page stays reachable by its address and by links, but is removed from the sitemap and marked \`noindex\` for search engines. Nothing is deleted.`;
  }
  if (p.kind === "merge") {
    // The page file is removed, its address redirects to the target, and links to it in
    // other generated pages are pointed at the target so none is left dangling.
    rmSync(path.join(GENERATED_DIR, `${slug}.json`));
    const file = path.join(ROOT, "src", "seo", "redirects.json");
    const redirects = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
    writeFileSync(file, JSON.stringify([...redirects, { from: p.path, to: p.target, date: today, reason: p.reason }], null, 2) + "\n");
    const relinked: string[] = [];
    for (const f of readdirSync(GENERATED_DIR).filter((x) => x.endsWith(".json"))) {
      const before = readFileSync(path.join(GENERATED_DIR, f), "utf8");
      const after = before.split(`](${p.path})`).join(`](${p.target})`).split(`"${p.path}"`).join(`"${p.target}"`);
      if (after !== before) {
        writeFileSync(path.join(GENERATED_DIR, f), after);
        relinked.push(f);
      }
    }
    return `Removes \`src/seo/generated/${slug}.json\` and adds a 301 redirect from \`${p.path}\` to \`${p.target}\` in \`src/seo/redirects.json\`.${relinked.length ? ` Links to the old address in ${relinked.map((f) => `\`${f}\``).join(", ")} now point at the target.` : ""} The text of the removed page is not copied into the target; if any of it is worth keeping, add it to the target before merging this.`;
  }
  if (p.kind === "rewrite-title") {
    const client = new Anthropic();
    const page = readPage(slug);
    let problems: string[] = [];
    for (let attempt = 1; attempt <= 2; attempt++) {
      const next = await newTitle(client, page, m, problems);
      const draft = { ...page, title: next.title, description: next.description, updated: today };
      problems = runChecks(draft, buildContext(p.path))
        .filter((c) => !c.pass && ["title-length", "description-length", "title-unique", "description-unique", "banned-claims", "price"].includes(c.id))
        .flatMap((c) => c.problems);
      if (!problems.length) {
        writePage(draft);
        return `Changes only the title and meta description in \`src/seo/generated/${slug}.json\`.

| | Before | After |
|---|---|---|
| Title | ${cell(page.title)} | ${cell(next.title)} |
| Description | ${cell(page.description)} | ${cell(next.description)} |`;
      }
    }
    throw new Error(`the new title and description still failed the checks: ${problems.join("; ")}`);
  }
  throw new Error(`a ${p.kind} proposal is not applied here`);
}

const TITLES: Record<ProposalKind, (p: Proposal) => string> = {
  merge: (p) => `Proposal: merge ${p.path} into ${p.target}`,
  noindex: (p) => `Proposal: noindex ${p.path}`,
  "rewrite-title": (p) => `Proposal: new title and description for ${p.path}`,
  refresh: (p) => `Refresh: ${p.path}`,
};

// ---- Run -------------------------------------------------------------------------------

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const option = (name: string) => (args.indexOf(name) >= 0 ? args[args.indexOf(name) + 1] : undefined);
const loadJson = <T>(file: string, fallback: T): T => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback);

async function main() {
  const today = new Date().toISOString().slice(0, 10);
  const outDir = option("--out-dir");

  // Second phase: apply one proposal chosen from an earlier run's proposals.json.
  if (option("--apply") !== undefined) {
    if (!outDir) throw new Error("--apply needs --out-dir");
    const saved = loadJson<{ proposals: Proposal[]; metrics: PageMetrics[] }>(path.join(outDir, "proposals.json"), { proposals: [], metrics: [] });
    const p = saved.proposals[Number(option("--apply"))];
    if (!p) throw new Error(`there is no proposal ${option("--apply")}`);
    const m = saved.metrics.find((x) => x.path === p.path)!;
    const changed = await apply(p, m, today);
    execFileSync(process.execPath, [path.join(ROOT, "scripts", "build-seo-index.mjs")], { stdio: "inherit" });
    writeFileSync(path.join(outDir, "slug.txt"), `${p.kind}-${p.path.replace(/\//g, "")}`);
    writeFileSync(path.join(outDir, "title.txt"), TITLES[p.kind](p));
    writeFileSync(
      path.join(outDir, "body.md"),
      `A proposal from the performance review of ${today}. Nothing has been changed on the site: merging this pull request makes the change, closing it leaves the page as it is.

## Proposed action

**${p.kind}** \`${p.path}\`${p.target ? ` into \`${p.target}\`` : ""}

Reason: ${p.reason}

## What this pull request changes

${changed}

## The Search Console numbers behind it

${numbersFor(m)}
`
    );
    return;
  }

  const stamp = stateFile("review.json");
  const last = loadJson<{ lastRun?: string }>(stamp, {}).lastRun;
  if (!flag("--force") && !flag("--dry-run") && last && Date.now() - new Date(last).getTime() < R().everyDays * DAY) {
    console.log(`No review: the last one was on ${last}, less than ${R().everyDays} days ago.`);
    process.exit(4);
  }

  const pages = GENERATED_CONTENT.map((c) => ({ path: generatedPath(c.slug), title: c.title, updated: c.updated, targetQuery: c.targetQuery ?? c.targetQueries[0] }));
  const notes: string[] = [];
  if (!existsSync(defaultKeyFile())) throw new Error(`no Search Console key file at ${defaultKeyFile()}`);
  const session = await searchConsoleSession();
  const [rows28, rows90] = await Promise.all([searchRows(session, 28), searchRows(session, 90)]);
  const index: Record<string, { verdict: string; coverage: string } | undefined> = {};
  for (const p of pages) {
    try {
      index[p.path] = await inspectUrl(session, `${SITE_URL}${p.path}`);
    } catch (e) {
      notes.push(`Index status of ${p.path} could not be read: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}`);
    }
  }

  const metrics = metricsFor(pages, rows28, rows90, index);
  // A refreshed hand-written page is never merged away here: removing its file would
  // silently bring the old version back.
  const proposals = proposalsFor(metrics, rows90, SEO_PAGES.filter((p) => p.schema === "article").map((p) => ({ path: p.path, title: p.title })), (p) => !isRefreshed(p));
  const pause = pauseReasons(metrics);
  const report = buildReviewReport(today, metrics, proposals, pause, notes);
  console.log(report);

  if (flag("--dry-run")) {
    console.log("\nDry run: nothing was saved.");
    return;
  }

  writeFileSync(stateFile(`reports/review-${today}.md`), report);
  writeFileSync(stamp, JSON.stringify({ lastRun: today }, null, 2) + "\n");
  // Refresh proposals are handed to the refresh step, which has its own cap and report.
  const refreshes: RecordedCandidate[] = proposals.filter((p) => p.kind === "refresh").map((p) => ({ path: p.path, reason: `Performance review ${today}: ${p.reason}`, queries: p.queries }));
  writeFileSync(stateFile("review-candidates.json"), JSON.stringify(refreshes, null, 2) + "\n");

  if (outDir) {
    mkdirSync(outDir, { recursive: true });
    const changes = proposals.filter((p) => p.kind !== "refresh").slice(0, R().maxProposalsPerRun);
    writeFileSync(path.join(outDir, "proposals.json"), JSON.stringify({ proposals: changes, metrics }, null, 2));
    writeFileSync(path.join(outDir, "proposal-count.txt"), String(changes.length));
    if (pause.length) {
      writeFileSync(
        path.join(outDir, "pause.md"),
        `The performance review of ${today} found a reason to stop writing new pages until someone has looked.\n\n${pause.map((r) => `- ${r}`).join("\n")}\n\nNo new page or refresh is written while this issue is open. Close it to resume.\n\nThe full report is on the \`seo-state\` branch: \`reports/review-${today}.md\`.\n`
      );
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(`seo:review failed: ${error instanceof Anthropic.APIError ? `Claude API error ${error.status}: ${error.message}` : error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
