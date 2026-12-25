// Topic selection: exclusions, the Search Console per-URL rule, thresholds, ranking,
// grouping, the intent-overlap decision and the weekly cap. No model calls are made here.

import assert from "node:assert/strict";
import { test } from "node:test";

import { CONFIG } from "../config";
import { decide, overlapReport } from "../overlap";
import type { Evidence } from "../research";
import {
  afterCollision,
  applyClassification,
  applyRules,
  collect,
  evidenceLine,
  excludedBy,
  manualTopics,
  ranked,
  searchConsoleVerdict,
  summary,
  underWeeklyCap,
  type BacklogItem,
  type KnownPage,
} from "../topics";

const OWN = ["sujood", "Rawdah Orthopedic", "Rawdah", "Silk Route Travel", "Andalusia Flatweave"];

const PAGES: KnownPage[] = [
  { path: "/", title: "Sujood Mats: premium prayer mats", h1: "Premium prayer mats", kind: "commercial" },
  { path: "/orthopedic-prayer-mats/", title: "Orthopedic Prayer Mats | Sujood Mats", h1: "Orthopedic Prayer Mats", kind: "guide" },
  { path: "/how-to-clean-a-prayer-mat/", title: "How to Clean a Prayer Mat | Sujood Mats", h1: "How to clean a prayer mat", kind: "guide" },
  { path: "/prayer-mat-size-guide/", title: "Prayer Mat Size Guide | Sujood Mats", h1: "Prayer mat size guide", kind: "guide" },
  { path: "(open pull request)", title: "How to create a prayer corner at home", h1: "How to create a prayer corner at home", kind: "open pull request" },
];

// --- Exclusions ------------------------------------------------------------------------

// The two cases named in the review of PR A: phrased practically, but really about what is proper.
for (const query of ["can you leave prayer mat on floor", "can you leave prayer mat open"]) {
  test(`ruling exclusion catches "${query}"`, () => {
    assert.equal(excludedBy(query), "request for a religious ruling");
  });
}

const RULING = ["is it haram to step on a prayer mat", "can you pray without a prayer mat", "do you have to use a prayer mat", "is a prayer mat compulsory", "prayer mat hadith", "should you fold your prayer mat after praying"];
for (const query of RULING) {
  test(`ruling exclusion catches "${query}"`, () => assert.equal(excludedBy(query), "request for a religious ruling"));
}

test("a care question that starts with 'can you' is not a ruling", () => {
  assert.equal(excludedBy("can you wash prayer mat in washing machine"), undefined);
  assert.equal(excludedBy("can you put a prayer mat in the dryer"), undefined);
});

const COMMERCIAL = ["orthopedic prayer mat price", "best prayer mat for knee pain", "buy prayer mat online", "prayer mat near me", "orthopedic prayer mat pakistan", "prayer mat for knee pain ikea", "rawdah orthopedic", "sujood mate"];
for (const query of COMMERCIAL) {
  test(`commercial exclusion catches "${query}"`, () => assert.equal(excludedBy(query, OWN), "commercial query"));
}

const MEDICAL = ["prayer mat after knee replacement", "prayer mat for arthritis treatment", "prayer mat for sciatica"];
for (const query of MEDICAL) {
  test(`medical exclusion catches "${query}"`, () => assert.equal(excludedBy(query), "medical question"));
}

test("a comfort query about sore knees is not a medical question", () => {
  assert.equal(excludedBy("prayer mat for knee pain"), undefined);
});

for (const query of ["prayer mat christian", "how to pray matthew 6", "yoga mat as prayer mat"]) {
  test(`off-topic exclusion catches "${query}"`, () => assert.equal(excludedBy(query), "not about Muslim prayer mats"));
}

for (const query of ["prayer mat size in feet", "how to stop prayer mat slipping on carpet", "prayer mat with instructions", "wool prayer mat care"]) {
  test(`informational query passes the exclusions: "${query}"`, () => assert.equal(excludedBy(query, OWN), undefined));
}

// --- Search Console, per URL -----------------------------------------------------------

test("per-URL rule: a URL ranking in the top positions means the query is covered", () => {
  const v = searchConsoleVerdict("prayer mat size", [{ page: "/prayer-mat-size-guide/", impressions: 15, position: 4.3 }], PAGES);
  assert.equal(v.status, "covered");
});

