/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Pages written by the daily generator (scripts/seo-daily/). They are stored as content
// in src/seo/generated/<slug>.json, never as HTML: this file builds the HTML and escapes
// every piece of text, so nothing the model wrote reaches the page unescaped.

import { esc } from "./escape";
import type { Faq, SeoPage } from "./types";

export interface GeneratedBlock {
  /** "paragraph" uses `text`; "list" uses `items`. */
  type: "paragraph" | "list";
  text: string;
  items: string[];
}

export interface GeneratedSection {
  heading: string;
  blocks: GeneratedBlock[];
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
}

export const generatedPath = (slug: string) => `/${slug}/`;

const INLINE = /\[([^\]]+)\]\((\/[^)\s]*)\)|\*\*([^*]+)\*\*/g;

/** Every internal link target written as [text](/path/) in a piece of text. */
export function linksIn(text: string): string[] {
  return [...text.matchAll(INLINE)].filter((m) => m[2] !== undefined).map((m) => m[2]);
}

/**
 * Escape text, turning [text](/path/) into a link and **text** into bold. A link whose
 * path is not a page on this site is rendered as plain text.
 */
function inline(text: string, isKnownPath: (path: string) => boolean): string {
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
  return `      <p>${inline(b.text, isKnownPath)}</p>`;
}

/** All visible text of a page, for word counts and fact checks. */
export function allText(c: GeneratedPageContent): string[] {
  return [
    c.title,
    c.description,
    c.h1,
    c.lede,
    ...c.sections.flatMap((s) => [s.heading, ...s.blocks.flatMap((b) => (b.type === "list" ? b.items : [b.text]))]),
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
    lede: c.lede,
    schema: "article",
    updated: c.updated,
    cardTitle: c.cardTitle,
    cardBlurb: c.cardBlurb,
    related: c.related,
    faqs: c.faqs,
    bodyHtml: `
${c.sections
  .map((s) => `      <h2>${esc(s.heading)}</h2>\n${s.blocks.map((b) => block(b, isKnownPath)).join("\n")}`)
  .join("\n\n")}
`,
  };
}
