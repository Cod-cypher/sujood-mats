// Four rules set by the reviewer:
//   1. a refreshed page keeps the original's galleries and call-outs, and keeps its title
//      and description unless the report shows both and gives the reason;
//   2. mosque, institution and space-planning topics, and topics that depend on outside
//      figures, are excluded;
//   3. commercial pages are never given a link out to a guide;
//   4. a page pull request the reviewer closes is recorded as rejected and never retried.

import assert from "node:assert/strict";
import { test } from "node:test";

import { keptFragments, toSeoPage } from "../../../src/seo/generatedPage";
import { LINK_SOURCE_PAGES, handWrittenGuide, isCommercialPage } from "../../../src/seo/registry";
import type { SeoPage } from "../../../src/seo/types";
import { knownPages } from "../context";
import { declinedFrom, mergeDeclined, type ClosedPullRequest } from "../declined";
import { CRITERIA, type Evaluation } from "../evaluate";
import { CONFIG } from "../config";
import { buildRefreshReport, refreshCandidates, withClosedRefreshes } from "../refresh";
import { EXCLUSIONS, applyRejections, excludedBy, type BacklogItem } from "../topics";
import { runChecks } from "../validate";
import { goodPage, testContext } from "./fixtures";

// --- 1. A refresh keeps galleries, call-outs, title and description ---------------------

const ORIGINAL = `
      <h2>Why it helps</h2>
      <p>Text.</p>
      <div class="card">
        <h3>What to look for</h3>
        <ul><li>Grip</li></ul>
      </div>
      <h2>Our mat</h2>
      <div class="swatches">
        <figure><img src="/images/a.jpg" alt="Mat in green" /><figcaption>Green</figcaption></figure>
        <div class="inner"><span>nested</span></div>
      </div>
      <div class="cta" style="margin: 20px 0;">
        <a class="btn" href="/#product-x">Choose a colour</a>
      </div>
`;

test("kept blocks: galleries, call-outs and buttons are found whole, in order, nested markup included", () => {
  const kept = keptFragments(ORIGINAL);
  assert.deepEqual(kept.map((k) => [k.id, k.kind]), [["keep-1", "call-out"], ["keep-2", "gallery"], ["keep-3", "button"]]);
  assert.ok(kept[0].html.startsWith('<div class="card">') && kept[0].html.endsWith("</div>"));
  assert.ok(kept[1].html.includes('<div class="inner"><span>nested</span></div>'), "a nested div stays inside its gallery");
  assert.match(kept[1].text, /\[image: Mat in green\] Green nested/);
  assert.equal(kept[2].text, "Choose a colour");
});

test("kept blocks: every hand-written guide's blocks can be found", () => {
  const orthopedic = keptFragments(handWrittenGuide("/orthopedic-prayer-mats/")!.bodyHtml);
  assert.ok(orthopedic.length >= 2);
  assert.ok(orthopedic.every((k) => k.html.startsWith("<div") || k.html.startsWith("<figure") || k.html.startsWith("<img")));
});

const refreshed = () => {
  const page = goodPage();
  delete page.inboundLinks;
  page.sections[0].blocks.push({ type: "keep", text: "", items: [], keepId: "keep-1" });
  page.sections[1].blocks.push({ type: "keep", text: "", items: [], keepId: "keep-2" }, { type: "keep", text: "", items: [], keepId: "keep-3" });
  return page;
};
const keepContext = () => testContext({ keep: keptFragments(ORIGINAL) });
const keptCheck = (page: ReturnType<typeof goodPage>, ctx = keepContext()) => runChecks(page, ctx).find((c) => c.id === "kept-blocks")!;

test("kept blocks: a refresh that carries over every block once passes, and renders them unchanged", () => {
  const r = keptCheck(refreshed());
  assert.equal(r.pass, true, r.problems.join("; "));
  assert.equal(r.measured, "3 of 3");
  const html = toSeoPage(refreshed(), () => true, ORIGINAL).bodyHtml;
  for (const k of keptFragments(ORIGINAL)) assert.ok(html.includes(k.html), `${k.id} must appear exactly as written`);
});

