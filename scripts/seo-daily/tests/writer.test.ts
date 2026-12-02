// Writer rules from section 3 of the brief: length follows the question, FAQs are
// optional, prices come from the catalogue at build time, and every product link and
// price belongs to a listed catalogue ID.

import assert from "node:assert/strict";
import { test } from "node:test";

import { PRODUCTS as REAL_PRODUCTS } from "../../../src/data";
import { toSeoPage, withPrices, type GeneratedPageContent } from "../../../src/seo/generatedPage";
import { CONFIG } from "../config";
import { runChecks } from "../validate";
import { filler, goodPage, testContext } from "./fixtures";

const result = (page: GeneratedPageContent, id: string) => runChecks(page, testContext()).find((c) => c.id === id)!;

test("limits: 350 to 1,600 words, 2 or more sections, 0 to 5 FAQs, 2 or more links", () => {
  const L = CONFIG.checks;
  assert.deepEqual([L.wordsMin, L.wordsMax, L.sectionsMin, L.faqsMin, L.faqsMax, L.internalLinksMin], [350, 1600, 2, 0, 5, 2]);
});

test("faqs: a page with no FAQs passes", () => {
  const page = goodPage();
  page.faqs = [];
  assert.equal(result(page, "faqs").pass, true);
});

test("a short page that answers a narrow question passes every check", () => {
  const page = goodPage();
  page.sections = page.sections.slice(0, 2);
  page.sections[0].blocks[0].text = `${filler(190, 0)} See [non-slip prayer mats](/non-slip-prayer-mats/).`;
  page.sections[1].blocks = [{ type: "paragraph", text: `${filler(190, 1)} More in [prayer mat thickness](/prayer-mat-thickness/).`, items: [] }];
  page.faqs = [];
  page.productIds = [];
  const failed = runChecks(page, testContext()).filter((c) => !c.pass);
  assert.deepEqual(failed.map((c) => `${c.id}: ${c.problems.join("; ")}`), []);
});

test("a page under 350 words fails the length check", () => {
  const page = goodPage();
  page.sections = page.sections.slice(0, 2);
  page.sections.forEach((s) => (s.blocks = [{ type: "paragraph", text: filler(60), items: [] }]));
  assert.equal(result(page, "word-count").pass, false);
});

// --- Prices come from the catalogue at build time --------------------------------------

test("price placeholder: rendered as the product's current catalogue price", () => {
  const page = goodPage();
  page.sections[3].blocks[0].text = "The [Rawdah Orthopedic](/products/rawdah-orthopedic/) costs {{price:rawdah-ortho}}.";
  page.faqs[0].answer = "It costs {{price:rawdah-ortho}}.";
  const seo = toSeoPage(page, () => true);
  const price = REAL_PRODUCTS.find((p) => p.id === "rawdah-ortho")!.price;
  assert.ok(seo.bodyHtml.includes(`costs $${price}.`), seo.bodyHtml);
  assert.equal(seo.faqs[0].answer, `It costs $${price}.`);
  assert.equal(seo.bodyHtml.includes("{{price"), false);
});

test("price placeholder: an unknown catalogue ID stops the build instead of showing a wrong price", () => {
  assert.throws(() => withPrices("It costs {{price:no-such-mat}}."), /catalogue has no product with that ID/);
});

test("price check: a placeholder passes, and the row says where the price comes from", () => {
  const page = goodPage();
  page.sections[3].blocks[0].text = page.sections[3].blocks[0].text.replace("$185", "{{price:rawdah-ortho}}");
  const r = result(page, "price");
  assert.equal(r.pass, true, r.problems.join("; "));
  assert.equal(r.measured, "1 from the catalogue at build time (rawdah-ortho); none typed into the text");
});

test("price check: a placeholder in the title fails", () => {
  const page = goodPage();
  page.title = "Mats from {{price:rawdah-ortho}} | Sujood Mats";
  assert.equal(result(page, "price").pass, false);
});

// --- Every product link and price belongs to a listed catalogue ID ---------------------

test("product-ids: good page passes", () => {
  const r = result(goodPage(), "product-ids");
  assert.equal(r.pass, true, r.problems.join("; "));
  assert.equal(r.measured, "rawdah-ortho");
});

test("product-ids: a product link whose ID is not listed fails", () => {
  const page = goodPage();
  page.productIds = [];
  const r = result(page, "product-ids");
  assert.equal(r.pass, false);
  assert.match(r.problems.join(), /links to \/products\/rawdah-orthopedic\/ but productIds does not list its ID, "rawdah-ortho"/);
});

test("product-ids: a URL slug given in place of a catalogue ID fails", () => {
  const page = goodPage();
  // "rawdah-orthopedic" is the page slug; the catalogue ID is "rawdah-ortho".
  page.productIds = ["rawdah-orthopedic"];
  assert.match(result(page, "product-ids").problems.join(), /"rawdah-orthopedic", which is not a catalogue ID/);
});

test("product-ids: a price placeholder for an ID that is not in the catalogue fails", () => {
  const page = goodPage();
  page.sections[0].blocks[0].text += " It costs {{price:no-such-mat}}.";
  assert.match(result(page, "product-ids").problems.join(), /names no product/);
});

test("product-ids: listing a product the page never mentions fails", () => {
  const page = goodPage();
  page.productIds = ["rawdah-ortho", "silk-route"];
  assert.match(result(page, "product-ids").problems.join(), /"silk-route" but the page never names, links or prices/);
});

test("product-ids: a page written before the field existed is not failed for lacking it", () => {
  const page = goodPage();
  delete page.productIds;
  const r = result(page, "product-ids");
  assert.equal(r.pass, true);
  assert.match(r.measured, /not recorded/);
});
