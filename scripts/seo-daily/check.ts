// Re-runs the structural checks on every published generated page:  npm run seo:check
//
// Runs as part of `npm run lint` and in CI, so a change to the product catalogue (a new
// price, a removed product, a removed page) is caught on the pages that depend on it.
//
// Only checks that depend on the catalogue or on other pages still existing fail the run.
// The others (lengths, structure and so on) are printed as warnings: their limits can
// change after a page was published, and published pages are not edited automatically.

import { GENERATED_CONTENT } from "../../src/seo/generated/index";
import { generatedPath } from "../../src/seo/generatedPage";
import { buildContext } from "./context";
import { runChecks } from "./validate";

const BLOCKING = new Set(["price", "product-ids", "banned-claims", "internal-links", "related"]);

let blocking = 0;
let warnings = 0;
for (const page of GENERATED_CONTENT) {
  const path = generatedPath(page.slug);
  const failed = runChecks(page, buildContext(path)).filter((r) => !r.pass);
  for (const r of failed) {
    const block = BLOCKING.has(r.id);
    block ? blocking++ : warnings++;
    console.log(`${block ? "FAIL" : "warn"}  ${path}  ${r.name}: ${r.measured} (limit: ${r.limit})`);
    for (const p of r.problems) console.log(`        ${p}`);
  }
}

console.log(`seo check: ${GENERATED_CONTENT.length} generated page(s), ${blocking} failure(s), ${warnings} warning(s)`);
if (blocking) process.exit(1);
