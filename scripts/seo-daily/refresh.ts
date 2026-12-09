// Refresh proposals: improve one existing guide page for the searches it should serve.
//
//   npm run seo:refresh                       pick the next candidate and propose a refresh
//   npm run seo:refresh -- --dry-run          do everything, print the report, write nothing
//   npm run seo:refresh -- --page /path/      refresh this page, whatever the order says
//   npm run seo:refresh -- --out-dir <dir>    also write slug.txt, title.txt and body.md
//
// Candidates come from two places:
//   - the backlog: Search Console queries that turned out to belong to an existing page
//     (status "update-candidate"), with their impressions;
//   - refresh-candidates.json: pages a person or the calibration marked as weak.
// They are ordered by impressions, so the page with the most demand behind it goes
// first; a page with no query evidence goes last. A page is not refreshed again within
// the cooldown in config.json.
//
// The refreshed version is saved as src/seo/generated/<slug>.json. A generated file at
// the address of a hand-written guide replaces it (see registry.ts); the hand-written
// file is left alone, so closing the pull request, or deleting the file later, keeps or
// restores the earlier version. A refresh must pass the quality gate and must not score
// lower than the page it replaces.

import "dotenv/config";

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import Anthropic from "@anthropic-ai/sdk";

import { keptFragments, toSeoPage, type GeneratedPageContent, type KeptFragment } from "../../src/seo/generatedPage";
import { renderPage } from "../../src/seo/layout";
import { SEO_PAGES, findSeoPage, handWrittenGuide, isLinkablePath } from "../../src/seo/registry";
import { SITE_URL } from "../../src/seo/site";
import type { SeoPage } from "../../src/seo/types";
import { CONFIG } from "./config";
import { buildContext } from "./context";
import { CRITERIA, EVAL_MODEL, articleText, evaluateRuns, feedbackFor, gate, type Evaluation } from "./evaluate";
import { loadDeclined } from "./declined";
import { ask, sitePrompt } from "./generate";
import { pageParts } from "./pageParts";
import { stateFile } from "./state";
import { loadBacklog, type BacklogItem } from "./topics";
import { problemsOf, runChecks, wordCount, type CheckResult } from "./validate";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..", "..");
const MODEL = process.env.SEO_MODEL || "claude-opus-5-5";
const DAY = 24 * 60 * 60 * 1000;

// ---- Candidates ------------------------------------------------------------------------

export interface QueryEvidence {
  query: string;
  impressions: number;
  clicks: number;
  position: number;
  days: number;
}

export interface RefreshCandidate {
  path: string;
  /** Search Console queries this page should serve better, strongest first. */
  queries: QueryEvidence[];
  /** Total impressions of those queries; 0 when there is no query evidence. */
  impressions: number;
  /** Weaknesses recorded by a person or by calibration. */
  findings: string[];
}

/** An entry of refresh-candidates.json. */
export interface RecordedCandidate {
  path: string;
  reason: string;
  sentences?: string[];
  /** Search Console queries behind the finding, when the performance review recorded it. */
  queries?: QueryEvidence[];
}

/** One line of the refresh log, kept on the state branch. */
export interface RefreshLogEntry {
  path: string;
  date: string;
  outcome: "opened" | "failed";
  note?: string;
}

/**
 * Every page that could be refreshed now, in the order they should be tried:
 * most impressions first, pages with no query evidence last.
 */
export function refreshCandidates(
  backlog: BacklogItem[],
  recorded: RecordedCandidate[],
  log: RefreshLogEntry[],
  eligible: Set<string>,
  now = new Date()
): RefreshCandidate[] {
  const byPath = new Map<string, RefreshCandidate>();
  const get = (p: string) => byPath.get(p) ?? byPath.set(p, { path: p, queries: [], impressions: 0, findings: [] }).get(p)!;

  for (const item of backlog) {
    const sc = item.evidence.searchConsole;
    if (item.status !== "update-candidate" || !item.updates || !sc) continue;
    const c = get(item.updates);
    c.queries.push({ query: item.targetQuery, impressions: sc.impressions, clicks: sc.clicks, position: sc.position, days: sc.days });
    c.impressions += sc.impressions;
  }
  for (const r of recorded) {
    const c = get(r.path);
    c.findings.push(r.reason, ...(r.sentences ?? []));
    for (const q of r.queries ?? []) {
      // The same query may already be there from the backlog; count it once.
      if (c.queries.some((x) => x.query === q.query)) continue;
      c.queries.push(q);
      c.impressions += q.impressions;
    }
  }

  const blockedUntil = (p: string) =>
    Math.max(
      0,
      ...log
        .filter((e) => e.path === p)
        .map((e) => new Date(e.date).getTime() + (e.outcome === "opened" ? CONFIG.refresh.cooldownDays : CONFIG.refresh.retryAfterDays) * DAY)
    );

  return [...byPath.values()]
    .filter((c) => eligible.has(c.path) && blockedUntil(c.path) <= now.getTime())
    .map((c) => ({ ...c, queries: [...c.queries].sort((a, b) => b.impressions - a.impressions) }))
    .sort((a, b) => b.impressions - a.impressions);
}

