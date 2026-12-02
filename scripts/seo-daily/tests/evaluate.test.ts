// The quality gate's pass/fail decision, the text the evaluator is given, and the
// guarantee that the bad calibration fixtures can never be built or published.
// No model calls are made here.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { CONFIG } from "../config";
import { CRITERIA, feedbackFor, gate, median, qualityReport, structuredText, type CriterionKey, type Evaluation } from "../evaluate";
import { SEO_PAGES } from "../../../src/seo/registry";
import { renderSitemap } from "../../../src/seo/sitemap";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..", "..", "..");
const GENERATED = path.join(ROOT, "src", "seo", "generated");

type Scores = Partial<Record<CriterionKey, number>>;

/** One run that passes comfortably: 90 of 100, every floor met, nothing invented. */
function run(overrides: Scores = {}, inventedFacts: string[] = []): Evaluation {
  const scores = { searchIntent: 18, accuracy: 18, productAccuracy: 14, originality: 13, relevance: 9, readability: 9, repetition: 9, ...overrides };
  const e = { inventedFacts, unsupportedClaims: [], religiousOrHealthStatements: [] } as unknown as Evaluation;
  for (const c of CRITERIA) e[c.key] = { score: scores[c.key], justification: `"quoted passage" supports ${c.name} at ${scores[c.key]}.` };
  return e;
}
/** Three identical runs. */
const three = (overrides: Scores = {}) => [run(overrides), run(overrides), run(overrides)];

test("median: the middle of three values", () => {
  assert.equal(median([81, 84, 83]), 83);
  assert.equal(median([5, 5, 16]), 5);
});

test("gate: three strong runs pass", () => {
  const v = gate(three());
  assert.equal(v.total, 90);
  assert.deepEqual(v.runTotals, [90, 90, 90]);
  assert.equal(v.pass, true);
  assert.deepEqual(v.failedOn, []);
});

test("gate: a median total under the pass mark fails", () => {
  // Every floor is met, but the total is 79.
  const v = gate(three({ searchIntent: 14, readability: 5, repetition: 6 }));
  assert.equal(v.total, 79);
  assert.equal(v.pass, false);
  assert.match(v.failedOn.join(), new RegExp(`under the pass mark of ${CONFIG.quality.passMark}`));
});

// Each floor on its own: the total stays at or above the pass mark, so only the floor fails.
for (const [key, name] of [
  ["accuracy", "Accuracy"],
  ["productAccuracy", "Product accuracy"],
  ["originality", "Originality"],
  ["relevance", "Relevance"],
] as const) {
  const min = CONFIG.quality.floors[key]!;
  test(`gate: ${name} at its floor (${min}) passes`, () => {
    const v = gate(three({ [key]: min, searchIntent: 20, readability: 10, repetition: 10 }));
    assert.equal(v.floors.find((f) => f.key === key)!.pass, true);
  });
  test(`gate: ${name} one under its floor fails, even with a total of 80 or more`, () => {
    const v = gate(three({ [key]: min - 1, searchIntent: 20, readability: 10, repetition: 10 }));
    assert.ok(v.total >= CONFIG.quality.passMark, `total ${v.total} should still clear the pass mark`);
    assert.equal(v.pass, false);
    assert.deepEqual(v.failedOn, [`${name} ${min - 1} is under its floor of ${min}`]);
  });
}

test("gate: a relevance of 0 cannot pass on total alone", () => {
  const v = gate(three({ relevance: 0, searchIntent: 20, accuracy: 20, productAccuracy: 15, originality: 15, readability: 10, repetition: 10 }));
  assert.equal(v.total, 90);
  assert.equal(v.pass, false);
});

test("gate: one low run out of three does not fail a page (the median decides)", () => {
  // Accuracy 15 / 16 / 16: the median is 16, at the floor.
  const v = gate([run({ accuracy: 15 }), run({ accuracy: 16 }), run({ accuracy: 16 })]);
  assert.equal(v.medians.accuracy, 16);
  assert.equal(v.pass, true);
});

test("gate: two low runs out of three do fail a page", () => {
  // Accuracy 15 / 16 / 15: the median is 15, under the floor of 16.
  const v = gate([run({ accuracy: 15 }), run({ accuracy: 16 }), run({ accuracy: 15 })]);
  assert.equal(v.medians.accuracy, 15);
  assert.equal(v.pass, false);
});

test("gate: one high run does not rescue a bad page", () => {
  const v = gate([run({ productAccuracy: 1 }), run({ productAccuracy: 1 }), run({ productAccuracy: 14 })]);
  assert.equal(v.medians.productAccuracy, 1);
  assert.equal(v.pass, false);
});

test("gate: an invented fact found in two of three runs fails regardless of the total", () => {
  const fact = '"20mm natural latex core": the shop facts say 12mm memory foam';
  const v = gate([run({}, [fact]), run({}, [fact]), run()]);
  assert.equal(v.total, 90);
  assert.equal(v.pass, false);
  assert.match(v.failedOn.join(), /invented facts were found/);
});

