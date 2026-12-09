// Refresh proposals: which page goes first, the 90-day rule, the weekly cap, a refreshed
// file replacing a hand-written page, and the before/after report. No model calls.

import assert from "node:assert/strict";
import { test } from "node:test";

import { toSeoPage, type GeneratedPageContent } from "../../../src/seo/generatedPage";
import type { SeoPage } from "../../../src/seo/types";
import { CONFIG } from "../config";
import { CRITERIA, type Evaluation } from "../evaluate";
import { buildRefreshReport, compareSections, refreshCandidates, underRefreshCap, type RecordedCandidate, type RefreshLogEntry } from "../refresh";
import type { BacklogItem } from "../topics";
import { runChecks } from "../validate";
import { goodPage, testContext } from "./fixtures";

const NOW = new Date("2026-12-10T06:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86400000).toISOString().slice(0, 10);

const update = (query: string, page: string, impressions: number, position = 12): BacklogItem => ({
  targetQuery: query,
  supportingQueries: [],
  source: "search-console",
  evidence: { searchConsole: { days: 90, impressions, clicks: 0, position, urls: [{ page, impressions, position }] } },
  status: "update-candidate",
  updates: page,
});

const BACKLOG: BacklogItem[] = [
  update("can you wash prayer mat in washing machine", "/how-to-clean-a-prayer-mat/", 9),
  update("orthopedic prayer mat", "/orthopedic-prayer-mats/", 261),
  update("prayer mat for knee pain", "/orthopedic-prayer-mats/", 39),
  update("rawdah orthopedic", "/products/rawdah-orthopedic/", 50),
  { ...update("prayer mat size", "/prayer-mat-size-guide/", 15), status: "covered" },
];
const RECORDED: RecordedCandidate[] = [{ path: "/prayer-mat-materials-compared/", reason: "Failed the gate in calibration.", sentences: ["A dense core, usually around 12mm"] }];
const GUIDES = new Set(["/orthopedic-prayer-mats/", "/how-to-clean-a-prayer-mat/", "/prayer-mat-materials-compared/", "/prayer-mat-size-guide/"]);
const paths = (log: RefreshLogEntry[] = []) => refreshCandidates(BACKLOG, RECORDED, log, GUIDES, NOW).map((c) => c.path);

test("order: by impressions, the orthopedic page first; a page with no query evidence last", () => {
  assert.deepEqual(paths(), ["/orthopedic-prayer-mats/", "/how-to-clean-a-prayer-mat/", "/prayer-mat-materials-compared/"]);
});

test("a page's queries are added together and listed strongest first", () => {
  const [first] = refreshCandidates(BACKLOG, RECORDED, [], GUIDES, NOW);
  assert.equal(first.impressions, 300);
  assert.deepEqual(first.queries.map((q) => q.query), ["orthopedic prayer mat", "prayer mat for knee pain"]);
});

test("recorded findings are carried with the candidate", () => {
  const materials = refreshCandidates(BACKLOG, RECORDED, [], GUIDES, NOW).find((c) => c.path === "/prayer-mat-materials-compared/")!;
  assert.equal(materials.impressions, 0);
  assert.deepEqual(materials.findings, ["Failed the gate in calibration.", "A dense core, usually around 12mm"]);
});

test("only guide pages are refreshed: a product page and a page that is merely 'covered' are left out", () => {
  assert.equal(paths().includes("/products/rawdah-orthopedic/"), false);
  assert.equal(paths().includes("/prayer-mat-size-guide/"), false);
});

test("90-day rule: a page refreshed 89 days ago is skipped; after 90 days it is due again", () => {
  assert.equal(CONFIG.refresh.cooldownDays, 90);
  assert.equal(paths([{ path: "/orthopedic-prayer-mats/", date: daysAgo(89), outcome: "opened" }])[0], "/how-to-clean-a-prayer-mat/");
  assert.equal(paths([{ path: "/orthopedic-prayer-mats/", date: daysAgo(90), outcome: "opened" }])[0], "/orthopedic-prayer-mats/");
});

test("a refresh that failed the gate is retried sooner than 90 days, but not straight away", () => {
  const failed = (days: number): RefreshLogEntry[] => [{ path: "/orthopedic-prayer-mats/", date: daysAgo(days), outcome: "failed" }];
  assert.equal(paths(failed(CONFIG.refresh.retryAfterDays - 1)).includes("/orthopedic-prayer-mats/"), false);
  assert.equal(paths(failed(CONFIG.refresh.retryAfterDays))[0], "/orthopedic-prayer-mats/");
});

test("weekly cap: one refresh proposal in any 7 days, counted separately from new pages", () => {
  assert.equal(CONFIG.refresh.weeklyCap, 1);
  assert.notEqual(CONFIG.refresh.weeklyCap, CONFIG.topics.weeklyCap);
  const iso = (n: number) => new Date(NOW.getTime() - n * 86400000).toISOString();
  assert.equal(underRefreshCap([], NOW), true);
  assert.equal(underRefreshCap([iso(3)], NOW), false);
  assert.equal(underRefreshCap([iso(8)], NOW), true);
});

// --- Before and after --------------------------------------------------------------------

const page = (overrides: Partial<SeoPage>): SeoPage => ({
  path: "/orthopedic-prayer-mats/",
  title: "Orthopedic Prayer Mats | Sujood Mats",
  description: "About orthopedic prayer mats.",
  kicker: "Guide",
  h1: "Orthopedic Prayer Mats",
  lede: "An intro.",
  bodyHtml: "<h2>Why a mat can hurt</h2><p>Old text.</p><h2>Who it suits</h2><ul><li>One</li><li>Two</li></ul><h2>Going away</h2><p>Dropped.</p>",
  faqs: [{ question: "How thick?", answer: "About 12mm." }],
  related: [],
  schema: "article",
  updated: "2026-09-17",
  cardTitle: "Orthopedic mats",
  cardBlurb: "Cushioning",
  ...overrides,
});

test("section by section: changed, unchanged, new and removed are each identified", () => {
  const after = page({ bodyHtml: "<h2>Why a mat can hurt</h2><p>New text.</p><h2>Who it suits</h2><ul><li>One</li><li>Two</li></ul><h2>For sore knees</h2><p>Added.</p>" });
  const changes = Object.fromEntries(compareSections(page({}), after).map((c) => [c.heading, c.change]));
  assert.deepEqual(changes, {
    "Title and description": "unchanged",
    "Heading and intro": "unchanged",
    "Why a mat can hurt": "changed",
    "Who it suits": "unchanged",
    "For sore knees": "new",
    "Frequently asked questions": "unchanged",
    "Going away": "removed",
  });
});

const runs = (total: Partial<Record<(typeof CRITERIA)[number]["key"], number>>): Evaluation[] =>
  [0, 1, 2].map(() => {
    const scores = { searchIntent: 17, accuracy: 17, productAccuracy: 14, originality: 12, relevance: 9, readability: 9, repetition: 8, ...total };
    const e = { inventedFacts: [], unsupportedClaims: ['"a claim to check"'], religiousOrHealthStatements: [] } as unknown as Evaluation;
    for (const c of CRITERIA) e[c.key] = { score: scores[c.key], justification: `About ${c.name}.` };
    return e;
  });

test("refresh report: evidence, both scorecards, and the page before and after", () => {
  const before = page({});
  const after = page({ bodyHtml: "<h2>Why a mat can hurt</h2><p>New text.</p><h2>For sore knees</h2><p>Added.</p>" });
  const md = buildRefreshReport({
    candidate: refreshCandidates(BACKLOG, RECORDED, [], GUIDES, NOW)[0],
    before,
    after,
    beforeRuns: runs({ accuracy: 12, originality: 6, repetition: 4 }),
    afterRuns: runs({}),
    checks: runChecks(goodPage(), testContext()),
    attempt: 1,
    wordsBefore: 400,
    wordsAfter: 900,
    beforeIsHandWritten: true,
    kept: [],
  });
  assert.deepEqual([...md.matchAll(/^## (\d)\. /gm)].map((m) => m[1]), ["1", "2", "3", "4", "5"]);
  assert.match(md, /\| orthopedic prayer mat \| 261 \| 0 \| 12 \| last 90 days \|/);
  assert.match(md, /\| Quality before \| 71 of 100 \(fail: /);
  assert.match(md, /\| Quality after \| 86 of 100 \(pass\) \|/);
  assert.match(md, /\| Accuracy \(20\) \| 12 \/ 12 \/ 12 \| 12 \| 17 \/ 17 \/ 17 \| 17 \| 16 \|/);
  assert.match(md, /### Why a mat can hurt: changed\n\n\*\*Before\*\*\n\n> Old text\.\n\n\*\*After\*\*\n\n> New text\./);
  assert.match(md, /### For sore knees: new/);
  assert.match(md, /### Going away: removed/);
  assert.match(md, /hand-written file; it is not edited or deleted/);
  assert.match(md, /- "a claim to check"/);
});

// --- A refreshed file replaces the page at the same address -----------------------------

test("a table block renders as a table, and its cells count as page text", () => {
  const p: GeneratedPageContent = goodPage();
  p.sections[1].blocks.push({ type: "table", text: "", items: [], rows: [["Mat", "Thickness"], ["Rawdah", "12mm"]] });
  const html = toSeoPage(p, () => true).bodyHtml;
  assert.match(html, /<table class="specs">\s*<tr><th>Mat<\/th><th>Thickness<\/th><\/tr>\s*<tr><td>Rawdah<\/td><td>12mm<\/td><\/tr>/);
  assert.equal(runChecks(p, testContext()).find((c) => c.id === "sections")!.pass, true);
});

test("a table with uneven rows fails the sections check", () => {
  const p = goodPage();
  p.sections[1].blocks.push({ type: "table", text: "", items: [], rows: [["Mat", "Thickness"], ["Rawdah"]] });
  assert.equal(runChecks(p, testContext()).find((c) => c.id === "sections")!.pass, false);
});
