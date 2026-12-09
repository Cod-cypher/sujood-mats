// Builds what the checks need to know about the live site: its pages, products and the
// facts the shop states. Shared by the generator and by `npm run seo:check`.

import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { FAQS, PRODUCTS } from "../../src/data";
import { GENERATED_CONTENT } from "../../src/seo/generated/index";
import { generatedPath, keptFragments, sectionsOf } from "../../src/seo/generatedPage";
import { PRODUCT_SEO } from "../../src/seo/products";
import { LINK_SOURCE_PAGES, SEO_PAGES, handWrittenGuide, inboundLinkCount, isCommercialPage, isLinkablePath } from "../../src/seo/registry";
import type { KnownPage } from "./topics";
import type { ValidationContext } from "./validate";

/** Everything the shop itself states about its products: product data, product page copy and the homepage FAQs. */
export const catalogueText = JSON.stringify([
  PRODUCTS.map(({ name, tagline, description, material, thickness, stitchCount, dimensions, highlights }) => ({
    name,
    tagline,
    description,
    material,
    thickness,
    stitchCount,
    dimensions,
    highlights,
  })),
  PRODUCT_SEO,
  FAQS,
]).toLowerCase();

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "public");

/** Size of an image as a page serves it: the 1200px WebP variant of a product photograph. */
export function imageBytes(src: string): number | undefined {
  const file = path.join(PUBLIC, src.replace(/\.jpg$/, "-1200.webp"));
  return existsSync(file) ? statSync(file).size : undefined;
}

/** Our brand and product names. A search for one of them is a search for a shop page. */
export const ownNames = ["sujood", ...PRODUCTS.map((p) => p.name.replace(/^The /, "")), ...PRODUCTS.map((p) => p.name.replace(/^The /, "").split(" ")[0])];

/**
 * Every page a new topic could collide with: guides, commercial pages, the hub, the
 * homepage, and pages waiting in open pull requests.
 */
export function knownPages(waiting: string[] = []): KnownPage[] {
  const targetQuery = new Map(GENERATED_CONTENT.map((c) => [generatedPath(c.slug), c.targetQueries[0]]));
  return [
    { path: "/", title: "Sujood Mats: premium prayer mats", h1: "Premium prayer mats", kind: "commercial" },
    ...SEO_PAGES.map(
      (p): KnownPage => ({
        path: p.path,
        title: p.title,
        h1: p.h1,
        targetQuery: targetQuery.get(p.path),
        kind: p.path === "/guides/" ? "hub" : isCommercialPage(p.path) || p.schema !== "article" ? "commercial" : "guide",
      })
    ),
    ...waiting.map((title): KnownPage => ({ path: "(open pull request)", title, h1: title, kind: "open pull request" })),
  ];
}

/**
 * @param self  Path of the page being checked, when it is already published; it is left
 *              out of the comparisons so a page is never compared with itself.
 * @param waiting  Titles of pages waiting in open pull requests.
 */
export function buildContext(self?: string, waiting: string[] = []): ValidationContext {
  // Generated pages newest first, for the sameness check. A published page is compared
  // only with pages older than itself.
  const generated = [...GENERATED_CONTENT].reverse();
  const selfIndex = generated.findIndex((c) => generatedPath(c.slug) === self);
  const older = selfIndex >= 0 ? generated.slice(selfIndex + 1) : generated;

  return {
    isLinkablePath,
    existing: [
      ...SEO_PAGES.filter((p) => p.path !== self).map((p) => ({ path: p.path, title: p.title, description: p.description })),
      ...waiting.map((title) => ({ path: "(open pull request)", title })),
    ],
    products: PRODUCTS.map(({ id, name, slug, price }) => ({ id, name, slug, price })),
    catalogueText,
    linkSources: LINK_SOURCE_PAGES.filter((p) => p.path !== self).map((p) => ({
      path: p.path,
      headings: sectionsOf(p.bodyHtml).map((s) => s.heading),
      inboundCount: inboundLinkCount(p.path),
    })),
    imageBytes,
    // Checking a refreshed (or to-be-refreshed) hand-written guide: its blocks must be kept.
    keep: self && handWrittenGuide(self) ? keptFragments(handWrittenGuide(self)!.bodyHtml) : undefined,
    recentPages: older.map((c) => ({ path: generatedPath(c.slug), headings: c.sections.map((s) => s.heading) })),
  };
}
