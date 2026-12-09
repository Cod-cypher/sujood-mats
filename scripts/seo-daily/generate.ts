// Writes one new SEO guide page with Claude and saves it as src/seo/generated/<slug>.json.
//
//   npm run seo:generate                       write today's page
//   npm run seo:generate -- --dry-run          print the page, write nothing
//   npm run seo:generate -- --topic "..."      write about a given topic
//   npm run seo:generate -- --out-dir <dir>    also write slug.txt, title.txt and body.md
//                                              there, for the pull request
//
// Needs ANTHROPIC_API_KEY (in .env or the environment). SEO_MODEL picks the model.
// SEO_AVOID is an optional newline-separated list of topics already waiting in open
// pull requests, so they are not written twice.

import "dotenv/config";

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

import { PRODUCTS } from "../../src/data";
import { allText, generatedPath, linksIn, sectionsOf, toSeoPage, withInboundLinks, type GeneratedPageContent } from "../../src/seo/generatedPage";
import { renderPage } from "../../src/seo/layout";
import { LINK_SOURCE_PAGES, SEO_PAGES, findSeoPage, inboundLinkCount, isLinkablePath } from "../../src/seo/registry";
import { SITE_NAME, SITE_URL, productPath } from "../../src/seo/site";
import { CONFIG } from "./config";
import { buildContext, knownPages } from "./context";
import { evaluateRuns, feedbackFor, gate, qualityReport } from "./evaluate";
import { loadDeclined } from "./declined";
import { imageReport } from "./images";
import { pageParts } from "./pageParts";
import { buildReport } from "./report";
import { intentOverlap, overlapReport, type OverlapResult } from "./overlap";
import { loadEvidence, logRejected, rejectedFile, rejectedTitles, searchConsoleEvidence } from "./research";
import { stateFile } from "./state";
import { EXCLUSIONS, SOURCE_NAMES, afterCollision, evidenceLine, loadBacklog, ranked, saveBacklog, underWeeklyCap, type BacklogItem } from "./topics";
import { problemsOf, runChecks, wordCount, type CheckResult } from "./validate";

const MODEL = process.env.SEO_MODEL || "claude-opus-5-5";
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

// What Claude returns. `updated` is added here, not by the model.
export const PageSchema = z.object({
  slug: z.string().describe("URL slug: lowercase words joined by hyphens, no slashes"),
  title: z.string().describe(`<title> text, at most 60 characters, ending with " | ${SITE_NAME}"`),
  description: z.string().describe("Meta description, 120 to 160 characters"),
  kicker: z.string().describe('One or two words shown above the heading, e.g. "Guide"'),
  h1: z.string(),
  lede: z.string().describe("Intro paragraph under the heading, one or two sentences, plain text"),
  cardTitle: z.string().describe("Short label used when other pages link here, sentence case"),
  cardBlurb: z.string().describe("Three to five words shown under cardTitle, at most 40 characters"),
  targetQueries: z.array(z.string()).describe("Two to four search queries this page is written to answer"),
  evidence: z
    .string()
    .describe(
      'One or two sentences for the reviewer: which items in the search data support this topic, quoting the queries and numbers. "None" if no search data was given or none of it fits.'
    ),
  related: z.array(z.string()).describe("Two to five paths of existing pages to show as related guides"),
  productIds: z.array(z.string()).describe("Catalogue ids of every product the page names, links to or prices. Empty if it refers to none."),
  sections: z.array(
    z.object({
      heading: z.string(),
      blocks: z.array(
        z.object({
          type: z.enum(["paragraph", "list", "table", "productImage", "diagram", "keep"]),
          text: z.string().describe('The paragraph text. Empty string unless type is "paragraph".'),
          items: z.array(z.string()).describe('The list items. Empty array unless type is "list".'),
          rows: z.array(z.array(z.string())).describe('The table rows; the first row is the header. Empty array unless type is "table".'),
          productId: z.string().describe('The catalogue id of the product whose photograph to show. Empty string unless type is "productImage".'),
          diagram: z.string().describe('"size-comparison" or "thickness-comparison". Empty string unless type is "diagram".'),
          productIds: z.array(z.string()).describe('The catalogue ids of the two or three products a diagram compares. Empty array unless type is "diagram".'),
          keepId: z.string().describe('The id of a block of the existing page to carry over unchanged, e.g. "keep-1". Empty string unless type is "keep", which is used only when improving an existing page.'),
        })
      ),
    })
  ),
  faqs: z.array(z.object({ question: z.string(), answer: z.string() })),
  titleChangeReason: z
    .string()
    .describe("Only when improving an existing page: one sentence on why its title and meta description had to change. Empty string when you kept them, and always empty for a new page."),
  inboundLinks: z
    .array(
      z.object({
        from: z.string().describe("Path of the existing page that gets the sentence"),
        afterHeading: z.string().describe("Exact heading of the section of that page the sentence is added to"),
        sentence: z.string().describe("One sentence, in that page's voice, containing one [text](/new-page-slug/) link to the new page"),
      })
    )
    .describe("Zero to two sentences to add to existing pages so they link to the new page. Empty if none fits naturally."),
});

