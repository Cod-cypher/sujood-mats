// One passing and one failing case for every structural check.  Run with:  npm test

import assert from "node:assert/strict";
import { test } from "node:test";

import type { GeneratedPageContent } from "../../../src/seo/generatedPage";
import { runChecks, type ValidationContext } from "../validate";
import { filler, goodPage, testContext } from "./fixtures";

const result = (page: GeneratedPageContent, id: string, ctx: ValidationContext = testContext()) => {
  const r = runChecks(page, ctx).find((c) => c.id === id);
  assert.ok(r, `no check with id ${id}`);
  return r;
};

/** Asserts the good page passes check `id` and the changed page fails it. */
function passAndFail(id: string, change: (page: GeneratedPageContent) => void, ctx?: ValidationContext) {
  test(`${id}: good page passes`, () => {
    const r = result(goodPage(), id);
    assert.equal(r.pass, true, r.problems.join("; "));
  });
  test(`${id}: bad page fails`, () => {
    const page = goodPage();
    change(page);
    const r = result(page, id, ctx);
    assert.equal(r.pass, false, `expected ${id} to fail; measured ${r.measured}`);
    assert.ok(r.problems.length > 0, "a failed check must explain itself");
  });
}

test("the good fixture passes every check", () => {
  const failed = runChecks(goodPage(), testContext()).filter((c) => !c.pass);
  assert.deepEqual(failed.map((c) => `${c.id}: ${c.problems.join("; ")}`), []);
});

passAndFail("slug", (p) => (p.slug = "Bad Slug"));
passAndFail("title-length", (p) => (p.title = "Too short"));
passAndFail("description-length", (p) => (p.description = "Too short."));
passAndFail("title-unique", (p) => (p.title = "Prayer Mat Thickness Guide | Sujood Mats"));
passAndFail("description-unique", (p) => (p.description = "How thick a prayer mat should be."));
passAndFail("word-count", (p) => p.sections.forEach((s) => (s.blocks = [{ type: "paragraph", text: "Short.", items: [] }])));
passAndFail("sections", (p) => (p.sections = [{ heading: "Only one", blocks: [{ type: "paragraph", text: filler(800), items: [] }] }]));
passAndFail("faqs", (p) => (p.faqs = Array.from({ length: 6 }, (_, i) => ({ question: `Question ${i}?`, answer: "An answer." }))));
passAndFail("fields", (p) => (p.kicker = ""));
passAndFail("internal-links", (p) => (p.sections[0].blocks[0].text += " See [this](/no-such-page/)."));
passAndFail("related", (p) => (p.related = ["/no-such-page/", "/wool-prayer-mats/"]));
passAndFail("inbound-links", (p) => (p.inboundLinks![0].sentence = "A sentence that forgets to link to the new page at all."));
passAndFail("topic-overlap", (p) => (p.title = "Wool Prayer Mats: Natural & Handwoven | Sujood Mats"));
passAndFail("banned-claims", (p) => (p.sections[1].blocks[0].text += " It is rated five stars and comes with a money-back promise."));
passAndFail(
  "sameness",
  (p) => p,
  testContext({ recentPages: [{ path: "/twin/", headings: ["Why mats move on carpet", "Stopping the creep", "Is carpet enough cushioning", "Something else"] }] })
);

// Price: the amount must belong to the product named in the same paragraph.
passAndFail("price", (p) => (p.sections[3].blocks[0].text = p.sections[3].blocks[0].text.replace("$185", "$99")));
test("price: an amount in a paragraph that names no product fails", () => {
  const page = goodPage();
  page.sections[0].blocks[0].text += " A good mat costs $185.";
  assert.equal(result(page, "price").pass, false);
});
test("price: another product's price next to the wrong product fails", () => {
  const page = goodPage();
  // $145 is the Silk Route's price, but the paragraph names the Rawdah.
  page.sections[3].blocks[0].text = page.sections[3].blocks[0].text.replace("$185", "$145");
  assert.equal(result(page, "price").pass, false);
});

// Banned claims: allowed when the shop's own catalogue states the same thing.
test("banned-claims: a phrase the catalogue contains is allowed", () => {
  const page = goodPage();
  page.sections[1].blocks[0].text += " Every order has free shipping.";
  const r = result(page, "banned-claims");
  assert.equal(r.pass, true, r.measured);
});
test("banned-claims: a medical phrase fails even though the catalogue contains it", () => {
  const page = goodPage();
  page.sections[1].blocks[0].text += " The core is medical-grade foam.";
  const r = result(page, "banned-claims");
  assert.equal(r.pass, false);
  assert.ok(r.measured.includes('"medical-grade" (medical claims)'), r.measured);
});
test("banned-claims: a ruling phrase fails even though the catalogue contains it", () => {
  const page = goodPage();
  page.sections[1].blocks[0].text += " Praying on carpet is permissible.";
  const r = result(page, "banned-claims");
  assert.equal(r.pass, false);
  assert.ok(r.measured.includes('"permissible" (religious rulings)'), r.measured);
});
test("banned-claims: ruling language fails", () => {
  const page = goodPage();
  page.faqs[1].answer = "It is permissible to pray on carpet and your prayer is valid.";
  const r = result(page, "banned-claims");
  assert.equal(r.pass, false);
  assert.match(r.measured, /religious rulings/);
});
