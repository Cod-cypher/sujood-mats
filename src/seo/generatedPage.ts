/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Pages written by the daily generator (scripts/seo-daily/). They are stored as content
// in src/seo/generated/<slug>.json, never as HTML: this file builds the HTML and escapes
// every piece of text, so nothing the model wrote reaches the page unescaped.

import { PRODUCTS } from "../data";
import { webpSrcSet } from "../images";
import { drawDiagram } from "./diagrams";
import { esc } from "./escape";
import type { Faq, SeoPage } from "./types";

export interface GeneratedBlock {
  /**
   * "paragraph" uses `text`; "list" uses `items`; "table" uses `rows`, whose first row is
   * the header; "productImage" uses `productId`; "diagram" uses `diagram` and `productIds`.
   */
  type: "paragraph" | "list" | "table" | "productImage" | "diagram" | "keep";
  text: string;
  items: string[];
  rows?: string[][];
  /** For a product photograph: the catalogue ID of the product shown. */
  productId?: string;
  /** For a diagram: its name (see diagrams.ts). */
  diagram?: string;
  /** For a diagram: the catalogue IDs of the products it compares. */
  productIds?: string[];
  /** For "keep", in a refreshed page only: the id of the original page's block to carry over unchanged. */
  keepId?: string;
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

/**
 * A piece of a hand-written page that a refreshed version must carry over unchanged:
 * a product gallery, a boxed call-out, a button. It is copied from the hand-written
 * file as it stands, so it is trusted HTML written by a person, never by the model.
 */
export interface KeptFragment {
  id: string;
  kind: "call-out" | "gallery" | "button" | "image";
  html: string;
  /** What it says, as plain text, for the writer and for reports. */
  text: string;
}

const KEEP_OPEN = /<div class="(card|swatches|shop|cta|product-hero)(?:\s[^"]*)?"[^>]*>|<figure[^>]*>|<img class="inline"[^>]*>/g;
const KEEP_KIND: Record<string, KeptFragment["kind"]> = { card: "call-out", swatches: "gallery", shop: "gallery", "product-hero": "gallery", cta: "button" };