test("per-URL rule: a dedicated page ranking poorly is an update candidate, not a new page", () => {
  const v = searchConsoleVerdict("orthopedic prayer mat", [{ page: "/orthopedic-prayer-mats/", impressions: 261, position: 11.2 }], PAGES);
  assert.equal(v.status, "update-candidate");
  assert.match(v.reason, /\/orthopedic-prayer-mats\/ is a page about this query but ranks at position 11\.2/);
});

test("per-URL rule: a query shown only on a page about something else is a candidate", () => {
  const v = searchConsoleVerdict("can you wash prayer mat in washing machine", [{ page: "/how-to-clean-a-prayer-mat/", impressions: 9, position: 10.3 }], PAGES);
  assert.equal(v.status, "candidate");
  assert.match(v.reason, /no page dedicated to it; shown instead: \/how-to-clean-a-prayer-mat\/ at position 10\.3/);
});

test("per-URL rule: decided on the URL that ranks, not on the query average", () => {
  // The average would be poor, but one of our URLs is in the top positions.
  const v = searchConsoleVerdict(
    "prayer mat dimensions",
    [
      { page: "/prayer-mat-size-guide/", impressions: 7, position: 2.7 },
      { page: "/prayer-mat-guide/", impressions: 3, position: 48 },
    ],
    PAGES
  );
  assert.equal(v.status, "covered");
});

// --- Collecting, thresholds, ranking ---------------------------------------------------

const EVIDENCE: Evidence = {
  version: 2,
  generatedAt: "2026-12-02T00:00:00.000Z",
  searchConsole: {
    site: "sc-domain:example.com",
    days: 90,
    queries: [
      { query: "orthopedic prayer mat", impressions: 270, clicks: 6, position: 12.3, page: "/orthopedic-prayer-mats/" },
      { query: "can you wash prayer mat in washing machine", impressions: 9, clicks: 0, position: 10.3, page: "/how-to-clean-a-prayer-mat/" },
      { query: "prayer mat size", impressions: 15, clicks: 0, position: 4.3, page: "/prayer-mat-size-guide/" },
      { query: "prayer mat travel friendly", impressions: 2, clicks: 0, position: 8, page: "/travel-prayer-mats/" },
    ],
    rows: [
      { query: "orthopedic prayer mat", page: "/orthopedic-prayer-mats/", impressions: 261, clicks: 6, position: 11.2 },
      { query: "can you wash prayer mat in washing machine", page: "/how-to-clean-a-prayer-mat/", impressions: 9, clicks: 0, position: 10.3 },
      { query: "prayer mat size", page: "/prayer-mat-size-guide/", impressions: 15, clicks: 0, position: 4.3 },
      { query: "prayer mat travel friendly", page: "/travel-prayer-mats/", impressions: 2, clicks: 0, position: 8 },
    ],
  },
  competitors: [
    { site: "one.example", topics: ["how to create a prayer corner at home"], pages: [{ topic: "how to create a prayer corner at home", url: "https://one.example/blogs/prayer-corner" }] },
    { site: "two.example", topics: ["kids prayer rugs"], pages: [{ topic: "kids prayer rugs", url: "https://two.example/collections/kids-prayer-rugs" }] },
  ],
  autocomplete: [],
  suggestions: [
    { suggestion: "prayer mat with instructions", seeds: ["prayer mat", "prayer mats for kids"] },
    { suggestion: "prayer mat stand", seeds: ["prayer mat"] },
    { suggestion: "can you leave prayer mat open", seeds: ["prayer mat", "prayer rug"] },
    { suggestion: "orthopedic prayer mat price", seeds: ["orthopedic prayer mat", "orthopedic prayer mats"] },
  ],
  problems: [],
};

const built = () => applyRules(collect(EVIDENCE, manualTopics("# a comment\n\nprayer mat for hajj\n")), PAGES, OWN);
const find = (items: BacklogItem[], query: string) => items.find((i) => i.targetQuery === query)!;

test("manual file: comments and blank lines are ignored, and the file may be empty", () => {
  assert.deepEqual(manualTopics("# only comments\n\n"), []);
  assert.deepEqual(manualTopics("one topic  # trailing note\n#x\ntwo\n"), ["one topic", "two"]);
});

test("manual file: Windows line endings do not turn comments into topics", () => {
  assert.deepEqual(manualTopics("# a comment\r\n# another\r\none topic\r\n"), ["one topic"]);
});