/**
 * A refresh pull request the reviewer closed counts like a completed refresh: the page
 * is left alone for the same cooldown, measured from the day it was closed, and is then
 * due again. (A closed new-page topic, by contrast, is rejected for good.)
 */
export function withClosedRefreshes(log: RefreshLogEntry[], closed: { path: string; date: string; pr: number }[]): RefreshLogEntry[] {
  return [...log, ...closed.map((c): RefreshLogEntry => ({ path: c.path, date: c.date, outcome: "opened", note: `pull request #${c.pr} was closed by the reviewer` }))];
}

/** True when another refresh may be opened: fewer than the cap in the last 7 days. */
export function underRefreshCap(openedAt: string[], now = new Date(), cap = CONFIG.refresh.weeklyCap): boolean {
  return openedAt.filter((d) => new Date(d).getTime() > now.getTime() - 7 * DAY).length < cap;
}

// ---- Before and after ------------------------------------------------------------------

export interface SectionChange {
  heading: string;
  change: "unchanged" | "changed" | "new" | "removed";
  before?: string;
  after?: string;
}

export { pageParts };

/** Section by section: what stayed, changed, was added or was removed. In the new page's order, removed sections last. */
export function compareSections(before: SeoPage, after: SeoPage): SectionChange[] {
  const old = pageParts(before);
  const now = pageParts(after);
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const changes: SectionChange[] = now.map((n) => {
    const o = old.find((x) => same(x.heading, n.heading));
    if (!o) return { heading: n.heading, change: "new", after: n.text };
    return o.text === n.text ? { heading: n.heading, change: "unchanged", before: o.text, after: n.text } : { heading: n.heading, change: "changed", before: o.text, after: n.text };
  });
  for (const o of old) {
    if (!now.some((n) => same(n.heading, o.heading))) changes.push({ heading: o.heading, change: "removed", before: o.text });
  }
  return changes;
}

// ---- Report ----------------------------------------------------------------------------

const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
const quote = (text: string) => text.split("\n").map((l) => `> ${l}`).join("\n");

export interface RefreshReportInput {
  candidate: RefreshCandidate;
  before: SeoPage;
  after: SeoPage;
  beforeRuns: Evaluation[];
  afterRuns: Evaluation[];
  checks: CheckResult[];
  attempt: 1 | 2;
  firstAttemptFailedOn?: string;
  wordsBefore: number;
  wordsAfter: number;
  beforeIsHandWritten: boolean;
  /** Why the title and meta description changed; undefined when they were kept. */
  titleReason?: string;
  /** The galleries, call-outs and buttons carried over unchanged from the hand-written page. */
  kept: KeptFragment[];
}