/** The galleries, call-outs, buttons and images of a hand-written page body, in order. */
export function keptFragments(bodyHtml: string): KeptFragment[] {
  const fragments: KeptFragment[] = [];
  KEEP_OPEN.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = KEEP_OPEN.exec(bodyHtml))) {
    const start = m.index;
    let end: number;
    let kind: KeptFragment["kind"];
    if (m[0].startsWith("<img")) {
      end = start + m[0].length;
      kind = "image";
    } else if (m[0].startsWith("<figure")) {
      const close = bodyHtml.indexOf("</figure>", start);
      if (close < 0) continue;
      end = close + "</figure>".length;
      kind = "image";
    } else {
      // Walk to the matching </div>, counting any divs nested inside.
      let depth = 0;
      const tag = /<div\b|<\/div>/g;
      tag.lastIndex = start;
      end = -1;
      let t: RegExpExecArray | null;
      while ((t = tag.exec(bodyHtml))) {
        depth += t[0] === "</div>" ? -1 : 1;
        if (depth === 0) {
          end = t.index + t[0].length;
          break;
        }
      }
      if (end < 0) continue;
      kind = KEEP_KIND[m[1]];
    }
    const html = bodyHtml.slice(start, end);
    fragments.push({ id: `keep-${fragments.length + 1}`, kind, html, text: plainText(html.replace(/<img[^>]*\balt="([^"]*)"[^>]*>/g, " [image: $1] ")) });
    // Anything nested inside this fragment belongs to it.
    KEEP_OPEN.lastIndex = end;
  }
  return fragments;
}

function block(b: GeneratedBlock, isKnownPath: (path: string) => boolean, kept: KeptFragment[] = []): string {
  if (b.type === "keep") {
    const fragment = kept.find((k) => k.id === b.keepId);
    // A refreshed page must never silently lose a gallery or call-out, so this stops the build.
    if (!fragment) throw new Error(`a generated page asks to keep block "${b.keepId}", but the page it refreshes has no such block`);
    return `      ${fragment.html}`;
  }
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
  if (b.type === "productImage") {
    const image = productImage(b.productId ?? "");
    return `      <figure class="page-figure">
        <a href="${esc(image.href)}"><img class="inline" src="${esc(image.src)}" srcset="${esc(webpSrcSet(image.src))}" sizes="(min-width: 760px) 720px, 100vw" width="${IMAGE_WIDTH}" height="${IMAGE_HEIGHT}" loading="lazy" decoding="async" alt="${esc(image.alt)}" /></a>
        <figcaption>${esc(image.caption)}</figcaption>
      </figure>`;
  }
  if (b.type === "diagram") {
    const diagram = drawDiagram(b.diagram ?? "", b.productIds ?? []);
    return `      <figure class="page-figure">
        ${diagram.svg}
      </figure>`;
  }
  return `      <p>${inline(b.text, isKnownPath)}</p>`;
}

/** Product photographs are all this size; the smaller WebP variants are chosen by the browser. */
export const IMAGE_WIDTH = 1200;
export const IMAGE_HEIGHT = 896;

/**
 * The catalogue photograph of a product, with alt text and caption built from the
 * catalogue so they always describe what is shown. Throws on an unknown ID.
 */
export function productImage(productId: string): { src: string; href: string; alt: string; caption: string } {
  const p = PRODUCTS.find((x) => x.id === productId);
  if (!p) throw new Error(`a generated page shows an image of "${productId}", but the catalogue has no product with that ID`);
  const colour = p.colorways.find((c) => (c.imageUrl ?? p.imageUrl) === p.imageUrl)?.name;
  const name = p.name.replace(/^The /, "");
  return {
    src: p.imageUrl,
    href: `/products/${p.slug}/`,
    alt: `${name} prayer mat${colour ? ` in ${colour}` : ""}`,
    caption: `${p.name}${colour ? `, ${colour}` : ""}`,
  };
}

/** The product photographs and diagrams of a page, in order. */
export function imageBlocks(c: GeneratedPageContent): { block: GeneratedBlock; heading: string; sectionText: string }[] {
  return c.sections.flatMap((s) =>
    s.blocks.filter((b) => b.type === "productImage" || b.type === "diagram").map((block) => ({ block, heading: s.heading, sectionText: [s.heading, ...s.blocks.flatMap(blockText)].join("\n") }))
  );
}

/** The text units of one block: its paragraph, its list items, or its table cells. An image has none. */
export const blockText = (b: GeneratedBlock): string[] =>
  b.type === "list" ? b.items : b.type === "table" ? (b.rows ?? []).flat() : b.type === "productImage" || b.type === "diagram" || b.type === "keep" ? [] : [b.text];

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

/**
 * @param originalBodyHtml  For a refreshed page: the body of the hand-written page it
 *                          replaces, from which its "keep" blocks are copied.
 */
export function toSeoPage(c: GeneratedPageContent, isKnownPath: (path: string) => boolean, originalBodyHtml?: string): SeoPage {
  const kept = originalBodyHtml ? keptFragments(originalBodyHtml) : [];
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
    // Share image: the first product photograph on the page, otherwise the site's default logo.
    image: c.sections.flatMap((s) => s.blocks).find((b) => b.type === "productImage" && PRODUCTS.some((p) => p.id === b.productId))
      ? productImage(c.sections.flatMap((s) => s.blocks).find((b) => b.type === "productImage")!.productId!).src
      : undefined,
    faqs: c.faqs.map((f) => ({ question: f.question, answer: withPrices(f.answer) })),
    bodyHtml: `
${c.sections
  .map((s) => `      <h2>${esc(s.heading)}</h2>\n${s.blocks.map((b) => block(b, isKnownPath, kept)).join("\n")}`)
  .join("\n\n")}
`,
  };
}
