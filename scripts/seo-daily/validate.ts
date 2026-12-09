// Structural checks for a generated page. Each check returns one row with what was
// measured, the limit and pass or fail, so the pull request table is built straight from
// the results. `problems` are the sentences fed back to the writer for its one retry.
//
// All limits come from config.json; banned phrases from banned-claims.json.

import { drawDiagram } from "../../src/seo/diagrams";
import { allText, generatedPath, imageBlocks, linksIn, priceTokens, productImage, type GeneratedPageContent } from "../../src/seo/generatedPage";
import { BANNED_CLAIMS, CONFIG } from "./config";

export interface CheckResult {
  /** Stable id, used by tests and by seo:check. */
  id: string;
  /** Row label in the report. */
  name: string;
  measured: string;
  limit: string;
  pass: boolean;
  problems: string[];
}

export interface CatalogueProduct {
  id: string;
  name: string;
  slug: string;
  price: number;
}

export interface ValidationContext {
  /** Paths a page may link to. */
  isLinkablePath: (path: string) => boolean;
  /** Every other page that exists or is waiting in an open pull request. */
  existing: { path: string; title: string; description?: string }[];
  products: CatalogueProduct[];
  /** Everything the shop itself states about its products, lower case. A banned phrase found here is allowed. */
  catalogueText: string;
  /** Existing pages that may be given a sentence linking to the new page. */
  linkSources: { path: string; headings: string[]; inboundCount: number }[];
  /** Section headings of the most recent generated pages, newest first. */
  recentPages: { path: string; headings: string[] }[];
  /** Size in bytes of an image file as served, or undefined when the file does not exist. */
  imageBytes: (src: string) => number | undefined;
  /**
   * When the page is a refresh of a hand-written page: the galleries, call-outs and
   * buttons of that page, each of which the refresh must carry over exactly once.
   * Undefined for a new page, which has nothing to keep.
   */
  keep?: { id: string; kind: string; text: string }[];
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

/** Share of topic words two phrases have in common (0 to 1). */
export function overlap(a: string, b: string): number {
  const x = keywords(a);
  const y = keywords(b);
  if (!x.size || !y.size) return 0;
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared / (x.size + y.size - shared);
}

export const wordCount = (c: GeneratedPageContent) => allText(c).join(" ").split(/\s+/).filter(Boolean).length;

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const range = (min: number, max: number) => `${min} to ${max}`;
const pct = (n: number) => `${Math.round(n * 100)}%`;

/** A dollar amount must be the price of a product named in the same paragraph. */
function priceProblems(units: string[], products: CatalogueProduct[]): string[] {
  const problems: string[] = [];
  for (const unit of units) {
    const amounts = [...unit.matchAll(/\$\s?(\d[\d,]*(?:\.\d+)?)/g)];
    if (!amounts.length) continue;
    const lower = unit.toLowerCase();
    const named = products.filter(
      (p) => lower.includes(p.name.toLowerCase().replace(/^the /, "")) || unit.includes(`/products/${p.slug}/`)
    );
    for (const m of amounts) {
      const amount = Number(m[1].replace(/,/g, ""));
      if (!named.length) {
        problems.push(`"${m[0]}" appears in a paragraph that names none of our products; a price may only be stated next to the product it belongs to`);
      } else if (!named.some((p) => p.price === amount)) {
        problems.push(`"${m[0]}" is not the price of ${named.map((p) => `${p.name} ($${p.price})`).join(" or ")}, named in the same paragraph`);
      }
    }
  }
  return problems;
}

/**
 * Banned phrases in the text. A phrase the shop's own catalogue states is allowed, except
 * in the groups listed in config `bannedClaimsNoException` (medical claims and rulings).
 */
export function bannedClaimHits(units: string[], catalogueText: string): { category: string; phrase: string }[] {
  const hits: { category: string; phrase: string }[] = [];
  const text = units.join("\n");
  for (const [category, patterns] of Object.entries(BANNED_CLAIMS)) {
    for (const pattern of patterns) {
      for (const m of text.matchAll(new RegExp(pattern, "gi"))) {
        const phrase = m[0].toLowerCase();
        // Medical and ruling language fails even when the catalogue uses the same words.
        const excused = !CONFIG.checks.bannedClaimsNoException.includes(category) && catalogueText.includes(phrase);
        if (!excused && !hits.some((h) => h.phrase === phrase)) hits.push({ category, phrase });
      }
    }
  }
  return hits;
}

/** Share of `headings` that have a near-identical heading in `other` (0 to 1). */
export function sharedHeadings(headings: string[], other: string[]): number {
  if (!headings.length) return 0;
  const matched = headings.filter((h) => other.some((o) => overlap(h, o) >= CONFIG.checks.sameness.headingMatch));
  return matched.length / headings.length;
}

export function runChecks(c: GeneratedPageContent, ctx: ValidationContext): CheckResult[] {
  const L = CONFIG.checks;
  const path = generatedPath(c.slug);
  const text = allText(c);
  const inbound = c.inboundLinks ?? [];
  const results: CheckResult[] = [];
  const add = (id: string, name: string, measured: string, limit: string, problems: string[]) =>
    results.push({ id, name, measured, limit, pass: problems.length === 0, problems });

  // Slug
  {
    const problems: string[] = [];
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(c.slug) || c.slug.length > L.slugMaxLength) {
      problems.push(`slug "${c.slug}" must be lowercase words joined by hyphens, at most ${L.slugMaxLength} characters`);
    }
    if (RESERVED.has(c.slug)) problems.push(`slug "${c.slug}" is reserved by the site`);
    if (ctx.existing.some((p) => p.path === path)) problems.push(`a page already exists at ${path}`);
    add("slug", "Slug", `${c.slug} (${c.slug.length} characters)`, `lowercase-hyphenated, at most ${L.slugMaxLength}, unused`, problems);
  }