test("every item records its source and evidence", () => {
  const items = built();
  assert.equal(find(items, "prayer mat for hajj").source, "manual");
  assert.equal(find(items, "can you wash prayer mat in washing machine").evidence.searchConsole!.urls[0].position, 10.3);
  assert.deepEqual(find(items, "prayer mat with instructions").evidence.seeds, ["prayer mat", "prayer mats for kids"]);
  assert.equal(find(items, "how to create a prayer corner at home").evidence.competitors![0].url, "https://one.example/blogs/prayer-corner");
});

test("statuses: exclusions, thresholds and coverage each remove what they should", () => {
  const items = built();
  assert.equal(find(items, "orthopedic prayer mat").status, "update-candidate");
  assert.equal(find(items, "prayer mat size").status, "covered");
  assert.equal(find(items, "prayer mat travel friendly").status, "below-threshold", "2 impressions is under the threshold");
  assert.equal(find(items, "prayer mat stand").status, "below-threshold", "one seed is under the threshold");
  assert.equal(find(items, "can you leave prayer mat open").reason, "request for a religious ruling");
  assert.equal(find(items, "orthopedic prayer mat price").reason, "commercial query");
  assert.equal(find(items, "how to create a prayer corner at home").status, "in-review", "an open pull request already covers it");
  assert.equal(find(items, "can you wash prayer mat in washing machine").status, "candidate");
});

test("the same exclusions apply to every source", () => {
  const evidence: Evidence = {
    ...EVIDENCE,
    searchConsole: { ...EVIDENCE.searchConsole!, queries: [{ query: "is it haram to sit on a prayer mat", impressions: 50, clicks: 0, position: 20, page: "/prayer-mat-guide/" }], rows: [] },
    suggestions: [{ suggestion: "is prayer mat compulsory", seeds: ["a", "b"] }],
    competitors: [{ site: "one.example", topics: ["is it permissible to read salah on a prayer mat"], pages: [{ topic: "is it permissible to read salah on a prayer mat", url: "https://one.example/x" }] }],
  };
  const items = applyRules(collect(evidence, ["is it sunnah to use a prayer mat"]), PAGES, OWN);
  assert.deepEqual(items.map((i) => [i.source, i.reason]), [
    ["manual", "request for a religious ruling"],
    ["search-console", "request for a religious ruling"],
    ["autocomplete", "request for a religious ruling"],
    ["competitor", "request for a religious ruling"],
  ]);
});

test("ranking: manual first, then Search Console, autocomplete, competitors; stronger evidence first within a source", () => {
  const order = ranked(built()).map((i) => `${i.source}: ${i.targetQuery}`);
  assert.deepEqual(order, [
    "manual: prayer mat for hajj",
    "search-console: can you wash prayer mat in washing machine",
    "autocomplete: prayer mat with instructions",
    "competitor: kids prayer rugs",
  ]);
});

test("the summary counts items per source and per exclusion", () => {
  const text = summary(built());
  assert.match(text, /Search Console\s+4\s+0\s+1\s+1\s+1\s+0\s+0\s+1/);
  assert.match(text, /request for a religious ruling\s+1/);
  assert.match(text, /commercial query\s+1/);
});

test("evidence line states when no search volume is known", () => {
  const items = built();
  assert.match(evidenceLine(find(items, "can you wash prayer mat in washing machine")), /^Search Console, last 90 days: 9 impressions, 0 clicks, average position 10\.3/);
  assert.match(evidenceLine(find(items, "prayer mat with instructions")), /No search volume is known/);
  assert.match(evidenceLine(find(items, "kids prayer rugs")), /Covered by 1 competitor site.*No search volume is known/);
});

// --- Classification --------------------------------------------------------------------

test("classification: excludes by intent and folds the same question into one item", () => {
  const items = applyClassification(built(), [
    { query: "prayer mat for hajj", intent: "informational", sameAs: "", angle: "What to pack." },
    { query: "can you wash prayer mat in washing machine", intent: "informational", sameAs: "", angle: "Which mats can be machine-washed." },
    { query: "prayer mat with instructions", intent: "commercial", sameAs: "", angle: "" },
    { query: "kids prayer rugs", intent: "informational", sameAs: "prayer mat for hajj", angle: "" },
  ]);
  assert.equal(find(items, "prayer mat with instructions").reason, "commercial query (judged by the classifier)");
  assert.equal(find(items, "kids prayer rugs").status, "duplicate");
  assert.deepEqual(find(items, "prayer mat for hajj").supportingQueries, ["kids prayer rugs"]);
  assert.equal(find(items, "can you wash prayer mat in washing machine").angle, "Which mats can be machine-washed.");
});

