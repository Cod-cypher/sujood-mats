// Section 6: zero images is valid; a product photograph comes from the catalogue by ID
// and only where that product is discussed; diagrams are drawn by code from catalogue
// numbers.

import assert from "node:assert/strict";
import { test } from "node:test";

import { PRODUCTS } from "../../../src/data";
import { drawDiagram, parseDimensions, parseThickness } from "../../../src/seo/diagrams";
import { IMAGE_HEIGHT, IMAGE_WIDTH, productImage, toSeoPage, type GeneratedBlock, type GeneratedPageContent } from "../../../src/seo/generatedPage";
import { CONFIG } from "../config";
import { imageBytes } from "../context";
import { structuredText } from "../evaluate";
import { imageReport } from "../images";
import { runChecks, type ValidationContext } from "../validate";
import { goodPage, testContext } from "./fixtures";

const photo = (productId: string): GeneratedBlock => ({ type: "productImage", text: "", items: [], productId });
const diagram = (name: string, productIds: string[]): GeneratedBlock => ({ type: "diagram", text: "", items: [], diagram: name, productIds });
const images = (page: GeneratedPageContent, ctx: ValidationContext = testContext()) => runChecks(page, ctx).find((c) => c.id === "images")!;

/** The good page with a block added to the section that discusses the Rawdah (index 3). */
const withBlock = (b: GeneratedBlock, section = 3) => {
  const page = goodPage();
  page.sections[section].blocks.push(b);
  return page;
};

test("zero images is a valid outcome", () => {
  const r = images(goodPage());
  assert.equal(r.pass, true);
  assert.equal(r.measured, "none");
  assert.match((imageReport(goodPage()) as { none: string }).none, /A page without one is a valid outcome/);
});

test("a product photograph in the section that discusses the product passes", () => {
  const r = images(withBlock(photo("rawdah-ortho")));
  assert.equal(r.pass, true, r.problems.join("; "));
  assert.equal(r.measured, "photo of rawdah-ortho (117 KB)");
});

test("the photograph is looked up by catalogue ID: source, alt text, dimensions, lazy loading, responsive variants", () => {
  const html = toSeoPage(withBlock(photo("rawdah-ortho")), () => true).bodyHtml;
  const rawdah = PRODUCTS.find((p) => p.id === "rawdah-ortho")!;
  assert.ok(html.includes(`src="${rawdah.imageUrl}"`));
  assert.ok(html.includes(`width="${IMAGE_WIDTH}" height="${IMAGE_HEIGHT}" loading="lazy" decoding="async"`));
  assert.match(html, /srcset="[^"]*-480\.webp 480w, [^"]*-720\.webp 720w, [^"]*-1200\.webp 1200w"/);
  assert.match(html, /alt="Rawdah Orthopedic prayer mat in [A-Za-z ]+"/);
  assert.ok(html.includes(`<a href="/products/${rawdah.slug}/">`));
});

test("alt text describes what is shown, and is built from the catalogue", () => {
  assert.match(productImage("silk-route").alt, /^Silk Route Travel prayer mat in /);
  assert.throws(() => productImage("no-such-mat"), /catalogue has no product with that ID/);
});

test("a photograph in a section that does not discuss the product fails", () => {
  const r = images(withBlock(photo("rawdah-ortho"), 0));
  assert.equal(r.pass, false);
  assert.match(r.problems.join(), /does not discuss that product/);
});

test("a photograph of a product that is not in the catalogue fails", () => {
  assert.match(images(withBlock(photo("bamboo-mat"))).problems.join(), /"bamboo-mat", which is not a catalogue ID/);
});

test("a photograph whose file is missing fails", () => {
  const r = images(withBlock(photo("rawdah-ortho")), testContext({ imageBytes: () => undefined }));
  assert.match(r.problems.join(), /does not exist/);
});

test("a photograph over the size limit fails", () => {
  const r = images(withBlock(photo("rawdah-ortho")), testContext({ imageBytes: () => CONFIG.images.maxBytes + 1 }));
  assert.match(r.problems.join(), /the limit is/);
});

test("a photograph of a product missing from productIds fails", () => {
  const page = withBlock(photo("rawdah-ortho"));
  page.productIds = [];
  assert.match(images(page).problems.join(), /productIds does not list it/);
});

test("more images than the limit fails", () => {
  const page = goodPage();
  for (let i = 0; i <= CONFIG.images.maxPerPage; i++) page.sections[3].blocks.push(photo("rawdah-ortho"));
  assert.match(images(page).problems.join(), new RegExp(`at most ${CONFIG.images.maxPerPage}`));
});