/** The pull request description for a refresh: built from run data, in a fixed layout. */
export function buildRefreshReport(r: RefreshReportInput): string {
  const b = gate(r.beforeRuns);
  const a = gate(r.afterRuns);
  const changes = compareSections(r.before, r.after);
  const out: string[] = [];

  out.push(`A proposed refresh of an existing page (writer \`${MODEL}\`, evaluator \`${EVAL_MODEL}\`).

| | |
|---|---|
| Page | ${SITE_URL}${r.before.path} |
| Quality before | ${b.total} of 100 (${b.pass ? "pass" : `fail: ${cell(b.failedOn.join("; "))}`}) |
| Quality after | ${a.total} of 100 (${a.pass ? "pass" : `FAIL: ${cell(a.failedOn.join("; "))}`}) |
| Length | ${r.wordsBefore} words before, ${r.wordsAfter} after |
| Title and meta description | ${r.titleReason ? `**changed**; both versions are under "Title and description" in part 3. The writer's reason: ${cell(r.titleReason)}` : "kept as they are"} |
| Heading, card text | kept as they are |
| Galleries, call-outs and buttons | ${r.kept.length ? `${r.kept.length} carried over unchanged: ${r.kept.map((k) => `${k.kind} (${cell(k.text.slice(0, 40))}...)`).join("; ")}` : "the current page has none"} |

Merging replaces the page with the refreshed version. Closing this pull request leaves the page as it is. ${
    r.beforeIsHandWritten
      ? "The current page is a hand-written file; it is not edited or deleted. The refreshed version is a new file that is served in its place, so deleting that file later restores the current page."
      : "The current page is a generated file; this pull request changes that file."
  }`);

  out.push("## 1. Why this page");
  out.push(
    r.candidate.queries.length
      ? `Search Console shows these searches belong to this page, and it does not rank well for them:

| Query | Impressions | Clicks | Average position | Period |
|---|---|---|---|---|
${r.candidate.queries.map((q) => `| ${cell(q.query)} | ${q.impressions} | ${q.clicks} | ${q.position} | last ${q.days} days |`).join("\n")}`
      : "No Search Console query is recorded against this page. It is proposed because of the recorded findings below."
  );
  if (r.candidate.findings.length) out.push(`Recorded findings about the current page:\n\n${r.candidate.findings.map((f) => `- ${f}`).join("\n")}`);

  out.push("## 2. Quality scorecard, before and after");
  out.push(`Each version was scored ${r.afterRuns.length} times; the gate decides on the medians. The refreshed version is attempt ${r.attempt} of 2.${r.firstAttemptFailedOn ? ` The first attempt failed on: ${r.firstAttemptFailedOn}` : ""}

| Criterion | Before: each run | Before: median | After: each run | After: median | Floor |
|---|---|---|---|---|---|
${CRITERIA.map((c) => `| ${c.name} (${c.max}) | ${r.beforeRuns.map((e) => e[c.key].score).join(" / ")} | ${b.medians[c.key]} | ${r.afterRuns.map((e) => e[c.key].score).join(" / ")} | ${a.medians[c.key]} | ${CONFIG.quality.floors[c.key] ?? "-"} |`).join("\n")}
| **Total (100)** | ${b.runTotals.join(" / ")} | **${b.total}** | ${a.runTotals.join(" / ")} | **${a.total}** | ${CONFIG.quality.passMark} |
| Invented facts | ${r.beforeRuns.map((e) => e.inventedFacts.length).join(" / ")} | ${b.invented} | ${r.afterRuns.map((e) => e.inventedFacts.length).join(" / ")} | ${a.invented} | 0 |

Justifications for the refreshed version (from a median run):

| Criterion | Justification |
|---|---|
${CRITERIA.map((c) => `| ${c.name} | ${cell(r.afterRuns.find((e) => e[c.key].score === a.medians[c.key])![c.key].justification)} |`).join("\n")}`);

  out.push("## 3. The page before and after, section by section");
  out.push(`${changes.filter((c) => c.change === "changed").length} changed, ${changes.filter((c) => c.change === "new").length} new, ${changes.filter((c) => c.change === "removed").length} removed, ${changes.filter((c) => c.change === "unchanged").length} unchanged.`);
  for (const c of changes) {
    if (c.change === "unchanged") out.push(`### ${c.heading}: unchanged`);
    else if (c.change === "new") out.push(`### ${c.heading}: new\n\n**After**\n\n${quote(c.after!)}`);
    else if (c.change === "removed") out.push(`### ${c.heading}: removed\n\n**Before**\n\n${quote(c.before!)}`);
    else out.push(`### ${c.heading}: changed\n\n**Before**\n\n${quote(c.before!)}\n\n**After**\n\n${quote(c.after!)}`);
  }

  const failed = r.checks.filter((c) => !c.pass);
  out.push("## 4. Structural checks on the refreshed version");
  out.push(`${failed.length ? `**${failed.length} of ${r.checks.length} failed.**` : `All ${r.checks.length} passed.`}

| Check | Measured | Limit | Result |
|---|---|---|---|
${r.checks.map((c) => `| ${cell(c.name)} | ${cell(c.measured)} | ${cell(c.limit)} | ${c.pass ? "pass" : "**FAIL**"} |`).join("\n")}`);

  const list = (items: string[]) => (items.length ? [...new Set(items)].map((i) => `- ${i}`).join("\n") : "None listed.");
  out.push("## 5. Claims to verify in the refreshed version");
  out.push(`Invented facts:\n\n${list(r.afterRuns.flatMap((e) => e.inventedFacts))}

Unsupported claims:\n\n${list(r.afterRuns.flatMap((e) => e.unsupportedClaims))}

Statements about religious practice or health:\n\n${list(r.afterRuns.flatMap((e) => e.religiousOrHealthStatements))}`);

  return out.join("\n\n") + "\n";
}