test("classification: a weaker source is never folded into a stronger source's place", () => {
  const items = applyClassification(built(), [{ query: "can you wash prayer mat in washing machine", intent: "informational", sameAs: "kids prayer rugs", angle: "" }]);
  assert.equal(find(items, "can you wash prayer mat in washing machine").status, "candidate");
});

// --- Intent overlap decision -----------------------------------------------------------

test("intent overlap: a page at or above the limit is a collision; below it is not", () => {
  const limit = CONFIG.topics.intentOverlapMax;
  assert.equal(decide([{ path: "/a/", similarity: limit - 1, reason: "related" }]), undefined);
  assert.equal(decide([{ path: "/a/", similarity: 20, reason: "x" }, { path: "/b/", similarity: limit, reason: "same question" }])!.path, "/b/");
});

test("overlap report: the three closest pages with scores, and the Search Console check", () => {
  const item = find(built(), "can you wash prayer mat in washing machine");
  const report = overlapReport(
    { scores: [{ path: "/how-to-clean-a-prayer-mat/", similarity: 55, reason: "Covers washing in one FAQ." }, { path: "/a/", similarity: 20, reason: "x" }, { path: "/b/", similarity: 10, reason: "y" }, { path: "/c/", similarity: 5, reason: "z" }] },
    item
  );
  assert.deepEqual(report.closest.map((c) => [c.path, c.score]), [["/how-to-clean-a-prayer-mat/", 55], ["/a/", 20], ["/b/", 10]]);
  assert.match(report.searchConsoleCheck, /\/how-to-clean-a-prayer-mat\/ at position 10\.3 \(9 impressions\)/);
});

// --- Weekly cap ------------------------------------------------------------------------

test("weekly cap: a page may be written while fewer than the cap were opened in the last 7 days", () => {
  const now = new Date("2026-12-10T06:00:00Z");
  const days = (n: number) => new Date(now.getTime() - n * 86400000).toISOString();
  assert.equal(underWeeklyCap([days(1), days(3)], now, 3), true);
  assert.equal(underWeeklyCap([days(1), days(3), days(6)], now, 3), false);
  assert.equal(underWeeklyCap([days(1), days(3), days(8)], now, 3), true, "a page older than 7 days does not count");
  assert.equal(CONFIG.topics.weeklyCap, 3);
});

// --- A candidate that overlaps an existing page by intent ------------------------------

test("a Search Console candidate that overlaps a page becomes an update candidate for that page, with its evidence", () => {
  const item = find(built(), "can you wash prayer mat in washing machine");
  const next = afterCollision(item, { path: "/how-to-clean-a-prayer-mat/", similarity: 72, reason: "Covers cleaning by material." });
  assert.equal(next.status, "update-candidate");
  assert.equal(next.updates, "/how-to-clean-a-prayer-mat/");
  assert.match(next.reason!, /^intent overlap of 72 with \/how-to-clean-a-prayer-mat\//);
  assert.match(next.reason!, /"can you wash prayer mat in washing machine": 9 impressions, 0 clicks, average position 10\.3 over 90 days/);
});

test("a topic with no measured demand that overlaps a page is marked covered, not an update candidate", () => {
  const next = afterCollision(find(built(), "prayer mat with instructions"), { path: "/prayer-mats-for-kids/", similarity: 80, reason: "Same question." });
  assert.equal(next.status, "covered");
  assert.equal(next.updates, undefined);
});

test("a topic that overlaps an open pull request waits for that review", () => {
  const next = afterCollision(find(built(), "can you wash prayer mat in washing machine"), { path: "(open pull request) New guide: washing a prayer mat", similarity: 95, reason: "Same page." });
  assert.equal(next.status, "in-review");
});

test("the per-URL rule also names the page to improve", () => {
  assert.equal(find(built(), "orthopedic prayer mat").updates, "/orthopedic-prayer-mats/");
});

test("autocomplete seeds include questions and following words, beyond our own pages", async () => {
  const { autocompleteSeeds, discoverySeeds } = await import("../research");
  const discovery = discoverySeeds();
  for (const seed of ["how to prayer mat", "how to a prayer mat", "prayer mat for", "prayer rug with", "what a prayer rug"]) assert.ok(discovery.includes(seed), seed);
  const seeds = autocompleteSeeds(["Prayer Mat For", "wool prayer mat"]);
  assert.ok(discovery.every((seed) => seeds.includes(seed)));
  assert.equal(new Set(seeds).size, seeds.length, "no seed is asked twice");
});