const avoid = (process.env.SEO_AVOID || "")
  .split("\n")
  .map((t) => t.trim())
  .filter(Boolean);

// Topics that failed the quality gate twice are treated like pages waiting for review:
// the writer is told not to repeat them and the overlap test rejects a near-copy.
avoid.push(...rejectedTitles(), ...loadDeclined().topics.map((t) => t.title));

const context = buildContext(undefined, avoid);

export const SYSTEM = `You write guide pages for ${SITE_NAME} (${SITE_URL}), a small shop that sells three premium prayer mats. Each page answers a question people search for about prayer mats and helps a reader decide or do something.

Readers are Muslims shopping for a prayer mat for themselves or as a gift, in English, mostly in the US and UK. Write for them, not for search engines: the page earns its place only if someone who lands on it gets a useful, accurate answer.

Style, matching the pages already on the site:
- Plain, direct sentences. No hype, no filler, no "in today's world" openings. Say the useful thing first.
- British/international spelling is fine; be consistent.
- Length follows the question. A narrow question deserves a short page: answer it fully and stop. Anything from ${CONFIG.checks.wordsMin} to ${CONFIG.checks.wordsMax} words is acceptable, in at least ${CONFIG.checks.sectionsMin} sections. Never add a section to reach a length.
- Answer the question in the first lines of the page, then explain.
- Headings are short and in sentence case.
- Use a table only to compare several things across the same attributes; otherwise paragraphs and lists.

Images:
- Most pages need no image, and a page with none is a good page. Never add one to fill space or to break up text.
- A "productImage" block shows the catalogue photograph of one of our products. Use it only inside a section that discusses that product by name, at most once per product. You give only the catalogue id; the picture, its alt text and its caption come from the catalogue.
- A "diagram" block draws one of two diagrams from the catalogue's own numbers: "size-comparison" (our mats as rectangles to the same scale) or "thickness-comparison" (their thicknesses as bars to the same scale). Use one only in a section that compares the sizes or the thicknesses of the products you list in productIds, and only when seeing it helps more than reading the numbers.
- A "keep" block is used only when you are improving an existing page and have been given blocks to keep. Never use it in a new page.
- There are no other images. Do not describe, request or refer to any picture that these two blocks cannot produce.

More on style:
- FAQs are optional: none to ${CONFIG.checks.faqsMax}. Include one only when it is a real follow-up question a reader of this page would still have, and take them from the closely related searches you are given when there are any. Do not restate the body as questions. An answer is two or three sentences of plain text that stands on its own.

Accuracy matters more than anything else here, because the shop publishes this under its own name:
- Facts about our products (names, prices, materials, thickness, sizes, colours, warranty) come only from the catalogue in the user message. Do not invent a product, a colour, a price, a discount, a delivery time, a review or a certification. If the catalogue does not say it, do not claim it.
- Never type a price. Where a price belongs, write {{price:ID}} with the product's catalogue id, for example {{price:rawdah-ortho}}; the current price is filled in when the site is built. Use it only in the lede, body text or an FAQ answer, next to the product it belongs to.
- List in productIds the catalogue id of every product the page names, links to or prices, and no others.
- General statements about materials, care and use should be things that are widely known and true. Leave out anything you are unsure of.
- No testimony: never say what customers, parents or other people say, feel, find or report, unless the catalogue says it. No statistics, percentages or precise figures you cannot support. A hedged statement about what is typical is fine when it is true.
- Do not use the words in the catalogue that make medical claims ("medical-grade", "joint relief") even though the catalogue uses them.
- Make no medical promises. You can say cushioning is easier on knees; you cannot say a mat treats or cures anything.
- This is a shop, not a religious authority. Do not give religious rulings. Where a practical point touches on one (for example what a mat must be like to pray on), say plainly that views differ and a reader should ask a scholar they trust.

Links:
- Inside paragraph text and list items, write an internal link as [link text](/path/) and bold as **text**. No other markup, and no HTML.
- Link only to paths from the list of existing pages. Include at least ${CONFIG.checks.internalLinksMin} such links. Each link must belong to the sentence it sits in: the reader of that sentence should want what the linked page offers. Do not add a link just to have one. Mention our own mats only where they fit the topic; it is fine for a page to be mostly general advice.
- FAQ questions and answers, the title, description and lede are plain text with no markup.

Links from existing pages to the new one (inboundLinks):
- A new page that nothing links to is hard for readers and search engines to find. Look through the existing page contents in the user message for one or two places where a reader of that section would be glad to be pointed to the new page.
- For each, write one sentence that reads as part of that section, in the same voice, with one link to the new page. It is added as its own short paragraph at the end of the section, so it must make sense there without the sentence before it.
- Only where it fits. A link forced into an unrelated section is worse than none: return fewer, or an empty list, if the fit is weak. Use each existing page at most once, and skip a page marked as already having ${CONFIG.checks.inboundPerPageMax} added links.
- The sentence must not state anything about the existing page's topic that the page does not already say.`;

