// Checks a generated page before it is written to disk. Returns a list of problems in
// plain words; the generator feeds them back to the model for one retry.

import { allText, generatedPath, linksIn, type GeneratedPageContent } from "../../src/seo/generatedPage";

export interface ValidationContext {
  /** Paths a page may link to. */
  isLinkablePath: (path: string) => boolean;
  /** Every page that already exists or is waiting in an open pull request. */
  existing: { path: string; title: string }[];
  /** Real product prices in USD. */
  prices: number[];
}

// First path segments used by the app itself.
const RESERVED = new Set(["api", "products", "guides", "images", "fonts", "assets", "admin", "cart", "checkout"]);

const STOP_WORDS = new Set(["a", "an", "the", "for", "of", "to", "and", "in", "on", "your", "how", "sujood", "mats"]);

const keywords = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w && !STOP_WORDS.has(w))
      // "mats" and "mat", "rugs" and "rug" are the same topic word.
      .map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w))
  );

/** Share of topic words two titles have in common (0 to 1). */
export function overlap(a: string, b: string): number {
  const x = keywords(a);
  const y = keywords(b);
  if (!x.size || !y.size) return 0;
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared / (x.size + y.size - shared);
}

export const wordCount = (c: GeneratedPageContent) =>
  allText(c).join(" ").split(/\s+/).filter(Boolean).length;

export function validate(c: GeneratedPageContent, ctx: ValidationContext): string[] {
  const errors: string[] = [];
  const path = generatedPath(c.slug);

  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(c.slug) || c.slug.length > 60) {
    errors.push(`slug "${c.slug}" must be lowercase words joined by hyphens, at most 60 characters`);
  }
  if (RESERVED.has(c.slug)) errors.push(`slug "${c.slug}" is reserved by the site`);
  if (ctx.existing.some((p) => p.path === path)) errors.push(`a page already exists at ${path}`);

  for (const p of ctx.existing) {
    const titleLike = p.title.split("|")[0];
    if (overlap(c.title.split("|")[0], titleLike) >= 0.7 || overlap(c.slug, p.path) >= 0.7) {
      errors.push(`topic is too close to the existing page ${p.path} ("${titleLike.trim()}"); pick a different topic`);
    }
  }

  if (c.title.length > 60) errors.push(`title is ${c.title.length} characters; the limit is 60`);
  if (c.description.length < 120 || c.description.length > 160) {
    errors.push(`description is ${c.description.length} characters; it must be 120 to 160`);
  }
  if (c.cardBlurb.length > 40) errors.push(`cardBlurb is ${c.cardBlurb.length} characters; the limit is 40`);
  for (const field of ["title", "description", "kicker", "h1", "lede", "cardTitle", "cardBlurb"] as const) {
    if (!c[field].trim()) errors.push(`${field} is empty`);
  }

  if (c.sections.length < 4) errors.push(`only ${c.sections.length} sections; at least 4 are needed`);
  for (const s of c.sections) {
    if (!s.heading.trim()) errors.push("a section has an empty heading");
    if (!s.blocks.length) errors.push(`section "${s.heading}" has no content`);
    for (const b of s.blocks) {
      if (b.type === "paragraph" && !b.text.trim()) errors.push(`section "${s.heading}" has an empty paragraph`);
      if (b.type === "list" && b.items.length < 2) errors.push(`a list in section "${s.heading}" has fewer than 2 items`);
    }
  }

  if (c.faqs.length < 3) errors.push(`only ${c.faqs.length} FAQs; at least 3 are needed`);
  for (const f of c.faqs) {
    if (!f.question.trim() || !f.answer.trim()) errors.push("an FAQ has an empty question or answer");
    // FAQ text is shown as plain text, so link or bold markup would appear literally.
    if (/\[[^\]]+\]\(|\*\*/.test(f.question + f.answer)) errors.push(`FAQ "${f.question}" contains link or bold markup; FAQs are plain text`);
  }

  const words = wordCount(c);
  if (words < 700 || words > 1600) errors.push(`page is ${words} words; it must be 700 to 1600`);

  const text = allText(c);
  for (const link of new Set(text.flatMap(linksIn))) {
    if (link === path) errors.push(`the page links to itself (${link})`);
    else if (!ctx.isLinkablePath(link)) errors.push(`link target ${link} is not a page on this site`);
  }
  if (new Set(text.flatMap(linksIn)).size < 3) errors.push("fewer than 3 internal links in the text");

  if (c.related.length < 2 || c.related.length > 5) errors.push(`related has ${c.related.length} paths; it needs 2 to 5`);
  for (const r of c.related) {
    if (r === path || !ctx.isLinkablePath(r)) errors.push(`related path ${r} is not another page on this site`);
  }

  for (const m of text.join("\n").matchAll(/\$\s?(\d[\d,]*(?:\.\d+)?)/g)) {
    const amount = Number(m[1].replace(/,/g, ""));
    if (!ctx.prices.includes(amount)) {
      errors.push(`"${m[0]}" is not the price of any of our products (${ctx.prices.map((p) => `$${p}`).join(", ")}); do not state other prices`);
    }
  }

  if (!c.targetQueries.length) errors.push("targetQueries is empty");

  return [...new Set(errors)];
}