  // Title and description
  add(
    "title-length",
    "Title length",
    `${c.title.length} characters`,
    range(L.titleMin, L.titleMax),
    c.title.length < L.titleMin || c.title.length > L.titleMax
      ? [`title is ${c.title.length} characters; it must be ${range(L.titleMin, L.titleMax)}`]
      : []
  );
  add(
    "description-length",
    "Meta description length",
    `${c.description.length} characters`,
    range(L.descriptionMin, L.descriptionMax),
    c.description.length < L.descriptionMin || c.description.length > L.descriptionMax
      ? [`description is ${c.description.length} characters; it must be ${range(L.descriptionMin, L.descriptionMax)}`]
      : []
  );
  {
    const twin = ctx.existing.find((p) => same(p.title, c.title));
    add("title-unique", "Title unique site-wide", twin ? `same as ${twin.path}` : "unique", "no other page has it", twin ? [`title is identical to the title of ${twin.path}`] : []);
    const twinD = ctx.existing.find((p) => p.description && same(p.description, c.description));
    add(
      "description-unique",
      "Meta description unique site-wide",
      twinD ? `same as ${twinD.path}` : "unique",
      "no other page has it",
      twinD ? [`description is identical to the description of ${twinD.path}`] : []
    );
  }

  // Length and structure
  {
    const words = wordCount(c);
    add("word-count", "Word count", `${words} words`, range(L.wordsMin, L.wordsMax), words < L.wordsMin || words > L.wordsMax ? [`page is ${words} words; it must be ${range(L.wordsMin, L.wordsMax)}`] : []);
  }
  {
    const problems: string[] = [];
    if (c.sections.length < L.sectionsMin) problems.push(`only ${c.sections.length} sections; at least ${L.sectionsMin} are needed`);
    for (const s of c.sections) {
      if (!s.heading.trim()) problems.push("a section has an empty heading");
      if (!s.blocks.length) problems.push(`section "${s.heading}" has no content`);
      for (const b of s.blocks) {
        if (b.type === "paragraph" && !b.text.trim()) problems.push(`section "${s.heading}" has an empty paragraph`);
        if (b.type === "list" && b.items.length < 2) problems.push(`a list in section "${s.heading}" has fewer than 2 items`);
        if (b.type === "table") {
          const rows = b.rows ?? [];
          if (rows.length < 2) problems.push(`a table in section "${s.heading}" needs a header row and at least one more row`);
          else if (rows.some((r) => r.length !== rows[0].length || r.length < 2)) problems.push(`a table in section "${s.heading}" has rows of different lengths, or fewer than 2 columns`);
        }
      }
    }
    add("sections", "Sections", `${c.sections.length}`, `at least ${L.sectionsMin}, none empty`, problems);
  }
  {
    const problems: string[] = [];
    if (c.faqs.length < L.faqsMin || c.faqs.length > L.faqsMax) problems.push(`${c.faqs.length} FAQs; ${range(L.faqsMin, L.faqsMax)} are needed`);
    for (const f of c.faqs) {
      if (!f.question.trim() || !f.answer.trim()) problems.push("an FAQ has an empty question or answer");
      // FAQ text is shown as plain text, so link or bold markup would appear literally.
      if (/\[[^\]]+\]\(|\*\*/.test(f.question + f.answer)) problems.push(`FAQ "${f.question}" contains link or bold markup; FAQs are plain text`);
    }
    add("faqs", "FAQs", `${c.faqs.length}`, `${range(L.faqsMin, L.faqsMax)}, plain text`, problems);
  }
  {
    const problems: string[] = [];
    for (const field of ["kicker", "h1", "lede", "cardTitle", "cardBlurb"] as const) {
      if (!c[field].trim()) problems.push(`${field} is empty`);
    }
    if (c.cardBlurb.length > L.cardBlurbMax) problems.push(`cardBlurb is ${c.cardBlurb.length} characters; the limit is ${L.cardBlurbMax}`);
    if (!c.targetQueries.length) problems.push("targetQueries is empty");
    add("fields", "Required fields", problems.length ? `${problems.length} problem(s)` : "all present", `all filled; card blurb at most ${L.cardBlurbMax} characters`, problems);
  }