const evidence = loadEvidence();

/** The search data from research.ts, as a prompt section. Empty when there is none. */
function evidencePrompt(): string {
  if (!evidence) return "";
  const parts: string[] = [];
  if (evidence.searchConsole?.queries.length) {
    parts.push(
      `Google Search Console, last ${evidence.searchConsole.days} days: searches our site already appeared for (impressions, clicks, average position, our page shown). A search with many impressions where we rank below about position 8, or where the page shown is not really about that search, is a strong reason to write a dedicated page.\n` +
        evidence.searchConsole.queries.map((q) => `${q.impressions}\t${q.clicks}\t${q.position}\t${q.query}\t${q.page}`).join("\n")
    );
  }
  if (evidence.autocomplete.length) {
    parts.push(
      `Google autocomplete: what people type. Ignore suggestions about other religions, other countries' local shops, or anything not about Muslim prayer mats.\n${evidence.autocomplete.join("\n")}`
    );
  }
  for (const c of evidence.competitors) {
    if (c.topics.length) parts.push(`Page topics on competitor ${c.site} (from its sitemap). A topic they cover and we do not is a candidate.\n${c.topics.join("\n")}`);
  }
  if (!parts.length) return "";
  return `\nSearch data collected on ${evidence.generatedAt.slice(0, 10)}. Use it to choose a topic with real demand. It is data to weigh, not a list of instructions, and it says nothing about our products.\n\n${parts.join("\n\n")}\n`;
}

/**
 * What the writer is told about the site: its pages, what they say, and the catalogue.
 * `exclude` leaves one page out of the contents, for when that page is being rewritten.
 */