test("every real product photograph exists and is under the size limit", () => {
  for (const p of PRODUCTS) {
    const bytes = imageBytes(p.imageUrl);
    assert.ok(bytes !== undefined, `${p.imageUrl} has no 1200px WebP variant`);
    assert.ok(bytes! <= CONFIG.images.maxBytes, `${p.imageUrl} is ${bytes} bytes`);
  }
});

// --- Diagrams ---------------------------------------------------------------------------

test("catalogue numbers are read from the catalogue's own wording", () => {
  assert.deepEqual(parseDimensions("120cm × 70cm (Full Stance)"), { length: 120, width: 70 });
  assert.equal(parseThickness("12mm (Orthopedic Cushioning)"), 12);
  for (const p of PRODUCTS) {
    assert.ok(parseDimensions(p.dimensions), `${p.id} dimensions`);
    assert.ok(parseThickness(p.thickness) !== undefined, `${p.id} thickness`);
  }
});

test("size diagram: drawn to scale from catalogue dimensions, with a description and set dimensions", () => {
  const d = drawDiagram("size-comparison", ["rawdah-ortho", "silk-route"]);
  assert.equal(d.alt, "Size comparison to the same scale: Rawdah Orthopedic 120 by 70 cm; Silk Route Travel 115 by 65 cm.");
  // 2 pixels per centimetre: 70 cm wide and 120 cm long becomes 140 by 240.
  assert.match(d.svg, /<rect x="\d+" y="\d+" width="140" height="240"/);
  assert.match(d.svg, /<rect x="\d+" y="\d+" width="130" height="230"/);
  assert.match(d.svg, new RegExp(`width="${d.width}" height="${d.height}" role="img" aria-label="Size comparison`));
});

test("thickness diagram: bars to scale from catalogue thickness", () => {
  const d = drawDiagram("thickness-comparison", ["rawdah-ortho", "silk-route", "andalusia-wool"]);
  assert.equal(d.alt, "Thickness comparison to the same scale: Rawdah Orthopedic 12 mm; Silk Route Travel 3 mm; Andalusia Flatweave 8 mm.");
  assert.match(d.svg, /height="72"/);
  assert.match(d.svg, /height="18"/);
  assert.match(d.svg, /height="48"/);
});

test("a diagram cannot be anything but the two templates, and needs real products", () => {
  assert.throws(() => drawDiagram("folding-steps", ["rawdah-ortho", "silk-route"]), /there is no diagram called "folding-steps"/);
  assert.throws(() => drawDiagram("size-comparison", ["rawdah-ortho"]), /at least two products/);
  assert.throws(() => drawDiagram("size-comparison", ["rawdah-ortho", "bamboo-mat"]), /no dimensions for "bamboo-mat"/);
});

test("a diagram in a section that names one of the compared products passes, and is flagged in the report", () => {
  const page = withBlock(diagram("size-comparison", ["rawdah-ortho", "silk-route"]));
  const r = images(page);
  assert.equal(r.pass, true, r.problems.join("; "));
  const [row] = imageReport(page) as { source: string; alt: string; width: number }[];
  assert.match(row.source, /\*\*diagram drawn by code\*\* from catalogue numbers: size-comparison of `rawdah-ortho`, `silk-route`/);
  assert.match(row.alt, /^Size comparison to the same scale/);
});

test("an unknown diagram, or one in a section that names none of its products, fails", () => {
  assert.match(images(withBlock(diagram("folding-steps", ["rawdah-ortho", "silk-route"]))).problems.join(), /there is no diagram called/);
  assert.match(images(withBlock(diagram("size-comparison", ["rawdah-ortho", "silk-route"]), 0)).problems.join(), /names none of the products it compares/);
});

test("images add no words, and the evaluator reads them as their descriptions", () => {
  const page = withBlock(photo("rawdah-ortho"));
  page.sections[3].blocks.push(diagram("thickness-comparison", ["rawdah-ortho", "silk-route"]));
  const words = (p: GeneratedPageContent) => runChecks(p, testContext()).find((c) => c.id === "word-count")!.measured;
  assert.equal(words(page), words(goodPage()));
  const text = structuredText(toSeoPage(page, () => true).bodyHtml);
  assert.match(text, /\[image: Rawdah Orthopedic prayer mat in [A-Za-z ]+\]/);
  assert.match(text, /\[diagram: Thickness comparison to the same scale: Rawdah Orthopedic 12 mm; Silk Route Travel 3 mm\.\]/);
});

test("share image: the first product photograph, otherwise the site default", () => {
  assert.equal(toSeoPage(goodPage(), () => true).image, undefined);
  assert.equal(toSeoPage(withBlock(photo("silk-route")), () => true).image, PRODUCTS.find((p) => p.id === "silk-route")!.imageUrl);
});
