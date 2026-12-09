// A page split into the parts a reader sees, for before/after comparisons in reports.

import type { SeoPage } from "../../src/seo/types";
import { structuredText } from "./evaluate";

/** A page's parts as the reader sees them: title and description, intro, each section, and the FAQs. */
export function pageParts(page: SeoPage): { heading: string; text: string }[] {
  const body = structuredText(page.bodyHtml);
  const sections = body
    .split(/^## /m)
    .slice(1)
    .map((s) => {
      const end = s.indexOf("\n") < 0 ? s.length : s.indexOf("\n");
      return { heading: s.slice(0, end).trim(), text: s.slice(end).trim() };
    });
  const intro = body.split(/^## /m)[0].trim();
  return [
    { heading: "Title and description", text: `Title: ${page.title}\nDescription: ${page.description}` },
    { heading: "Heading and intro", text: [`# ${page.h1}`, page.lede, intro].filter(Boolean).join("\n\n") },
    ...sections,
    ...(page.faqs.length ? [{ heading: "Frequently asked questions", text: page.faqs.map((f) => `Q: ${f.question}\nA: ${f.answer}`).join("\n\n") }] : []),
  ];
}