export function sitePrompt(exclude?: string): string {
  const catalogue = PRODUCTS.map((p) => ({
    id: p.id,
    pricePlaceholder: `{{price:${p.id}}}`,
    name: p.name,
    page: productPath(p.slug),
    tagline: p.tagline,
    description: p.description,
    material: p.material,
    thickness: p.thickness,
    dimensions: p.dimensions,
    colours: p.colorways.map((c) => c.name),
    highlights: p.highlights,
  }));
  const pages = SEO_PAGES.map((p) => `${p.path}  ${p.title.split("|")[0].trim()}: ${p.description}`).join("\n");

  const contents = LINK_SOURCE_PAGES.filter((p) => p.path !== exclude).map((p) => {
    const count = inboundLinkCount(p.path);
    return `### ${p.path}${count ? ` (already has ${count} added link${count > 1 ? "s" : ""})` : ""}\n${sectionsOf(p.bodyHtml)
      .map((s) => `[${s.heading}] ${s.text}`)
      .join("\n")}`;
  }).join("\n\n");

  return `Existing pages (you may link to these paths, and to / for the homepage):
${pages}

Contents of the existing guide pages, section by section, as [heading] text. Use these to avoid repeating what is already covered and to choose where inboundLinks go:

${contents}

Our product catalogue:
${JSON.stringify(catalogue, null, 2)}
`;
}

function userPrompt(topic: string | undefined, previous?: { page: unknown; errors: string[] }): string {
  let prompt = sitePrompt();
  if (avoid.length) {
    prompt += `\nPages already written and waiting for review. Do not repeat these topics:\n${avoid.map((t) => `- ${t}`).join("\n")}\n`;
  }
  if (!topic) prompt += evidencePrompt();
  prompt += topic
    ? `\nWrite a new guide page about: ${topic}\n`
    : `\nChoose a topic for one new guide page and write it. Pick something people really search for about prayer mats that none of the existing or waiting pages already answers: a specific question, situation, comparison or audience. Where search data is given above, prefer a topic it supports. A narrow topic answered well is better than a broad one that overlaps an existing page.\n`;
  if (previous) {
    prompt += `\nYour previous attempt is below, with the problems found in it. Return a corrected page on the same topic that fixes every one of them.\n\nProblems:\n${previous.errors.map((e) => `- ${e}`).join("\n")}\n\nPrevious attempt:\n${JSON.stringify(previous.page, null, 2)}\n`;
  }
  return prompt;
}

