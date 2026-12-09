/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Pages written by the daily generator (scripts/seo-daily/). They are stored as content
// in src/seo/generated/<slug>.json, never as HTML: this file builds the HTML and escapes
// every piece of text, so nothing the model wrote reaches the page unescaped.

import { PRODUCTS } from "../data";
import { esc } from "./escape";
import type { Faq, SeoPage } from "./types";

export interface GeneratedBlock {
  /** "paragraph" uses `text`; "list" uses `items`; "table" uses `rows`, whose first row is the header. */
  type: "paragraph" | "list" | "table";
  text: string;
  items: string[];
  rows?: string[][];
}

export interface GeneratedSection {
  heading: string;
  blocks: GeneratedBlock[];
}

/**
 * A sentence added to an older page so that it links to this one. The older page's own
 * file is not edited: the sentence lives in the new page's JSON and is inserted when the
 * older page is rendered, so removing the new page removes the link with it.
 */
export interface InboundLink {
  /** Path of the existing page that gets the sentence. */
  from: string;
  /** The h2 heading of the section it is added to, as the reader sees it. */
  afterHeading: string;
  /** One sentence containing a [text](/this-page/) link. */
  sentence: string;
}

export interface GeneratedPageContent {
  /** URL slug without slashes, e.g. "prayer-mat-for-ramadan". */
  slug: string;
  title: string;
  description: string;
  kicker: string;
  h1: string;
  lede: string;
  cardTitle: string;
  cardBlurb: string;
  /** YYYY-MM-DD, set by the generator. */
  updated: string;
  /** Search queries the page is written for. Kept for review and to avoid repeats. */
  targetQueries: string[];
  related: string[];
  sections: GeneratedSection[];
  faqs: Faq[];
  /** Links to this page from older ones. */
  inboundLinks?: InboundLink[];

  // Recorded by the pipeline when the page is written. Older pages do not have them.
  /** The search query the page was written to answer. */
  targetQuery?: string;
  /** Closely related searches the page also answers. */
  supportingQueries?: string[];
  /** Where the topic came from: "Search Console", "autocomplete", "competitor sitemap" or "manual list". */
  topicSource?: string;
  /** The evidence behind the topic when it was chosen (impressions and positions, seeds, or competitor URLs). */
  evidence?: Record<string, unknown>;
  /** Catalogue IDs of the products the page refers to. */
  productIds?: string[];
  /**
   * Set when this file is a refreshed version of a page that already existed at the same
   * address. It then replaces that page; deleting this file brings the earlier version back.
   */
  refresh?: { date: string; queries: string[] };
  /** Keep the page out of search results and the sitemap, while still serving it. */
  noindex?: boolean;
}

export const generatedPath = (slug: string) => `/${slug}/`;

// A price is never typed into a page. The text says {{price:<catalogue id>}} and the
// current price from the catalogue is filled in whenever the site is built.
const PRICE_TOKEN = /{{price:([^}]*)}}/g;

/** Catalogue IDs named by the {{price:id}} tokens in a piece of text. */
export const priceTokens = (text: string) => [...text.matchAll(PRICE_TOKEN)].map((m) => m[1].trim());

/** Replace every {{price:id}} with that product's current price, e.g. "$185". */
export function withPrices(text: string): string {
  return text.replace(PRICE_TOKEN, (_, id: string) => {
    const product = PRODUCTS.find((p) => p.id === id.trim());
    // A page must never show a wrong or missing price, so an unknown ID stops the build.
    if (!product) throw new Error(`a generated page uses {{price:${id}}}, but the catalogue has no product with that ID`);
    return `$${product.price}`;
  });
}

const INLINE = /\[([^\]]+)\]\((\/[^)\s]*)\)|\*\*([^*]+)\*\*/g;

/** Every internal link target written as [text](/path/) in a piece of text. */
export function linksIn(text: string): string[] {
  return [...text.matchAll(INLINE)].filter((m) => m[2] !== undefined).map((m) => m[2]);
}

/**
 * Escape text, turning [text](/path/) into a link and **text** into bold. A link whose
 * path is not a page on this site is rendered as plain text.
 */