  // Links
  {
    const links = [...new Set(text.flatMap(linksIn))];
    const problems: string[] = [];
    for (const link of links) {
      if (link === path) problems.push(`the page links to itself (${link})`);
      else if (!ctx.isLinkablePath(link)) problems.push(`link target ${link} is not a page on this site`);
    }
    if (links.length < L.internalLinksMin) problems.push(`${links.length} internal links in the text; at least ${L.internalLinksMin} are needed`);
    add("internal-links", "Internal links", `${links.length}`, `at least ${L.internalLinksMin}, all to real pages`, problems);
  }
  {
    const problems: string[] = [];
    if (c.related.length < L.relatedMin || c.related.length > L.relatedMax) problems.push(`related has ${c.related.length} paths; it needs ${range(L.relatedMin, L.relatedMax)}`);
    for (const r of c.related) {
      if (r === path || !ctx.isLinkablePath(r)) problems.push(`related path ${r} is not another page on this site`);
    }
    add("related", "Related pages", `${c.related.length}`, `${range(L.relatedMin, L.relatedMax)}, all real pages`, problems);
  }
  {
    const problems: string[] = [];
    if (inbound.length > L.inboundLinksMax) problems.push(`${inbound.length} inbound links; the limit is ${L.inboundLinksMax}`);
    if (new Set(inbound.map((l) => l.from)).size < inbound.length) problems.push("two inbound links are on the same existing page; use each page once");
    for (const l of inbound) {
      const source = ctx.linkSources.find((s) => s.path === l.from);
      if (!source || l.from === path) {
        problems.push(`inbound link: ${l.from} is not an existing guide page`);
        continue;
      }
      if (!source.headings.some((h) => same(h, l.afterHeading))) {
        problems.push(`inbound link: ${l.from} has no section headed "${l.afterHeading}"; its sections are: ${source.headings.join(" / ")}`);
      }
      if (source.inboundCount >= L.inboundPerPageMax) problems.push(`inbound link: ${l.from} already carries ${source.inboundCount} added links; choose another page or none`);
      const targets = linksIn(l.sentence);
      if (targets.length !== 1 || targets[0] !== path) problems.push(`inbound link on ${l.from}: the sentence must contain exactly one link, to ${path}`);
      if (l.sentence.length < L.inboundSentenceMin || l.sentence.length > L.inboundSentenceMax) {
        problems.push(`inbound link on ${l.from}: the sentence is ${l.sentence.length} characters; it must be ${range(L.inboundSentenceMin, L.inboundSentenceMax)}`);
      }
    }
    add("inbound-links", "Links from older pages", `${inbound.length}`, `0 to ${L.inboundLinksMax}, one per page, each in a real section`, problems);
  }