test("kept blocks: a refresh that drops a gallery or call-out fails", () => {
  const page = refreshed();
  page.sections[1].blocks = page.sections[1].blocks.filter((b) => b.keepId !== "keep-2");
  const r = keptCheck(page);
  assert.equal(r.pass, false);
  assert.match(r.problems.join(), /the gallery "keep-2" of the current page is missing/);
});

test("kept blocks: placing one twice, or inventing one, fails", () => {
  const twice = refreshed();
  twice.sections[2].blocks.push({ type: "keep", text: "", items: [], keepId: "keep-1" });
  assert.match(keptCheck(twice).problems.join(), /"keep-1" is placed 2 times/);
  const invented = refreshed();
  invented.sections[2].blocks.push({ type: "keep", text: "", items: [], keepId: "keep-9" });
  assert.match(keptCheck(invented).problems.join(), /"keep-9" is not a block of the current page/);
});

test("kept blocks: a new page cannot use one, and a page with nothing to keep passes", () => {
  assert.match(keptCheck(refreshed(), testContext()).problems.join(), /a new page cannot use a "keep" block/);
  assert.equal(keptCheck(goodPage(), testContext()).pass, true);
});

test("kept blocks: rendering a block the original does not have stops the build", () => {
  assert.throws(() => toSeoPage(refreshed(), () => true, "<h2>Nothing here</h2>"), /has no such block/);
});

const page = (overrides: Partial<SeoPage> = {}): SeoPage => ({
  path: "/orthopedic-prayer-mats/",
  title: "Orthopedic Prayer Mats | Sujood Mats",
  description: "About orthopedic prayer mats.",
  kicker: "Guide",
  h1: "Orthopedic Prayer Mats",
  lede: "An intro.",
  bodyHtml: "<h2>Why</h2><p>Text.</p>",
  faqs: [],
  related: [],
  schema: "article",
  updated: "2026-09-17",
  cardTitle: "Orthopedic mats",
  cardBlurb: "Cushioning",
  ...overrides,
});
const runs = (): Evaluation[] =>
  [0, 1, 2].map(() => {
    const e = { inventedFacts: [], unsupportedClaims: [], religiousOrHealthStatements: [] } as unknown as Evaluation;
    for (const c of CRITERIA) e[c.key] = { score: c.max - 2, justification: "ok" };
    return e;
  });
const report = (after: SeoPage, titleReason?: string) =>
  buildRefreshReport({
    candidate: { path: "/orthopedic-prayer-mats/", queries: [], impressions: 0, findings: [] },
    before: page(),
    after,
    beforeRuns: runs(),
    afterRuns: runs(),
    checks: runChecks(goodPage(), testContext()),
    attempt: 1,
    wordsBefore: 400,
    wordsAfter: 500,
    beforeIsHandWritten: true,
    titleReason,
    kept: keptFragments(ORIGINAL),
  });