function inline(raw: string, isKnownPath: (path: string) => boolean): string {
  const text = withPrices(raw);
  let html = "";
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    html += esc(text.slice(last, m.index));
    if (m[2] !== undefined) {
      html += isKnownPath(m[2]) ? `<a href="${esc(m[2])}">${esc(m[1])}</a>` : esc(m[1]);
    } else {
      html += `<strong>${esc(m[3])}</strong>`;
    }
    last = m.index + m[0].length;
  }
  return html + esc(text.slice(last));
}

function block(b: GeneratedBlock, isKnownPath: (path: string) => boolean): string {
  if (b.type === "list") {
    return `      <ul>
${b.items.map((item) => `        <li>${inline(item, isKnownPath)}</li>`).join("\n")}
      </ul>`;
  }
  if (b.type === "table") {
    const [head, ...body] = b.rows ?? [];
    return `      <table class="specs">
        <tr>${(head ?? []).map((c) => `<th>${inline(c, isKnownPath)}</th>`).join("")}</tr>
${body.map((r) => `        <tr>${r.map((c) => `<td>${inline(c, isKnownPath)}</td>`).join("")}</tr>`).join("\n")}
      </table>`;
  }
  return `      <p>${inline(b.text, isKnownPath)}</p>`;
}

/** The text units of one block: its paragraph, its list items, or its table cells. */
export const blockText = (b: GeneratedBlock): string[] => (b.type === "list" ? b.items : b.type === "table" ? (b.rows ?? []).flat() : [b.text]);

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
/** HTML to the plain text a reader sees, on one line. */
export const plainText = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&(amp|lt|gt|quot|#39);/g, (e) => ENTITIES[e])
    .replace(/\s+/g, " ")
    .trim();
const sameHeading = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The h2 sections of a page body: heading and text as the reader sees them, and where each ends. */
export function sectionsOf(bodyHtml: string): { heading: string; text: string; end: number }[] {
  const heads = [...bodyHtml.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)];
  return heads.map((m, i) => {
    const end = i + 1 < heads.length ? heads[i + 1].index : bodyHtml.length;
    return { heading: plainText(m[1]), text: plainText(bodyHtml.slice(m.index + m[0].length, end)), end };
  });
}

/**
 * Add inbound-link sentences to a page body, each as a paragraph at the end of its
 * section. A sentence whose section no longer exists goes at the end of the page.
 */
export function withInboundLinks(bodyHtml: string, links: InboundLink[], isKnownPath: (path: string) => boolean): string {
  let html = bodyHtml;
  for (const link of links) {
    const section = sectionsOf(html).find((s) => sameHeading(s.heading, link.afterHeading));
    const upTo = html.slice(0, section?.end ?? html.length).trimEnd();
    // A section that closes with a boxed card (usually a product call-out) gets the
    // sentence before the card, so it stays with the text it belongs to.
    const card = upTo.endsWith("</div>") ? upTo.lastIndexOf('<div class="card"') : -1;
    const at = card >= 0 ? upTo.slice(0, card).trimEnd().length : upTo.length;
    html = `${html.slice(0, at)}\n      <p>${inline(link.sentence, isKnownPath)}</p>\n${html.slice(at).replace(/^\s*\n/, "\n")}`;
  }
  return html;
}

/** All visible text of a page, for word counts and fact checks. */
export function allText(c: GeneratedPageContent): string[] {
  return [
    c.title,
    c.description,
    c.h1,
    c.lede,
    ...c.sections.flatMap((s) => [s.heading, ...s.blocks.flatMap(blockText)]),
    ...c.faqs.flatMap((f) => [f.question, f.answer]),
  ];
}

export function toSeoPage(c: GeneratedPageContent, isKnownPath: (path: string) => boolean): SeoPage {
  return {
    path: generatedPath(c.slug),
    title: c.title,
    description: c.description,
    kicker: c.kicker,
    h1: c.h1,
    lede: withPrices(c.lede),
    schema: "article",
    updated: c.updated,
    cardTitle: c.cardTitle,
    cardBlurb: c.cardBlurb,
    related: c.related,
    noindex: c.noindex,
    faqs: c.faqs.map((f) => ({ question: f.question, answer: withPrices(f.answer) })),
    bodyHtml: `
${c.sections
  .map((s) => `      <h2>${esc(s.heading)}</h2>\n${s.blocks.map((b) => block(b, isKnownPath)).join("\n")}`)
  .join("\n\n")}
`,
  };
}