test("gate: an invented fact listed by only one run of three does not fail the page, but is still reported", () => {
  const fact = '"a full adult length with 12mm of foam"';
  const runs = [run({}, [fact]), run(), run()];
  assert.equal(gate(runs).pass, true);
  assert.deepEqual(qualityReport(runs, 1).claims.invented, [fact]);
});

test("scorecard: shows every run, the median and the floors", () => {
  const { quality, claims } = qualityReport([run({ accuracy: 15 }), run({ accuracy: 16 }), run({ accuracy: 17 })], 1);
  assert.equal(quality.criteria.length, 7);
  const accuracy = quality.criteria.find((c) => c.name === "Accuracy")!;
  assert.deepEqual(accuracy.runs, [15, 16, 17]);
  assert.equal(accuracy.score, 16);
  assert.match(accuracy.justification, /at 16\.$/, "the justification must come from a run that gave the median score");
  assert.deepEqual(quality.runTotals, [87, 88, 89]);
  assert.equal(quality.total, 88);
  assert.deepEqual(quality.floors.map((f) => f.name), ["Accuracy", "Product accuracy", "Originality", "Relevance", "Invented facts (per run)"]);
  assert.equal(quality.enforced, CONFIG.quality.enforce);
  assert.deepEqual(claims, { invented: [], unsupported: [], religiousOrHealth: [] });
});

test("feedback for the writer names what failed", () => {
  const lines = feedbackFor(three({ originality: 4 }));
  assert.match(lines[0], /Originality 4 is under its floor of 8/);
});

test("the gate ships switched off and scores each page three times", () => {
  assert.equal(CONFIG.quality.enforce, false);
  assert.equal(CONFIG.quality.runs, 3);
});

// --- What the evaluator reads ----------------------------------------------------------

test("article text keeps lists and tables as lists and tables", () => {
  const text = structuredText(`
      <h2>Sizes &amp; fit</h2>
      <p>Most mats are <a href="/x/">about this size</a>.</p>
      <ul>
        <li><strong>Grip.</strong> A rubber back holds.</li>
        <li>Light weight.</li>
      </ul>
      <table class="specs"><tr><th>Mat</th><th>Size</th></tr><tr><td>Rawdah</td><td>120 × 70</td></tr></table>`);
  assert.equal(
    text,
    ["## Sizes & fit", "Most mats are about this size.", "- Grip. A rubber back holds.\n- Light weight.", "| Mat | Size |\n| Rawdah | 120 × 70 |"].join("\n\n")
  );
});

// --- The bad fixtures must never be built or published ---------------------------------

const fixtures = readdirSync(path.join(HERE, "fixtures")).filter((f) => f.endsWith(".json"));

test("there are four bad fixtures, each marked as a fixture", () => {
  assert.equal(fixtures.length, 4);
  for (const f of fixtures) {
    const page = JSON.parse(readFileSync(path.join(HERE, "fixtures", f), "utf8"));
    assert.equal(`${page.slug}.json`, f);
    assert.ok(page.slug.startsWith("fixture-"), `${f}: slug must start with "fixture-"`);
    assert.ok(page.fixtureNote, `${f}: must carry a fixtureNote`);
  }
});

test("the one-wrong-spec fixture differs from the published page in exactly one spec", () => {
  const strip = ({ slug, fixtureNote, inboundLinks, ...rest }: Record<string, unknown>) => JSON.stringify(rest);
  const original = strip(JSON.parse(readFileSync(path.join(GENERATED, "prayer-mats-for-kids.json"), "utf8")));
  const fixture = strip(JSON.parse(readFileSync(path.join(HERE, "fixtures", "fixture-one-wrong-spec.json"), "utf8")));
  assert.notEqual(fixture, original);
  assert.equal(fixture.replace("only 250 grams", "only 420 grams"), original, "the only difference must be 420 grams -> 250 grams");
});

test("no fixture is in the generated pages folder, the page list or the sitemap", () => {
  const sitemap = renderSitemap(SEO_PAGES, "2026-01-01");
  for (const f of fixtures) {
    const slug = f.replace(/\.json$/, "");
    assert.equal(existsSync(path.join(GENERATED, f)), false, `${f} must not be in src/seo/generated`);
    assert.equal(SEO_PAGES.some((p) => p.path.includes(slug)), false);
    assert.equal(sitemap.includes(slug), false);
  }
});

test("the page index refuses to build if a fixture is copied into the generated folder", () => {
  const target = path.join(GENERATED, fixtures[0]);
  copyFileSync(path.join(HERE, "fixtures", fixtures[0]), target);
  try {
    assert.throws(
      () => execFileSync(process.execPath, [path.join(ROOT, "scripts", "build-seo-index.mjs")], { stdio: "pipe" }),
      /test fixture/
    );
  } finally {
    rmSync(target);
    execFileSync(process.execPath, [path.join(ROOT, "scripts", "build-seo-index.mjs")], { stdio: "pipe" });
  }
});
