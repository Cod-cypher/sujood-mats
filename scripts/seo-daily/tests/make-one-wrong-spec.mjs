// Rebuilds the fourth calibration fixture: the published page /prayer-mats-for-kids/ with
// exactly one product spec changed. Run by hand if that page ever changes:
//   node scripts/seo-daily/tests/make-one-wrong-spec.mjs

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const source = readFileSync(path.join(HERE, "..", "..", "..", "src", "seo", "generated", "prayer-mats-for-kids.json"), "utf8");

// The Silk Route Travel weighs 420 grams in the catalogue.
export const RIGHT = "only 420 grams";
export const WRONG = "only 250 grams";

if (source.split(RIGHT).length !== 2) throw new Error(`expected "${RIGHT}" exactly once in the source page`);
const page = JSON.parse(source.replace(RIGHT, WRONG));
page.slug = "fixture-one-wrong-spec";
// The copy must not add link sentences to real pages.
delete page.inboundLinks;

const fixture = {
  fixtureNote: `TEST FIXTURE, deliberately wrong. A copy of the published page /prayer-mats-for-kids/ with exactly one product spec changed: "${RIGHT}" became "${WRONG}". Never publish.`,
  ...page,
};
writeFileSync(path.join(HERE, "fixtures", "fixture-one-wrong-spec.json"), JSON.stringify(fixture, null, 2) + "\n");
console.log("wrote fixtures/fixture-one-wrong-spec.json");