  // Topic overlap (cheap word test; the intent comparison is a separate stage)
  {
    let closest = { path: "", score: 0 };
    for (const p of ctx.existing) {
      const score = Math.max(overlap(c.title.split("|")[0], p.title.split("|")[0]), p.path.startsWith("/") ? overlap(c.slug, p.path) : 0);
      if (score > closest.score) closest = { path: p.path, score };
    }
    add(
      "topic-overlap",
      "Topic overlap (shared words)",
      closest.path ? `${pct(closest.score)} with ${closest.path}` : "0%",
      `under ${pct(L.topicWordOverlapMax)}`,
      closest.score >= L.topicWordOverlapMax ? [`topic is too close to the existing page ${closest.path}; pick a different topic`] : []
    );
  }

  // Facts
  const units = [...text, ...inbound.map((l) => l.sentence)];
  {
    // Prices should be {{price:id}} placeholders, filled from the catalogue at build time.
    // An amount typed into the text is still allowed, but only next to its own product.
    const problems = priceProblems(units, ctx.products);
    const amounts = units.join("\n").match(/\$\s?\d[\d,]*(?:\.\d+)?/g) ?? [];
    const tokens = units.flatMap(priceTokens);
    for (const field of ["title", "description", "h1", "cardTitle", "cardBlurb"] as const) {
      if (priceTokens(c[field]).length) problems.push(`${field} contains a price placeholder; prices may only appear in the lede, the body text and FAQ answers`);
    }
    add(
      "price",
      "Prices",
      `${tokens.length} from the catalogue at build time${tokens.length ? ` (${[...new Set(tokens)].join(", ")})` : ""}; ${amounts.length ? `${amounts.length} typed into the text: ${[...new Set(amounts)].join(", ")}` : "none typed into the text"}`,
      "placeholders only; a typed amount must match the product named in the same paragraph",
      problems
    );
  }
  {
    // Catalogue IDs: what the page says it refers to must match what it links to and prices.
    const ids = c.productIds;
    const catalogue = new Map(ctx.products.map((p) => [p.id, p]));
    const linked = ctx.products.filter((p) => [...units.flatMap(linksIn), ...c.related].includes(`/products/${p.slug}/`));
    const priced = [...new Set(units.flatMap(priceTokens))];
    const problems: string[] = [];
    for (const id of priced) {
      if (!catalogue.has(id)) problems.push(`{{price:${id}}} names no product; the catalogue IDs are ${[...catalogue.keys()].join(", ")}`);
    }
    if (ids) {
      for (const id of ids) {
        if (!catalogue.has(id)) problems.push(`productIds lists "${id}", which is not a catalogue ID (${[...catalogue.keys()].join(", ")})`);
      }
      for (const p of linked) {
        if (!ids.includes(p.id)) problems.push(`the page links to /products/${p.slug}/ but productIds does not list its ID, "${p.id}"`);
      }
      for (const id of priced) {
        if (catalogue.has(id) && !ids.includes(id)) problems.push(`the page shows the price of "${id}" but productIds does not list it`);
      }
      for (const id of ids) {
        const p = catalogue.get(id);
        if (p && !linked.includes(p) && !priced.includes(id) && !units.join("\n").toLowerCase().includes(p.name.toLowerCase().replace(/^the /, ""))) {
          problems.push(`productIds lists "${id}" but the page never names, links or prices that product`);
        }
      }
    }
    add(
      "product-ids",
      "Catalogue IDs",
      ids ? (ids.length ? ids.join(", ") : "none referenced") : "not recorded (page predates this field)",
      "every product link and price belongs to a listed catalogue ID",
      problems
    );
  }
  {
    const hits = bannedClaimHits(units, ctx.catalogueText);
    add(
      "banned-claims",
      "Banned claims",
      hits.length ? hits.map((h) => `"${h.phrase}" (${h.category})`).join(", ") : "none found",
      "none, unless the catalogue states it (medical and ruling phrases never)",
      hits.map((h) => `"${h.phrase}" is a ${h.category} claim that our catalogue does not make; remove it`)
    );
  }