test("refresh report: says the title and description were kept, and lists what was carried over", () => {
  const md = report(page({ bodyHtml: "<h2>Why</h2><p>Better text.</p>" }));
  assert.match(md, /\| Title and meta description \| kept as they are \|/);
  assert.match(md, /### Title and description: unchanged/);
  assert.match(md, /\| Galleries, call-outs and buttons \| 3 carried over unchanged: call-out \(/);
});

test("refresh report: a changed title shows both versions and the reason", () => {
  const md = report(page({ title: "Orthopedic Prayer Mats for Sore Knees | Sujood Mats" }), "Searchers ask about knee pain and the old title did not mention it.");
  assert.match(md, /\| Title and meta description \| \*\*changed\*\*; both versions are under "Title and description" in part 3\. The writer's reason: Searchers ask about knee pain/);
  assert.match(md, /### Title and description: changed\n\n\*\*Before\*\*\n\n> Title: Orthopedic Prayer Mats \| Sujood Mats/);
  assert.match(md, /\*\*After\*\*\n\n> Title: Orthopedic Prayer Mats for Sore Knees \| Sujood Mats/);
});

// --- 2. Topic exclusions ----------------------------------------------------------------

test("the two new exclusions are part of the list every source is tested against", () => {
  assert.ok(EXCLUSIONS.includes("mosque, institution or space planning"));
  assert.ok(EXCLUSIONS.includes("depends on figures the shop does not have"));
});

const INSTITUTIONAL = [
  "prayer mat size in mosque",
  "mosque carpet row spacing",
  "how many people fit in a prayer room",
  "prayer room design for office",
  "masjid carpet size per person",
  "prayer hall capacity calculator",
  "prayer space layout for a school",
];
for (const q of INSTITUTIONAL) {
  test(`excluded as mosque, institution or space planning: "${q}"`, () => assert.equal(excludedBy(q), "mosque, institution or space planning"));
}

const OUTSIDE = ["history of the prayer mat", "prayer mat market size", "when was the prayer mat invented", "prayer mat industry statistics", "oldest prayer rug in the world"];
for (const q of OUTSIDE) {
  test(`excluded as depending on figures the shop does not have: "${q}"`, () => assert.equal(excludedBy(q), "depends on figures the shop does not have"));
}

for (const q of ["prayer mat for work", "prayer mat size in feet", "how to stop prayer mat slipping on carpet", "how to create a prayer corner at home", "travel prayer mat for umrah"]) {
  test(`a personal, practical topic is not excluded: "${q}"`, () => assert.equal(excludedBy(q), undefined));
}

// --- 3. No links from commercial pages --------------------------------------------------

test("commercial pages are never link sources", () => {
  for (const p of ["/prayer-rugs/", "/luxury-prayer-mats/", "/velvet-prayer-mats/", "/products/rawdah-orthopedic/", "/"]) {
    assert.equal(isCommercialPage(p), true, p);
    assert.equal(LINK_SOURCE_PAGES.some((s) => s.path === p), false, `${p} must not be a link source`);
  }
  assert.equal(isCommercialPage("/wool-prayer-mats/"), false);
  assert.ok(LINK_SOURCE_PAGES.some((s) => s.path === "/wool-prayer-mats/"));
});

test("a link sentence placed on a commercial page fails the check", () => {
  const p = goodPage();
  p.inboundLinks = [{ from: "/prayer-rugs/", afterHeading: "Prayer rug size and thickness", sentence: "For more, see [using a prayer mat on carpet](/prayer-mat-on-carpet/)." }];
  // The checks only know the link sources they are given, and commercial pages are not among them.
  const r = runChecks(p, testContext()).find((c) => c.id === "inbound-links")!;
  assert.equal(r.pass, false);
  assert.match(r.problems.join(), /\/prayer-rugs\/ is not an existing guide page/);
});

test("the overlap comparison is told which pages are commercial", () => {
  const kinds = Object.fromEntries(knownPages().map((p) => [p.path, p.kind]));
  assert.equal(kinds["/prayer-rugs/"], "commercial");
  assert.equal(kinds["/luxury-prayer-mats/"], "commercial");
  assert.equal(kinds["/wool-prayer-mats/"], "guide");
});

// --- 4. A closed pull request is a rejection -------------------------------------------

const pr = (o: Partial<ClosedPullRequest>): ClosedPullRequest => ({ number: 1, title: "", body: "", mergedAt: null, closedAt: "2026-12-05T10:00:00Z", labels: [], ...o });
const CLOSED: ClosedPullRequest[] = [
  pr({ number: 11, title: "New guide: Prayer mat size in a mosque", labels: [{ name: "seo-daily" }], body: "## 1. Topic\n\n| | |\n|---|---|\n| Target query | prayer mat size in mosque |\n| Source | autocomplete |" }),
  pr({ number: 20, title: "New page: Prayer mats for hajj", labels: [{ name: "new-page" }], body: "no table here" }),
  pr({ number: 21, title: "Refresh: Wool Prayer Mats", labels: [{ name: "refresh" }], body: "| | |\n|---|---|\n| Page | https://sujoodmats.com/wool-prayer-mats/ |\n| Quality before | 70 of 100 |" }),
  pr({ number: 22, title: "New page: Merged one", labels: [{ name: "new-page" }], mergedAt: "2026-12-04T10:00:00Z", body: "| Target query | merged topic |" }),
  pr({ number: 23, title: "Fix a typo", labels: [], body: "| Target query | not ours |" }),
];

test("closed pull requests: a closed page is a rejected topic, a closed refresh a rejected refresh", () => {
  const d = declinedFrom(CLOSED);
  assert.deepEqual(d.topics.map((t) => [t.pr, t.targetQuery]), [[11, "prayer mat size in mosque"], [20, "Prayer mats for hajj"]]);
  assert.deepEqual(d.refreshes.map((r) => [r.pr, r.path]), [[21, "/wool-prayer-mats/"]]);
});

test("closed pull requests: a merged one, and one that is not the pipeline's, are not rejections", () => {
  const d = declinedFrom(CLOSED);
  assert.equal(d.topics.some((t) => t.pr === 22 || t.pr === 23), false);
});

test("the record only grows: recording again adds nothing twice and removes nothing", () => {
  const once = mergeDeclined({ topics: [], refreshes: [] }, declinedFrom(CLOSED));
  const twice = mergeDeclined(once, declinedFrom(CLOSED.slice(0, 1)));
  assert.deepEqual(twice, once);
});

test("a rejected topic is never a candidate again, whatever the search data says", () => {
  const item: BacklogItem = { targetQuery: "Prayer Mat Size in Mosque", supportingQueries: [], source: "autocomplete", evidence: { seeds: ["a", "b"] }, status: "candidate" };
  const folded: BacklogItem = { targetQuery: "mosque prayer rug dimensions", supportingQueries: ["prayer mat size in mosque"], source: "search-console", evidence: {}, status: "candidate" };
  const other: BacklogItem = { targetQuery: "prayer mat for work", supportingQueries: [], source: "autocomplete", evidence: { seeds: ["a", "b"] }, status: "candidate" };
  const out = applyRejections([item, folded, other], [{ targetQuery: "prayer mat size in mosque", reason: "rejected by the reviewer: pull request #11 was closed on 2026-12-02" }]);
  assert.deepEqual(out.map((i) => i.status), ["rejected", "rejected", "candidate"]);
  assert.match(out[0].reason!, /pull request #11 was closed/);
});

// A closed refresh is not a permanent rejection: it counts like a completed refresh, and
// the page is left alone for refresh.cooldownDays from the day it was closed.
const closedRefresh = [{ path: "/wool-prayer-mats/", date: "2026-12-05", pr: 21 }];
const duePaths = (now: string) => {
  const recorded = [{ path: "/wool-prayer-mats/", reason: "weak" }, { path: "/travel-prayer-mats/", reason: "weak" }];
  const eligible = new Set(["/wool-prayer-mats/", "/travel-prayer-mats/"]);
  return refreshCandidates([], recorded, withClosedRefreshes([], closedRefresh), eligible, new Date(now)).map((c) => c.path);
};

test("a page whose refresh the reviewer closed is not proposed again for 90 days", () => {
  assert.equal(CONFIG.refresh.cooldownDays, 90);
  // Closed on 5 December; 89 days later is 4 March.
  assert.deepEqual(duePaths("2026-12-06T06:00:00Z"), ["/travel-prayer-mats/"]);
  assert.deepEqual(duePaths("2027-03-04T06:00:00Z"), ["/travel-prayer-mats/"]);
});

test("after 90 days a page whose refresh was closed is due again: it is not blocked for good", () => {
  assert.deepEqual(duePaths("2027-03-05T06:00:00Z").sort(), ["/travel-prayer-mats/", "/wool-prayer-mats/"]);
});

test("a closed refresh is recorded with the pull request it came from", () => {
  assert.deepEqual(withClosedRefreshes([], closedRefresh), [{ path: "/wool-prayer-mats/", date: "2026-12-05", outcome: "opened", note: "pull request #21 was closed by the reviewer" }]);
});

test("a closed new-page topic, by contrast, stays rejected however much time passes", () => {
  const item: BacklogItem = { targetQuery: "prayer mat size in mosque", supportingQueries: [], source: "autocomplete", evidence: { seeds: ["a", "b"] }, status: "candidate" };
  const rejected = declinedFrom(CLOSED).topics.map((t) => ({ targetQuery: t.targetQuery, reason: `closed #${t.pr}` }));
  // Rejection has no date in it at all: there is nothing for time to undo.
  assert.equal(applyRejections([item], rejected)[0].status, "rejected");
});
