// Performance review: the numbers per page, which proposal each situation produces, the
// pause rule, and the site features proposals rely on (noindex, redirects). No network.

import assert from "node:assert/strict";
import { test } from "node:test";

import { toSeoPage } from "../../../src/seo/generatedPage";
import { renderPage } from "../../../src/seo/layout";
import { renderLlmsTxt } from "../../../src/seo/llms";
import { findRedirect } from "../../../src/seo/registry";
import { renderSitemap } from "../../../src/seo/sitemap";
import { CONFIG } from "../config";
import { refreshCandidates } from "../refresh";
import type { PerformanceRow } from "../research";
import { buildReviewReport, metricsFor, numbersFor, pauseReasons, proposalsFor, totals } from "../review";
import { goodPage } from "./fixtures";

const NOW = new Date("2027-06-01T06:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86400000).toISOString().slice(0, 10);
const row = (page: string, query: string, impressions: number, clicks: number, position: number): PerformanceRow => ({ page, query, impressions, clicks, position });
const page = (path: string, age: number, title = `${path} title`, targetQuery?: string) => ({ path, title, updated: daysAgo(age), targetQuery });
const INDEXED = { verdict: "PASS", coverage: "Submitted and indexed" };
const UNKNOWN = { verdict: "NEUTRAL", coverage: "URL is unknown to Google" };
const GUIDES = [
  { path: "/prayer-mat-size-guide/", title: "Prayer Mat Size Guide | Sujood Mats" },
  { path: "/how-to-clean-a-prayer-mat/", title: "How to Clean a Prayer Mat | Sujood Mats" },
];
const propose = (pages: ReturnType<typeof page>[], rows: PerformanceRow[], mergeable = true) => proposalsFor(metricsFor(pages, rows, rows, {}, NOW), rows, [...GUIDES, ...pages], () => mergeable);

test("totals: impressions, clicks, click-through rate and impression-weighted position", () => {
  const t = totals([row("/a/", "x", 90, 9, 10), row("/a/", "y", 10, 1, 20)]);
  assert.deepEqual(t, { impressions: 100, clicks: 10, ctr: 0.1, position: 11 });
  assert.deepEqual(totals([]), { impressions: 0, clicks: 0, ctr: 0, position: 0 });
});

test("metrics: 28 and 90 days, queries strongest first, and impressions for the page's own target query", () => {
  const rows90 = [row("/kids/", "prayer mat for kids", 40, 2, 9), row("/kids/", "kids prayer rug", 60, 1, 14), row("/other/", "prayer mat for kids", 5, 0, 30)];
  const [m] = metricsFor([page("/kids/", 40, "Kids", "prayer mat for kids")], [row("/kids/", "kids prayer rug", 20, 1, 12)], rows90, { "/kids/": INDEXED }, NOW);
  assert.equal(m.ageDays, 40);
  assert.equal(m.d28.impressions, 20);
  assert.equal(m.d90.impressions, 100);
  assert.deepEqual(m.queries.map((q) => q.query), ["kids prayer rug", "prayer mat for kids"]);
  assert.equal(m.ownQueryImpressions, 40);
  assert.equal(m.index!.verdict, "PASS");
});

// --- Proposals --------------------------------------------------------------------------

test("old with almost no impressions, and a close page exists: merge into it with a 301", () => {
  const [p] = propose([page("/prayer-mat-size-in-inches/", 120, "Prayer Mat Size in Inches | Sujood Mats")], [row("/prayer-mat-size-in-inches/", "x", 2, 0, 40)]);
  assert.equal(p.kind, "merge");
  assert.equal(p.target, "/prayer-mat-size-guide/");
  assert.match(p.reason, /120 days old with 2 impressions/);
});

test("old with almost no impressions, and no close page: noindex", () => {
  const [p] = propose([page("/prayer-corner-at-home/", 120, "How to Set Up a Prayer Corner at Home | Sujood Mats")], []);
  assert.equal(p.kind, "noindex");
  assert.equal(p.target, undefined);
});

test("a page that is not old enough, or has impressions, gets no merge or noindex proposal", () => {
  assert.deepEqual(propose([page("/young/", 89, "Prayer Mat Size in Inches | Sujood Mats")], []), []);
  assert.deepEqual(propose([page("/seen/", 200, "Prayer Mat Size in Inches | Sujood Mats")], [row("/seen/", "x", CONFIG.review.lowImpressions, 0, 40)]), []);
});

test("two pages getting impressions for the same query: merge the weaker generated page into the stronger", () => {
  const rows = [row("/prayer-mat-size-guide/", "prayer mat size", 80, 4, 5), row("/mat-sizes/", "prayer mat size", 20, 0, 18)];
  const [p] = propose([page("/mat-sizes/", 30, "Something Else Entirely | Sujood Mats")], rows);
  assert.equal(p.kind, "merge");
  assert.deepEqual([p.path, p.target], ["/mat-sizes/", "/prayer-mat-size-guide/"]);
  assert.match(p.reason, /both pages get impressions for "prayer mat size"/);
});

test("a refreshed hand-written page is never proposed for merging", () => {
  const rows = [row("/prayer-mat-size-guide/", "q", 80, 4, 5), row("/orthopedic-prayer-mats/", "q", 20, 0, 18)];
  assert.deepEqual(propose([page("/orthopedic-prayer-mats/", 30, "Unrelated | Sujood Mats")], rows, false).filter((p) => p.kind === "merge"), []);
});

test("impressions but almost no clicks: rewrite the title and description", () => {
  const [p] = propose([page("/kids/", 40)], [row("/kids/", "prayer mat for kids", 400, 1, 6)]);
  assert.equal(p.kind, "rewrite-title");
  assert.match(p.reason, /400 impressions at average position 6 .* but 1 clicks \(a click-through rate of 0\.3%/);
});

test("low clicks at a poor position is not a title problem", () => {
  const kinds = propose([page("/kids/", 40)], [row("/kids/", "prayer mat for kids", 400, 1, 15)]).map((p) => p.kind);
  assert.deepEqual(kinds, ["refresh"]);
});

test("impressions at positions 8 to 20: refresh, with the page's queries as evidence", () => {
  const [p] = propose([page("/kids/", 40)], [row("/kids/", "prayer mat for kids", 60, 3, 12)]);
  assert.equal(p.kind, "refresh");
  assert.deepEqual(p.queries, [{ query: "prayer mat for kids", impressions: 60, clicks: 3, position: 12, days: 90 }]);
});

test("a page doing well gets no proposal", () => {
  assert.deepEqual(propose([page("/kids/", 40)], [row("/kids/", "prayer mat for kids", 300, 30, 3)]), []);
});

test("a refresh proposal from the review becomes a refresh candidate, ordered by its impressions", () => {
  const [p] = propose([page("/kids/", 40)], [row("/kids/", "prayer mat for kids", 60, 3, 12)]);
  const candidates = refreshCandidates([], [{ path: p.path, reason: p.reason, queries: p.queries }], [], new Set(["/kids/"]), NOW);
  assert.equal(candidates[0].impressions, 60);
  assert.equal(candidates[0].queries[0].query, "prayer mat for kids");
});

// --- Pause ------------------------------------------------------------------------------

test("pause: more than half of the recent pages have no impressions", () => {
  const pages = [page("/a/", 30), page("/b/", 40), page("/c/", 50)];
  const reasons = pauseReasons(metricsFor(pages, [], [row("/a/", "x", 10, 0, 20)], {}, NOW));
  assert.equal(reasons.length, 1);
  assert.match(reasons[0], /2 of the 3 pages published in the last 90 days/);
});

test("pause: exactly half, or pages too young to judge, do not pause", () => {
  const half = [page("/a/", 30), page("/b/", 40)];
  assert.deepEqual(pauseReasons(metricsFor(half, [], [row("/a/", "x", 10, 0, 20)], {}, NOW)), []);
  const young = [page("/a/", 5), page("/b/", 10), page("/c/", CONFIG.review.pauseMinAgeDays - 1)];
  assert.deepEqual(pauseReasons(metricsFor(young, [], [], {}, NOW)), []);
});

test("pause: a page still not indexed after 30 days", () => {
  const pages = [page("/a/", 31), page("/b/", 29)];
  const rows = [row("/a/", "x", 5, 0, 20), row("/b/", "x", 5, 0, 20)];
  const reasons = pauseReasons(metricsFor(pages, [], rows, { "/a/": UNKNOWN, "/b/": UNKNOWN }, NOW));
  assert.deepEqual(reasons, ["1 page(s) are still not indexed after 30 days: /a/ (URL is unknown to Google)"]);
});

test("pause: an index status that could not be read is not treated as unindexed", () => {
  assert.deepEqual(pauseReasons(metricsFor([page("/a/", 60)], [], [row("/a/", "x", 5, 0, 20)], {}, NOW)), []);
});

// --- Report -----------------------------------------------------------------------------

test("report and proposal text carry the Search Console numbers", () => {
  const rows = [row("/kids/", "prayer mat for kids", 400, 1, 6)];
  const metrics = metricsFor([page("/kids/", 40, "Kids", "prayer mat for kids")], rows, rows, { "/kids/": INDEXED }, NOW);
  const proposals = proposalsFor(metrics, rows, GUIDES, () => true);
  const report = buildReviewReport("2027-06-01", metrics, proposals, [], []);
  assert.match(report, /\| `\/kids\/` \| 40 \| 400 \/ 400 \| 1 \/ 1 \| 0\.3% \| 6 \| 400 \| Submitted and indexed \|/);
  assert.match(report, /\*\*rewrite-title\*\* `\/kids\/`/);
  assert.match(report, /No reason to pause\./);
  const numbers = numbersFor(metrics[0]);
  assert.match(numbers, /\| Impressions \| 400 \| 400 \|/);
  assert.match(numbers, /Index status: Submitted and indexed \(PASS\)/);
  assert.match(numbers, /\| prayer mat for kids \| 400 \| 1 \| 6 \|/);
});

// --- What proposals rely on -------------------------------------------------------------

test("noindex: the page says so, and leaves the sitemap and llms.txt", () => {
  const seo = toSeoPage({ ...goodPage(), noindex: true }, () => true);
  assert.match(renderPage(seo, () => undefined), /<meta name="robots" content="noindex, follow" \/>/);
  assert.equal(renderSitemap([seo], "2026-01-01").includes(seo.path), false);
  assert.equal(renderLlmsTxt([seo]).includes(seo.path), false);
  const indexed = toSeoPage(goodPage(), () => true);
  assert.match(renderPage(indexed, () => undefined), /<meta name="robots" content="index, follow" \/>/);
  assert.equal(renderSitemap([indexed], "2026-01-01").includes(indexed.path), true);
});

test("redirects: none are configured, and an unknown address leads nowhere", () => {
  assert.equal(findRedirect("/no-such-page/"), undefined);
});