// ---- Run -------------------------------------------------------------------------------

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const option = (name: string) => (args.indexOf(name) >= 0 ? args[args.indexOf(name) + 1] : undefined);

function nothing(reason: string): never {
  console.log(`No refresh proposed: ${reason}.`);
  process.exit(4);
}

const loadJson = <T>(file: string, fallback: T): T => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback);

function refreshPrompt(candidate: RefreshCandidate, before: SeoPage, beforeRuns: Evaluation[], previous?: { page: unknown; errors: string[] }): string {
  const slug = before.path.replace(/\//g, "");
  let prompt = sitePrompt(before.path);
  prompt += `
You are not writing a new page. You are improving an existing one, which keeps its address. Return the whole improved page.

The page to improve is ${before.path} (slug: ${slug}). Its current text:

=== CURRENT PAGE ===
${articleText(before)}
=== END OF CURRENT PAGE ===
`;
  if (candidate.queries.length) {
    prompt += `
Searches this page should answer better. Search Console shows the site appears for them but ranks poorly. The improved page should answer each of them clearly, the strongest first, without becoming a list of keywords:
${candidate.queries.map((q) => `- "${q.query}": ${q.impressions} impressions, average position ${q.position}`).join("\n")}
`;
  }
  const fragments = handWrittenGuide(before.path) ? keptFragments(handWrittenGuide(before.path)!.bodyHtml) : [];
  const keepList = fragments.length
    ? `The current page has these blocks, which must stay exactly as they are: product galleries, boxed call-outs and buttons. You cannot change what is in them. Place each one exactly once, as a block of type "keep" with its keepId, in the section where it belongs. Do not repeat in your own text what a kept block already says.\n${fragments.map((k) => `- ${k.id} (${k.kind}): ${k.text}`).join("\n")}\n`
    : "";
  const v = gate(beforeRuns);
  prompt += `
${keepList}
A reviewer scored the current page ${v.total} of 100. Its findings, which the improved page should fix:
${feedbackFor(beforeRuns)
  .slice(1)
  .map((f) => `- ${f}`)
  .join("\n")}
`;
  if (candidate.findings.length) prompt += `\nFindings recorded earlier about this page:\n${candidate.findings.map((f) => `- ${f}`).join("\n")}\n`;
  prompt += `
How to improve it:
- Keep what is already good and accurate. Change what the findings and the searches call for; do not rewrite for the sake of it.
- Keep the current title and meta description: return them exactly as they are and leave titleChangeReason empty. Change them only if the searches above show they miss what people look for; then say why in one sentence in titleChangeReason.
- Keep the slug exactly "${slug}". Keep the same subject: this is still the page about ${before.h1}.
- Where the page repeats another page on the site, cut the repetition and link to that page instead.
- Add what a searcher for the queries above would need and the page lacks. Be specific and practical.
- Make no medical promises. You may say cushioning is easier on the knees; you may not say a mat treats, relieves or prevents pain or any condition. Do not use the catalogue's medical wording.
- Return an empty inboundLinks list: other pages already link here.
`;
  if (previous) {
    prompt += `\nYour previous attempt is below, with the problems found in it. Return a corrected page that fixes every one of them.\n\nProblems:\n${previous.errors.map((e) => `- ${e}`).join("\n")}\n\nPrevious attempt:\n${JSON.stringify(previous.page, null, 2)}\n`;
  }
  return prompt;
}

async function main() {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set. Put it in .env or the environment.");
  const client = new Anthropic();
  const today = new Date().toISOString().slice(0, 10);
  const dryRun = flag("--dry-run");

  const recentDates = (process.env.SEO_RECENT_REFRESH_DATES || "").split("\n").map((d) => d.trim()).filter(Boolean);
  if (!option("--page") && !underRefreshCap(recentDates)) nothing(`the weekly cap of ${CONFIG.refresh.weeklyCap} refresh proposal(s) is reached`);

  // Only guide pages are refreshed: not product pages, shop pages or the guides hub.
  const eligible = new Set(SEO_PAGES.filter((p) => p.schema === "article").map((p) => p.path));
  const logFile = stateFile("refreshed.json");
  const log = loadJson<RefreshLogEntry[]>(logFile, []);
  const all = refreshCandidates(loadBacklog(stateFile("backlog.json")), [...loadJson<RecordedCandidate[]>(path.join(HERE, "refresh-candidates.json"), []), ...loadJson<RecordedCandidate[]>(stateFile("review-candidates.json"), [])], withClosedRefreshes(log, loadDeclined().refreshes), eligible);
  // A page with an open refresh pull request is not proposed again.
  const waiting = (process.env.SEO_OPEN_REFRESH_TITLES || "").toLowerCase();
  const available = all.filter((c) => !waiting.includes(findSeoPage(c.path)!.h1.toLowerCase()));

  console.error(`Refresh candidates, in order:\n${available.map((c, i) => `  ${i + 1}. ${c.path}: ${c.impressions} impressions over ${c.queries.length} query(ies), ${c.findings.length} recorded finding(s)`).join("\n") || "  none"}`);
  const forced = option("--page");
  const candidate = forced ? (all.find((c) => c.path === forced) ?? { path: forced, queries: [], impressions: 0, findings: [] }) : available[0];
  if (!candidate) nothing("no page is due for a refresh");
  const before = findSeoPage(candidate.path);
  if (!before || !eligible.has(candidate.path)) throw new Error(`${candidate.path} is not a guide page that can be refreshed`);

  const slug = candidate.path.replace(/\//g, "");
  const targetQuery = candidate.queries[0]?.query ?? before.h1.toLowerCase();
  const evidence = candidate.queries.length
    ? candidate.queries.map((q) => `"${q.query}": ${q.impressions} impressions, ${q.clicks} clicks, average position ${q.position} over ${q.days} days`).join("; ")
    : "No Search Console data for this page.";
  const others = SEO_PAGES.filter((p) => p.path !== candidate.path);
  const judge = (page: SeoPage) => evaluateRuns(client, { page, targetQuery, evidence, otherPages: others });

  console.error(`Refreshing ${candidate.path}. Scoring the current version...`);
  const beforeRuns = await judge(before);
  const beforeVerdict = gate(beforeRuns);
  console.error(`Current version: ${beforeVerdict.total} of 100, ${beforeVerdict.pass ? "pass" : `fail (${beforeVerdict.failedOn.join("; ")})`}.`);

  const context = buildContext(candidate.path);
  const existing = SEO_PAGES.find((p) => p.path === candidate.path)!;

  // The blocks of the hand-written page that the refresh must carry over unchanged.
  const original = handWrittenGuide(candidate.path)?.bodyHtml;
  const render = (p: GeneratedPageContent) => toSeoPage(p, isLinkablePath, original);
  let titleReason: string | undefined;

  // Writer stage: one attempt, plus one retry if the structural checks fail.
  async function write(feedback?: { page: unknown; errors: string[] }) {
    let previous = feedback;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const answer = await ask(client, refreshPrompt(candidate, before!, beforeRuns, previous));
      const { evidence: _unused, titleChangeReason, ...content } = answer;
      // The title and meta description stay as they are unless the writer gives a reason.
      // The heading, the card text and the kicker always stay: other pages show them.
      const reason = titleChangeReason.trim();
      const keepTitle = !reason || (content.title === before!.title && content.description === before!.description);
      titleReason = keepTitle ? undefined : reason;
      const draft: GeneratedPageContent = {
        ...content,
        title: keepTitle ? before!.title : content.title,
        description: keepTitle ? before!.description : content.description,
        h1: before!.h1,
        kicker: before!.kicker,
        cardTitle: before!.cardTitle,
        cardBlurb: before!.cardBlurb,
        // The address and the links from other pages do not change in a refresh.
        slug,
        inboundLinks: [],
        updated: today,
        targetQueries: candidate.queries.length ? candidate.queries.map((q) => q.query) : content.targetQueries,
        targetQuery,
        supportingQueries: candidate.queries.slice(1).map((q) => q.query),
        topicSource: candidate.queries.length ? "Search Console (refresh)" : "recorded finding (refresh)",
        evidence: { queries: candidate.queries },
        refresh: { date: today, queries: candidate.queries.map((q) => q.query) },
      };
      const results = runChecks(draft, context);
      const errors = problemsOf(results);
      if (!errors.length) return { page: draft, checks: results, answer };
      console.error(`Structural checks: ${results.filter((c) => !c.pass).length} failed.\n${errors.map((e) => `  - ${e}`).join("\n")}`);
      previous = { page: answer, errors };
    }
    throw new Error("the refreshed page still failed the structural checks after one retry; nothing was written");
  }

  // The refreshed version must pass the gate and must not score lower than the page it replaces.
  const verdictOf = (runs: Evaluation[]) => {
    const v = gate(runs);
    const failedOn = [...v.failedOn, ...(v.total < beforeVerdict.total ? [`total ${v.total} is lower than the current page's ${beforeVerdict.total}`] : [])];
    return { ...v, failedOn, pass: failedOn.length === 0 };
  };

  let { page, checks, answer } = await write();
  let afterRuns = await judge(render(page));
  let attempt: 1 | 2 = 1;
  let firstAttemptFailedOn: string | undefined;
  let verdict = verdictOf(afterRuns);
  console.error(`Refreshed version: ${verdict.total} of 100, ${verdict.pass ? "pass" : `FAIL (${verdict.failedOn.join("; ")})`}.`);
  if (!verdict.pass && CONFIG.quality.enforce) {
    firstAttemptFailedOn = verdict.failedOn.join("; ");
    ({ page, checks, answer } = await write({ page: answer, errors: [...feedbackFor(afterRuns), ...verdict.failedOn] }));
    afterRuns = await judge(render(page));
    attempt = 2;
    verdict = verdictOf(afterRuns);
    console.error(`Refreshed version, second attempt: ${verdict.total} of 100, ${verdict.pass ? "pass" : `FAIL (${verdict.failedOn.join("; ")})`}.`);
  }

  const after = render(page);
  const html = renderPage(after, (p) => (p === after.path ? after : findSeoPage(p)));
  if (!html.includes("</html>")) throw new Error("the refreshed page did not render");

  const file = path.join(ROOT, "src", "seo", "generated", `${slug}.json`);
  const report = buildRefreshReport({
    candidate,
    before,
    after,
    beforeRuns,
    afterRuns,
    checks,
    attempt,
    firstAttemptFailedOn,
    wordsBefore: articleText(existing).split(/\s+/).filter(Boolean).length,
    wordsAfter: wordCount(page),
    beforeIsHandWritten: !existsSync(file),
    titleReason,
    kept: original ? keptFragments(original) : [],
  });
  const rejected = !verdict.pass && CONFIG.quality.enforce;

  if (dryRun) {
    console.log(report);
    console.log(`Dry run: ${candidate.path}. Nothing was written.${rejected ? " This refresh failed twice and would be rejected." : ""}`);
    return;
  }

  if (rejected) {
    writeFileSync(logFile, JSON.stringify([...log, { path: candidate.path, date: today, outcome: "failed", note: verdict.failedOn.join("; ") }], null, 2) + "\n");
    writeFileSync(stateFile(`reports/refresh-rejected-${today}-${slug}.md`), report);
    console.error(`Rejected: the refresh of ${candidate.path} failed twice (${verdict.failedOn.join("; ")}). Logged; nothing was written.`);
    process.exit(3);
  }

  writeFileSync(file, JSON.stringify(page, null, 2) + "\n");
  execFileSync(process.execPath, [path.join(ROOT, "scripts", "build-seo-index.mjs")], { stdio: "inherit" });
  writeFileSync(logFile, JSON.stringify([...log, { path: candidate.path, date: today, outcome: "opened" }], null, 2) + "\n");
  console.log(`Wrote ${path.relative(ROOT, file)}: a refreshed version of ${candidate.path}`);

  const outDir = option("--out-dir");
  if (outDir) {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(path.join(outDir, "slug.txt"), slug);
    writeFileSync(path.join(outDir, "title.txt"), `Refresh: ${before.h1}`);
    writeFileSync(path.join(outDir, "body.md"), report);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(`seo:refresh failed: ${error instanceof Anthropic.APIError ? `Claude API error ${error.status}: ${error.message}` : error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