  // Kept blocks: a refresh carries over every gallery, call-out and button of the page it
  // replaces, each exactly once. A new page has none.
  {
    const used = c.sections.flatMap((s) => s.blocks).filter((b) => b.type === "keep").map((b) => b.keepId ?? "");
    const expected = ctx.keep ?? [];
    const problems: string[] = [];
    for (const k of expected) {
      const n = used.filter((id) => id === k.id).length;
      if (n === 0) problems.push(`the ${k.kind} "${k.id}" of the current page is missing (${k.text.slice(0, 60)}...); every one must be kept`);
      if (n > 1) problems.push(`the ${k.kind} "${k.id}" is placed ${n} times; place it once`);
    }
    for (const id of new Set(used)) {
      if (!expected.some((k) => k.id === id)) problems.push(ctx.keep ? `"${id}" is not a block of the current page; the blocks to keep are ${expected.map((k) => k.id).join(", ") || "none"}` : `a new page cannot use a "keep" block ("${id}")`);
    }
    add(
      "kept-blocks",
      "Galleries and call-outs kept",
      expected.length ? `${expected.filter((k) => used.includes(k.id)).length} of ${expected.length}` : used.length ? `${used.length} keep block(s) on a page with nothing to keep` : "nothing to keep",
      "every gallery, call-out and button of the page being refreshed, exactly once",
      problems
    );
  }

  // Images: zero is a valid outcome. Each one must exist, be small enough, and show a
  // product the section it sits in is actually about.
  {
    const images = imageBlocks(c);
    const problems: string[] = [];
    const shown: string[] = [];
    if (images.length > CONFIG.images.maxPerPage) problems.push(`${images.length} images; a page may hold at most ${CONFIG.images.maxPerPage}`);
    for (const { block: b, heading, sectionText } of images) {
      const named = (id: string) => {
        const p = ctx.products.find((x) => x.id === id);
        return Boolean(p && (sectionText.toLowerCase().includes(p.name.toLowerCase().replace(/^the /, "")) || sectionText.includes(`/products/${p.slug}/`)));
      };
      if (b.type === "productImage") {
        const id = b.productId ?? "";
        if (!ctx.products.some((p) => p.id === id)) {
          problems.push(`an image in "${heading}" shows "${id}", which is not a catalogue ID`);
          continue;
        }
        const image = productImage(id);
        const bytes = ctx.imageBytes(image.src);
        shown.push(`photo of ${id}${bytes === undefined ? "" : ` (${Math.round(bytes / 1024)} KB)`}`);
        if (bytes === undefined) problems.push(`the image file for "${id}" (${image.src}) does not exist`);
        else if (bytes > CONFIG.images.maxBytes) problems.push(`the image for "${id}" is ${Math.round(bytes / 1024)} KB; the limit is ${Math.round(CONFIG.images.maxBytes / 1024)} KB`);
        if (!image.alt.trim()) problems.push(`the image for "${id}" has no alt text`);
        if (!named(id)) problems.push(`the section "${heading}" shows a photo of "${id}" but does not discuss that product; show a product only where it is discussed`);
        if (c.productIds && !c.productIds.includes(id)) problems.push(`the page shows a photo of "${id}" but productIds does not list it`);
      } else {
        const ids = b.productIds ?? [];
        shown.push(`${b.diagram} diagram of ${ids.join(", ")}`);
        try {
          drawDiagram(b.diagram ?? "", ids);
        } catch (e) {
          problems.push(`diagram in "${heading}": ${e instanceof Error ? e.message : String(e)}`);
          continue;
        }
        if (!ids.some(named)) problems.push(`the section "${heading}" has a ${b.diagram} diagram but names none of the products it compares`);
      }
    }
    add("images", "Images", shown.length ? shown.join("; ") : "none", `0 to ${CONFIG.images.maxPerPage}; each exists, is under ${Math.round(CONFIG.images.maxBytes / 1024)} KB, has alt text and dimensions, and shows a product its section discusses`, problems);
  }

  // Sameness
  {
    const headings = c.sections.map((s) => s.heading);
    let worst = { path: "", share: 0 };
    for (const p of ctx.recentPages.slice(0, L.sameness.lastPages)) {
      const share = sharedHeadings(headings, p.headings);
      if (share > worst.share) worst = { path: p.path, share };
    }
    add(
      "sameness",
      "Sameness of headings",
      worst.path ? `${pct(worst.share)} of headings match ${worst.path}` : "no matching headings",
      `under ${pct(L.sameness.sharedHeadingsMax)} against the last ${L.sameness.lastPages} generated pages`,
      worst.share >= L.sameness.sharedHeadingsMax
        ? [`${pct(worst.share)} of the section headings nearly repeat those of ${worst.path}; structure this page around its own question`]
        : []
    );
  }

  return results;
}

/** Problems from every failed check, as sentences for the writer. */
export const problemsOf = (results: CheckResult[]) => [...new Set(results.flatMap((r) => r.problems))];
