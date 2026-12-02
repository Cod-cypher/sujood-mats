// Builds what the checks need to know about the live site: its pages, products and the
// facts the shop states. Shared by the generator and by `npm run seo:check`.

import { FAQS, PRODUCTS } from "../../src/data";
import { GENERATED_CONTENT } from "../../src/seo/generated/index";
import { generatedPath, sectionsOf } from "../../src/seo/generatedPage";
import { PRODUCT_SEO } from "../../src/seo/products";
import { LINK_SOURCE_PAGES, SEO_PAGES, inboundLinkCount, isLinkablePath } from "../../src/seo/registry";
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
    recentPages: older.map((c) => ({ path: generatedPath(c.slug), headings: c.sections.map((s) => s.heading) })),
  };
}
