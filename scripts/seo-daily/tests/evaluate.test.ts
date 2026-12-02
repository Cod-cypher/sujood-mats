// The quality gate's pass/fail decision, and the guarantee that the bad calibration
// fixtures can never be built or published. No model calls are made here.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { CONFIG } from "../config";
import { CRITERIA, feedbackFor, gate, qualityReport, type Evaluation } from "../evaluate";
import { SEO_PAGES } from "../../../src/seo/registry";
import { renderSitemap } from "../../../src/seo/sitemap";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..", "..", "..");
const GENERATED = path.join(ROOT, "src", "seo", "generated");

/** An evaluation that passes comfortably: 90 of 100, every floor met, nothing invented. */
function passing(overrides: Partial<Record<(typeof CRITERIA)[number]["key"], number>> = {}): Evaluation {
  const scores = { searchIntent: 18, accuracy: 18, productAccuracy: 14, originality: 13, relevance: 9, readability: 9, repetition: 9, ...overrides };
  const e = { inventedFacts: [], unsupportedClaims: [], religiousOrHealthStatements: [] } as unknown as Evaluation;
  for (const c of CRITERIA) e[c.key] = { score: scores[c.key], justification: `"quoted passage" supports ${c.name}.` };
  return e;
}

test("gate: a strong evaluation passes", () => {
  const v = gate(passing());
  assert.equal(v.total, 90);
  assert.equal(v.pass, true);
  assert.deepEqual(v.failedOn, []);
});

test("gate: a total under the pass mark fails", () => {
  // Every floor is met, but the total is 79.
  const v = gate(passing({ searchIntent: 14, readability: 5, repetition: 6 }));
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
    const v = gate(passing({ [key]: min, searchIntent: 20, readability: 10, repetition: 10 }));
    assert.equal(v.floors.find((f) => f.key === key)!.pass, true);
  });
  test(`gate: ${name} one under its floor fails, even with a total of 80 or more`, () => {
    const v = gate(passing({ [key]: min - 1, searchIntent: 20, readability: 10, repetition: 10 }));
    assert.ok(v.total >= CONFIG.quality.passMark, `total ${v.total} should still clear the pass mark`);
    assert.equal(v.pass, false);
    assert.deepEqual(v.failedOn, [`${name} ${min - 1} is under its floor of ${min}`]);
  });
}

test("gate: a relevance of 0 cannot pass on total alone", () => {
  const v = gate(passing({ relevance: 0, searchIntent: 20, accuracy: 20, productAccuracy: 15, originality: 15, readability: 10, repetition: 10 }));
  assert.equal(v.total, 90);
  assert.equal(v.pass, false);
});

test("gate: an invented fact fails regardless of the total", () => {
  const e = passing();
  e.inventedFacts = ['"20mm natural latex core": the catalogue says 12mm memory foam'];
  const v = gate(e);
  assert.equal(v.total, 90);
  assert.equal(v.pass, false);
  assert.deepEqual(v.failedOn, ["1 invented fact(s)"]);
});

test("scorecard: lists all seven criteria, the floors and the invented-facts rule", () => {
  const { quality, claims } = qualityReport(passing(), 1);
  assert.equal(quality.criteria.length, 7);
  assert.deepEqual(quality.floors.map((f) => f.name), ["Accuracy", "Product accuracy", "Originality", "Relevance", "Invented facts"]);
  assert.equal(quality.enforced, CONFIG.quality.enforce);
  assert.deepEqual(claims, { invented: [], unsupported: [], religiousOrHealth: [] });
});

test("feedback for the writer names what failed", () => {
  const lines = feedbackFor(passing({ originality: 4 }));
  assert.match(lines[0], /Originality 4 is under its floor of 8/);
});

test("the gate ships switched off", () => {
  assert.equal(CONFIG.quality.enforce, false);
});

// --- The bad fixtures must never be built or published ---------------------------------

const fixtures = readdirSync(path.join(HERE, "fixtures")).filter((f) => f.endsWith(".json"));

test("there are three bad fixtures, each marked as a fixture", () => {
  assert.equal(fixtures.length, 3);
  for (const f of fixtures) {
    const page = JSON.parse(readFileSync(path.join(HERE, "fixtures", f), "utf8"));
    assert.equal(`${page.slug}.json`, f);
    assert.ok(page.slug.startsWith("fixture-"), `${f}: slug must start with "fixture-"`);
  }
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