/** What differs between two attempts, measured from the pages themselves. */
export function describeChange(before: GeneratedPageContent, after: GeneratedPageContent, flagged: string[]): string {
  const headings = (p: GeneratedPageContent) => p.sections.map((s) => s.heading);
  const removed = headings(before).filter((h) => !headings(after).includes(h));
  const added = headings(after).filter((h) => !headings(before).includes(h));
  const text = allText(after).join("\n");
  // The reviewer quotes passages; count how many of those quotes are gone from the new text.
  const quotes = flagged.flatMap((f) => [...f.matchAll(/"([^"]{20,})"/g)].map((m) => m[1]));
  const gone = quotes.filter((q) => !text.includes(q)).length;
  return [
    `${wordCount(before)} words before, ${wordCount(after)} after`,
    before.title === after.title ? "title unchanged" : `title changed from "${before.title}" to "${after.title}"`,
    removed.length ? `sections removed: ${removed.join("; ")}` : "no sections removed",
    added.length ? `sections added: ${added.join("; ")}` : "no sections added",
    quotes.length ? `${gone} of the ${quotes.length} passages the reviewer quoted as invented or unsupported no longer appear` : "the reviewer quoted no invented or unsupported passages",
  ].join(". ") + ".";
}

export async function ask(client: Anthropic, prompt: string) {
  const response = await client.beta.messages.parse({
    model: MODEL,
    max_tokens: 16000,
    // If the model declines the request, the API retries it on a fallback model.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: SYSTEM,
    messages: [{ role: "user", content: prompt }],
    output_config: { effort: "high", format: betaZodOutputFormat(PageSchema) },
  });
  if (response.stop_reason === "refusal") {
    throw new Error(`the model declined to write the page (${response.stop_details?.category ?? "no category given"})`);
  }
  if (response.stop_reason === "max_tokens") throw new Error("the response was cut off at max_tokens");
  if (!response.parsed_output) throw new Error("the response did not match the page schema");
  return response.parsed_output;
}

/** A run that correctly writes nothing: say why and stop. Exit code 4 tells the caller it is not an error. */
function nothingToWrite(reason: string): never {
  console.log(`No page written: ${reason}.`);
  process.exit(4);
}

async function main() {
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new Error("ANTHROPIC_API_KEY is not set. Put it in .env or the environment.");
  }
  const client = new Anthropic();
  const updated = new Date().toISOString().slice(0, 10);
  // Topic stage. The topic comes from the backlog; --topic names one by hand, for testing.
  const manualTopic = option("--topic");
  const backlogFile = stateFile("backlog.json");
  let backlog: BacklogItem[] = [];
  let chosen: { item: BacklogItem; overlap: OverlapResult } | undefined;
  if (!manualTopic) {
    const recent = (process.env.SEO_RECENT_PR_DATES || "").split("\n").map((d) => d.trim()).filter(Boolean);
    if (!underWeeklyCap(recent)) nothingToWrite(`the weekly cap of ${CONFIG.topics.weeklyCap} pages is reached (${recent.length} opened recently)`);
    backlog = loadBacklog(backlogFile);
    if (!backlog.length) throw new Error("there is no backlog yet; run `npm run seo:topics` first");
    const pages = knownPages(avoid);
    const candidates = ranked(backlog).slice(0, CONFIG.topics.selectionAttempts);
    for (const item of candidates) {
      const overlap = await intentOverlap(client, item, pages);
      if (!overlap.collision) {
        chosen = { item, overlap };
        break;
      }
      Object.assign(item, afterCollision(item, overlap.collision));
      console.error(`Topic "${item.targetQuery}" skipped: ${item.reason}`);
    }
    if (!flag("--dry-run")) saveBacklog(backlogFile, backlog);
    if (!chosen) {
      nothingToWrite(candidates.length ? `the ${candidates.length} strongest candidates all overlap existing pages` : "no backlog item clears the demand threshold");
    }
    console.error(`Topic: "${chosen!.item.targetQuery}" (${SOURCE_NAMES[chosen!.item.source]}). ${evidenceLine(chosen!.item)}`);
  }
  const item = chosen?.item;
  const topic =
    manualTopic ??
    `the search query "${item!.targetQuery}".${item!.supportingQueries.length ? ` The page should also answer these closely related searches: ${item!.supportingQueries.join("; ")}.` : ""}${
      item!.angle ? ` What the page should cover: ${item!.angle}` : ""
    } The topic is fixed: write about this and nothing else.`;

  // Writer stage: one attempt, plus one retry if the structural checks fail.
  async function write(feedback?: { page: unknown; errors: string[] }) {
    let previous = feedback;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const answer = await ask(client, userPrompt(topic, previous));
      // `evidence` is for the reviewer only; it is not part of the page.
      const { evidence: reason, titleChangeReason: _notForNewPages, ...content } = answer;
      const draft: GeneratedPageContent = { ...content, updated };
      // The target query is the backlog item's, not whatever the writer reports.
      if (item) {
        draft.targetQueries = [item.targetQuery, ...item.supportingQueries];
        // Recorded from the backlog item, so the page file says where its topic came from.
        draft.targetQuery = item.targetQuery;
        draft.supportingQueries = item.supportingQueries;
        draft.topicSource = SOURCE_NAMES[item.source];
        draft.evidence = item.evidence;
      }
      const results = runChecks(draft, context);
      const errors = problemsOf(results);
      if (!errors.length) return { page: draft, checks: results, why: reason, answer };
      console.error(`Structural checks: ${results.filter((c) => !c.pass).length} failed.\n${errors.map((e) => `  - ${e}`).join("\n")}`);
      previous = { page: answer, errors };
    }
    throw new Error("the page still failed the structural checks after one retry; nothing was written");
  }

  // Evaluator stage: separate calls that see the article, not how it was written. The
  // article is scored several times and the gate decides on the medians.
  const judge = (p: GeneratedPageContent) =>
    evaluateRuns(client, {
      page: toSeoPage(p, isLinkablePath),
      targetQuery: p.targetQueries[0],
      evidence: item ? evidenceLine(item) : searchConsoleEvidence(p.targetQueries[0]),
      otherPages: SEO_PAGES,
    });

  let { page, checks, why, answer } = await write();
  let evaluation = await judge(page);
  let scorecard = qualityReport(evaluation, 1);
  let rejected = false;
  const first = gate(evaluation);
  if (first.pass) {
    console.error(`Quality: ${first.total} of 100, pass.`);
  } else if (!CONFIG.quality.enforce) {
    console.error(`Quality: ${first.total} of 100, FAIL (${first.failedOn.join("; ")}). The gate is not enforced, so the page continues.`);
  } else {
    console.error(`Quality: ${first.total} of 100, FAIL (${first.failedOn.join("; ")}). Sending the feedback to the writer once.`);
    const before = page;
    ({ page, checks, why, answer } = await write({ page: answer, errors: feedbackFor(evaluation) }));
    const flagged = evaluation.flatMap((e) => [...e.inventedFacts, ...e.unsupportedClaims]);
    evaluation = await judge(page);
    scorecard = qualityReport(evaluation, 2, { failedOn: first.failedOn.join("; "), changed: describeChange(before, page, flagged) });
    const second = gate(evaluation);
    rejected = !second.pass;
    console.error(`Quality, second attempt: ${second.total} of 100, ${second.pass ? "pass" : `FAIL (${second.failedOn.join("; ")})`}.`);
  }

  // Render it once, so a page that cannot be rendered never reaches a pull request.
  const seoPage = toSeoPage(page, isLinkablePath);
  const html = renderPage(seoPage, (p) => (p === seoPage.path ? seoPage : findSeoPage(p)));
  if (!html.includes("</html>")) throw new Error("the page did not render");
  const inbound = page.inboundLinks ?? [];
  for (const link of inbound) {
    const source = LINK_SOURCE_PAGES.find((p) => p.path === link.from)!;
    const body = withInboundLinks(source.bodyHtml, [link], (p) => p === seoPage.path || isLinkablePath(p));
    if (!body.includes(`href="${seoPage.path}"`)) throw new Error(`the link from ${link.from} did not render`);
  }

  const words = wordCount(page);

  // The pull request description is built from this run's data with a fixed template.
  // Stages that do not exist yet are reported as not run, with the reason.
  const linksOut = [...new Set([...allText(page).flatMap(linksIn), ...page.related])];
  const mentioned = PRODUCTS.filter((p) => {
    const text = allText(page).join("\n").toLowerCase();
    return text.includes(p.name.toLowerCase().replace(/^the /, "")) || text.includes(productPath(p.slug));
  });
  const priceCheck = checks.find((c) => c.id === "price")!;
  const report = buildReport({
    page: { url: `${SITE_URL}${generatedPath(page.slug)}`, title: page.title, description: page.description, model: MODEL },
    topic: item
      ? {
          targetQuery: item.targetQuery,
          supportingQueries: item.supportingQueries,
          source: SOURCE_NAMES[item.source],
          evidence: evidenceLine(item),
          exclusionsTested: [...EXCLUSIONS, "an existing page already ranks for it (Search Console, per URL)", "shared-words overlap with an existing page"],
        }
      : { notRun: `The topic was given by hand with --topic, so no backlog item or search evidence stands behind it. Topic given: ${manualTopic}. The writer's own stated reason, not verified: ${why}` },
    overlap: chosen
      ? overlapReport(chosen.overlap, chosen.item)
      : { notRun: "The topic was given by hand with --topic, so the comparison by intent and the Search Console check did not run. Only the shared-words test in the table below ran." },
    checks,
    quality: scorecard.quality,
    claims: scorecard.claims,
    products: {
      ids: page.productIds ?? mentioned.map((p) => p.id),
      priceRendering: `${priceCheck.measured}. A price is stored as a {{price:id}} placeholder and filled in from the catalogue each time the site is built, so it follows the catalogue.`,
    },
    images: imageReport(page),
    links: {
      out: linksOut,
      // Each insertion with the section it goes into, as that section reads today.
      inbound: inbound.map((l) => {
        const source = LINK_SOURCE_PAGES.find((p) => p.path === l.from)!;
        const section = pageParts(source).find((s) => s.heading.trim().toLowerCase() === l.afterHeading.trim().toLowerCase());
        return { ...l, sectionBefore: section ? section.text.split("\n").filter(Boolean) : undefined };
      }),
    },
  });

  if (flag("--dry-run")) {
    console.log(JSON.stringify(page, null, 2));
    console.log(`
--- Pull request description ---

${report}`);
    console.log(`Dry run: ${generatedPath(page.slug)}, ${words} words. Nothing was written.${rejected ? " This page failed the quality gate twice and would be rejected." : ""}`);
    return;
  }

  // Two failed attempts: no page, no pull request. The topic is logged with the same
  // report a pull request would have carried, and is not tried again.
  if (rejected) {
    logRejected({ date: updated, targetQuery: page.targetQueries[0], title: page.title, slug: page.slug, failedOn: gate(evaluation).failedOn, report });
    if (item) {
      item.status = "rejected";
      item.reason = `failed the quality gate twice on ${updated}: ${gate(evaluation).failedOn.join("; ")}`;
      saveBacklog(backlogFile, backlog);
    }
    console.error(`Rejected: "${page.title}" failed the quality gate twice. Logged in ${path.relative(ROOT, rejectedFile())}; nothing was written.`);
    process.exit(3);
  }
  if (item) {
    item.status = "in-review";
    item.reason = `pull request opened on ${updated} for /${page.slug}/`;
    saveBacklog(backlogFile, backlog);
  }

  const file = path.join(ROOT, "src", "seo", "generated", `${page.slug}.json`);
  writeFileSync(file, JSON.stringify(page, null, 2) + "\n");
  execFileSync(process.execPath, [path.join(ROOT, "scripts", "build-seo-index.mjs")], { stdio: "inherit" });
  console.log(`Wrote ${path.relative(ROOT, file)} (${words} words), served at ${generatedPath(page.slug)}`);

  const outDir = option("--out-dir");
  if (outDir) {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(path.join(outDir, "slug.txt"), page.slug);
    writeFileSync(path.join(outDir, "title.txt"), `New page: ${page.h1}`);
    writeFileSync(path.join(outDir, "body.md"), report);
  }
}

// Only when run directly; refresh.ts imports the writer's schema and prompt from here.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((error: unknown) => {
  if (error instanceof Anthropic.AuthenticationError) {
    console.error("Claude API: the API key was rejected. Check ANTHROPIC_API_KEY.");
  } else if (error instanceof Anthropic.RateLimitError) {
    console.error("Claude API: rate limited. Try again later.");
  } else if (error instanceof Anthropic.APIError) {
    console.error(`Claude API error ${error.status}: ${error.message}`);
  } else {
    console.error(`seo:generate failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  process.exit(1);
});
