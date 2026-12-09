// Topic backlog: what the next page could be about, and why.
//
//   npm run seo:topics                rebuild the backlog and save it
//   npm run seo:topics -- --dry-run   rebuild and print it; save nothing
//
// Sources, in ranking order:
//   0. seo/manual-topics.txt   an optional override; an entry here goes first
//   1. Search Console          queries we appear for without a dedicated page
//   2. Autocomplete            suggestions grown from those queries and from our catalogue
//   3. Competitor sitemaps     topics they cover and we do not
//
// Every item from every source goes through the same exclusions (commercial queries,
// requests for a religious ruling, medical questions, things not about prayer mats) and
// the same checks against existing pages. Each item keeps its source and its evidence,
// so the pull request can show where a topic came from.

import "dotenv/config";

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

import { CONFIG } from "./config";
import type { Evidence } from "./research";
import { overlap } from "./validate";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..", "..");
export const MANUAL_TOPICS_FILE = path.join(ROOT, "seo", "manual-topics.txt");

export type Source = "manual" | "search-console" | "autocomplete" | "competitor";
export const SOURCE_NAMES: Record<Source, string> = {
  manual: "manual list",
  "search-console": "Search Console",
  autocomplete: "autocomplete",
  competitor: "competitor sitemap",
};
const SOURCE_RANK: Source[] = ["manual", "search-console", "autocomplete", "competitor"];

export type Status =
  | "candidate" // may be written
  | "excluded" // removed by an exclusion; `reason` says which
  | "covered" // an existing page already answers it and ranks well
  | "update-candidate" // an existing page is about it but ranks poorly: improve that page instead
  | "below-threshold" // not enough demand evidence
  | "duplicate" // same intent as another item, which carries it as a supporting query
  | "in-review" // a pull request is open for it
  | "rejected"; // failed the quality gate twice; not tried again

export interface BacklogItem {
  targetQuery: string;
  supportingQueries: string[];
  source: Source;
  evidence: {
    /** Search Console: totals for the query, and each of our URLs that ranked for it. */
    searchConsole?: { days: number; impressions: number; clicks: number; position: number; urls: { page: string; impressions: number; position: number }[] };
    /** Autocomplete: the seed phrases that produced the suggestion. */
    seeds?: string[];
    /** Competitor sitemap: who covers the topic, and where. */
    competitors?: { site: string; url: string }[];
  };
  status: Status;
  /** Why it has that status, when it is not a plain candidate. */
  reason?: string;
  /** One line on what the page would cover, written by the classifier. */
  angle?: string;
  /** For an update candidate: the existing page that should be improved for this query. */
  updates?: string;
}

/** An existing page, as far as topic selection needs to know it. */
export interface KnownPage {
  path: string;
  title: string;
  h1: string;
  targetQuery?: string;
  kind: "guide" | "commercial" | "hub" | "open pull request";
}

// ---- Exclusions ------------------------------------------------------------------------

export const EXCLUSIONS = [
  "commercial query",
  "request for a religious ruling",
  "medical question",
  "mosque, institution or space planning",
  "depends on figures the shop does not have",
  "not about Muslim prayer mats",
] as const;
export type Exclusion = (typeof EXCLUSIONS)[number];

// Cleaning words only. "Can you fold / leave / store a prayer mat" is usually asked about what is proper.
const CARE = /\b(wash|washing|washed|clean|cleaning|dry|dryer|iron|vacuum|hoover|machine|bleach|soak|steam|spot[- ]clean)\b/;
// A question that asks for permission or obligation, as opposed to how to do something.
const PERMISSION =
  /^(can|could|may|should|must) (you|i|we|one|a |an |women|men|muslims)\b|^(is|are) (it|you|we|women|men) (ok|okay|allowed|permitted|permissible|necessary|compulsory|required|obligatory|wrong|bad|a sin|sinful|haram|halal|sunnah|disrespectful)\b|^(do|does) (you|i|we|one|muslims) (have|need) to\b|^(is|are) .* (allowed|permitted|permissible|compulsory|obligatory|required|necessary|haram|halal|sunnah|bid'?ah|a sin|disrespectful)\b/;
const RULING_WORDS =
  /\b(haram|halal|permissible|impermissible|makruh|fard|wajib|obligatory|compulsory|fatwa|ruling|hadith|sunnah|bid'?ah|sinful|a sin|najis|impure|purity|invalid|valid|shaytan|shaitan|satan|jinn|bad luck|disrespectful|islam q ?a|islamqa)\b/;
const MEDICAL =
  /\b(arthritis|osteoarthritis|sciatica|surgery|knee replacement|hip replacement|injur(y|ies|ed)|doctor|physio(therapy|therapist)?|therapy|treatment|cure|heal|herniat|slipped disc|bursitis|tendonitis|diagnos|medical|medicine|pregnan|symptom|swollen|swelling)\b/;
const COMMERCIAL =
  /\b(buy|buying|price|prices|cost|costs|cheap|cheapest|affordable|sale|shop|store|stores|near me|online|order|deal|deals|discount|coupon|wholesale|bulk|supplier|manufacturer|best|top \d+|review|reviews|amazon|walmart|ikea|etsy|ebay|temu|shein|daraz|noon|aliexpress|alibaba|argos|tesco|asda|primark|target)\b/;
// Shopping in a named place is a commercial search, wherever the place comes in the query.
const PLACE =
  /\b(pakistan|india|uk|usa|canada|australia|uae|dubai|saudi|makkah|mecca|madinah|medina|riyadh|jeddah|qatar|kuwait|turkey|malaysia|indonesia|bangladesh|nigeria|south africa|lahore|karachi|islamabad|london|birmingham|toronto|new york|chicago|houston|sydney|melbourne)\b/;
// Mosques, institutions and the planning of prayer spaces: who fits where, how rooms are
// laid out, what a building needs. The shop sells personal mats and knows none of this.
const INSTITUTION =
  /\b(mosques?|masjids?|masajid|prayer halls?|prayer rooms?|musall?a (room|hall)|imams?|congregation(al)?|jama'?ah?|jamaat|worshippers?|capacity|how many (people|worshippers|muslims)|per person|row (spacing|depth|width|length)|rows|saff|floor plans?|layouts?|architects?|architecture|square (feet|foot|metres|meters)|sq\.? ?(ft|m)|schools?|universit(y|ies)|campus|hospitals?|airports?|hotels?|prisons?|workplaces?|community cent(er|re)s?|wall[- ]to[- ]wall|carpet tiles?)\b/;
// Topics whose answer is mostly numbers, standards, dates or statistics from outside the shop.
const OUTSIDE_FIGURES =
  /\b(statistics?|percent(age)?|market (size|share)|sales figures?|industry|how many (are )?(sold|made|produced)|average (price|cost)|history of|origins? of|when (was|were|did)|who invented|invented|oldest|first ever|world record|largest|biggest in the world|regulations?|building codes?|standards? (for|of) (a )?(mosque|building)|laws?|legal)\b/;
const OTHER_MEANING = /\b(christian|christianity|bible|jesus|catholic|church|matthew|rosary|yoga|buddhist|hindu|jewish|tallit|praying mantis|mantis|kneeler|pew)\b/;
const ABOUT_MATS = /prayer (mat|rug|carpet|corner|space|room|area)|praying (mat|rug)|janamaz|jai ?namaz|sajjad|sajad|sejad|musall?a/;

/**
 * The exclusion a query falls under, judged by its wording alone, or undefined.
 * `ownNames` are our brand and product names: a search for one of them is a search for
 * a shop page, which is commercial.
 */
export function excludedBy(query: string, ownNames: string[] = []): Exclusion | undefined {
  const q = query.toLowerCase().trim();
  if (OTHER_MEANING.test(q)) return "not about Muslim prayer mats";
  if (RULING_WORDS.test(q)) return "request for a religious ruling";
  // "can you wash a prayer mat" asks how to care for it; "can you leave a prayer mat open" asks what is allowed.
  if (PERMISSION.test(q) && !CARE.test(q)) return "request for a religious ruling";
  if (MEDICAL.test(q)) return "medical question";
  if (INSTITUTION.test(q)) return "mosque, institution or space planning";
  if (OUTSIDE_FIGURES.test(q)) return "depends on figures the shop does not have";
  if (COMMERCIAL.test(q) || PLACE.test(q)) return "commercial query";
  if (ownNames.some((n) => q.includes(n.toLowerCase()))) return "commercial query";
  return undefined;
}

// ---- Existing coverage -----------------------------------------------------------------

/** How closely a query matches what a page is about, by shared topic words (0 to 1). */
export function pageMatch(query: string, page: KnownPage): number {
  return Math.max(overlap(query, page.title.split("|")[0]), overlap(query, page.h1), overlap(query, page.path), page.targetQuery ? overlap(query, page.targetQuery) : 0);
}

/**
 * The Search Console rule, applied to the specific URLs that rank for the query.
 * - A URL that ranks in the top positions already serves the query: covered.
 * - A URL that is a page dedicated to the query but ranks lower: improve that page.
 * - Otherwise the query has no home on the site: a candidate for a new page.
 */
export function searchConsoleVerdict(
  query: string,
  urls: { page: string; impressions: number; position: number }[],
  pages: KnownPage[]
): { status: "candidate" | "covered" | "update-candidate"; reason: string; updates?: string } {
  const T = CONFIG.topics;
  const top = urls.find((u) => u.position <= T.topPositionCovered);
  if (top) return { status: "covered", reason: `${top.page} already ranks at position ${top.position} for it` };
  for (const u of urls) {
    const page = pages.find((p) => p.path === u.page);
    if (page && pageMatch(query, page) >= T.dedicatedPageOverlap) {
      return { status: "update-candidate", updates: u.page, reason: `${u.page} is a page about this query but ranks at position ${u.position}; improve that page` };
    }
  }
  const shown = urls.length ? `; shown instead: ${urls.map((u) => `${u.page} at position ${u.position}`).join(", ")}` : "";
  return { status: "candidate", reason: `no page dedicated to it${shown}` };
}

// ---- Building the backlog --------------------------------------------------------------

/** Lines of the manual topics file, without comments and blanks. */
export function manualTopics(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.replace(/#.*$/, "").trim())
    .filter(Boolean);
}

const key = (query: string) => query.toLowerCase().replace(/\s+/g, " ").trim();

/** Everything the sources offer, before any filtering. Higher-ranked sources win a duplicate. */
export function collect(evidence: Evidence | undefined, manual: string[]): BacklogItem[] {
  const items = new Map<string, BacklogItem>();
  const add = (item: BacklogItem) => {
    if (!items.has(key(item.targetQuery))) items.set(key(item.targetQuery), item);
  };

  for (const topic of manual) add({ targetQuery: topic, supportingQueries: [], source: "manual", evidence: {}, status: "candidate" });

  const sc = evidence?.searchConsole;
  for (const q of sc?.queries ?? []) {
    add({
      targetQuery: q.query,
      supportingQueries: [],
      source: "search-console",
      evidence: {
        searchConsole: {
          days: sc!.days,
          impressions: q.impressions,
          clicks: q.clicks,
          position: q.position,
          urls: sc!.rows.filter((r) => r.query === q.query).map(({ page, impressions, position }) => ({ page, impressions, position })),
        },
      },
      status: "candidate",
    });
  }

  for (const s of evidence?.suggestions ?? []) {
    add({ targetQuery: s.suggestion, supportingQueries: [], source: "autocomplete", evidence: { seeds: s.seeds }, status: "candidate" });
  }

  // The same topic on two competitor sites is one item with two pieces of evidence.
  const byTopic = new Map<string, { site: string; url: string }[]>();
  for (const c of evidence?.competitors ?? []) {
    for (const p of c.pages) byTopic.set(p.topic, [...(byTopic.get(p.topic) ?? []), { site: c.site, url: p.url }]);
  }
  for (const [topic, competitors] of byTopic) add({ targetQuery: topic, supportingQueries: [], source: "competitor", evidence: { competitors }, status: "candidate" });

  return [...items.values()];
}

/** How much demand evidence an item has, as one number comparable within its source. */
export function demand(item: BacklogItem): number {
  if (item.source === "manual") return Infinity;
  if (item.source === "search-console") return item.evidence.searchConsole?.impressions ?? 0;
  if (item.source === "autocomplete") return item.evidence.seeds?.length ?? 0;
  return item.evidence.competitors?.length ?? 0;
}

const THRESHOLD: Record<Source, () => number> = {
  manual: () => 0,
  "search-console": () => CONFIG.topics.minImpressions,
  autocomplete: () => CONFIG.topics.minAutocompleteSeeds,
  competitor: () => CONFIG.topics.minCompetitors,
};
const THRESHOLD_UNIT: Record<Source, string> = { manual: "", "search-console": "impressions", autocomplete: "seed phrases", competitor: "competitor sites" };

/**
 * Apply the rules that need no model: exclusions by wording, demand thresholds, the
 * Search Console per-URL rule, and the shared-words test against existing pages.
 */
export function applyRules(items: BacklogItem[], pages: KnownPage[], ownNames: string[]): BacklogItem[] {
  return items.map((item): BacklogItem => {
    const excluded = excludedBy(item.targetQuery, ownNames);
    if (excluded) return { ...item, status: "excluded", reason: excluded };
    // Autocomplete and competitor topics must be about prayer mats; Search Console queries
    // already are, since our pages rank for them.
    if (item.source !== "search-console" && item.source !== "manual" && !ABOUT_MATS.test(item.targetQuery)) {
      return { ...item, status: "excluded", reason: "not about Muslim prayer mats" };
    }

    if (demand(item) < THRESHOLD[item.source]()) {
      return { ...item, status: "below-threshold", reason: `${demand(item)} ${THRESHOLD_UNIT[item.source]}; the threshold is ${THRESHOLD[item.source]()}` };
    }

    if (item.source === "search-console") {
      const verdict = searchConsoleVerdict(item.targetQuery, item.evidence.searchConsole!.urls, pages);
      if (verdict.status !== "candidate") return { ...item, ...verdict };
    }

    // Cheap pre-filter for every source: an existing page with nearly the same words.
    const twin = pages.map((p) => ({ page: p, score: pageMatch(item.targetQuery, p) })).sort((a, b) => b.score - a.score)[0];
    if (twin && twin.score >= CONFIG.checks.topicWordOverlapMax) {
      return twin.page.kind === "open pull request"
        ? { ...item, status: "in-review", reason: `an open pull request already covers it: ${twin.page.title}` }
        : { ...item, status: "covered", reason: `${twin.page.path} is already about this (${Math.round(twin.score * 100)}% of topic words shared)` };
    }
    return item;
  });
}

/** Candidates in the order they should be tried: by source, then by strength of evidence. */
export function ranked(items: BacklogItem[]): BacklogItem[] {
  return items
    .filter((i) => i.status === "candidate")
    .sort((a, b) => SOURCE_RANK.indexOf(a.source) - SOURCE_RANK.indexOf(b.source) || demand(b) - demand(a) || a.targetQuery.localeCompare(b.targetQuery));
}

// ---- Classification by a model ---------------------------------------------------------
// Wording rules miss queries whose intent is not in their words. One call sorts the
// remaining candidates and groups those that are the same question.

const MODEL = process.env.SEO_MODEL || "claude-opus-5-5";

const ClassificationSchema = z.object({
  items: z.array(
    z.object({
      query: z.string().describe("The query exactly as given"),
      intent: z.enum(["informational", "commercial", "ruling", "medical", "institutional", "outside-figures", "off-topic"]),
      sameAs: z.string().describe("If this query asks the same question as another query in the list that is a better title for the topic, that other query exactly as given; otherwise an empty string"),
      angle: z.string().describe("For an informational query: one sentence on what a page answering it would cover. Otherwise an empty string"),
    })
  ),
});

const CLASSIFY_SYSTEM = `You sort search queries for a small shop that sells Muslim prayer mats and publishes practical guide pages about them (choosing, sizing, materials, use, care, storage, gifting).

For each query choose one intent:
- informational: a person wants to understand or do something, and a practical guide page could answer it.
- commercial: a person wants to buy, compare prices, find a shop or find a specific product. These belong to the shop's product pages, not to a guide.
- ruling: the answer depends on a religious ruling or on what is religiously proper: whether something is allowed, required, valid, respectful or sinful. This includes questions phrased practically whose real concern is religious, such as whether a mat may be left unfolded or on the floor, or whether one may pray without one. The shop is not a religious authority and does not write these.
- medical: the answer is medical advice about a condition, injury or treatment. A query about which mat is comfortable for sore knees is informational, not medical.
- institutional: about mosques, prayer halls or prayer rooms, institutions (schools, offices, hospitals, airports), or the planning of a prayer space: sizes of rows, capacity, layout, how many people fit, fitting out a room. The shop sells mats for one person to pray on at home or while travelling and has no knowledge of these. Choosing or using a personal mat is informational, including using one's own mat in a mosque or at work.
- outside-figures: an informational question whose honest answer consists mainly of numbers, measurements, standards, dates or statistics that a prayer-mat shop does not have and could not check: market data, history and dates, records, regulations, or typical dimensions of things the shop does not sell. A question the shop's own product facts and ordinary practical knowledge can answer is informational.
- off-topic: not about Muslim prayer mats.

When two queries in the list ask the same question, mark the weaker one as sameAs the stronger, so they become one topic. Only do this for the same question, not for related questions.`;

export async function classify(client: Anthropic, queries: string[]) {
  const response = await client.beta.messages.parse({
    model: MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: CLASSIFY_SYSTEM,
    messages: [{ role: "user", content: `Queries, one per line:\n${queries.join("\n")}` }],
    output_config: { effort: "medium", format: betaZodOutputFormat(ClassificationSchema) },
  });
  if (response.stop_reason === "refusal") throw new Error(`the classifier declined (${response.stop_details?.category ?? "no category given"})`);
  if (!response.parsed_output) throw new Error("the classification did not match the schema");
  return response.parsed_output.items;
}

const INTENT_EXCLUSION: Record<string, Exclusion> = {
  commercial: "commercial query",
  ruling: "request for a religious ruling",
  medical: "medical question",
  institutional: "mosque, institution or space planning",
  "outside-figures": "depends on figures the shop does not have",
  "off-topic": "not about Muslim prayer mats",
};

/** Apply a classification: exclude by intent, and fold same-question queries into one item. */
export function applyClassification(items: BacklogItem[], classified: Awaited<ReturnType<typeof classify>>): BacklogItem[] {
  const byQuery = new Map(classified.map((c) => [key(c.query), c]));
  const result = items.map((i) => ({ ...i, supportingQueries: [...i.supportingQueries] }));
  const find = (query: string) => result.find((i) => key(i.targetQuery) === key(query));
  for (const item of result) {
    const c = byQuery.get(key(item.targetQuery));
    if (!c || item.status !== "candidate") continue;
    if (c.intent !== "informational") {
      item.status = "excluded";
      item.reason = `${INTENT_EXCLUSION[c.intent]} (judged by the classifier)`;
      continue;
    }
    item.angle = c.angle || undefined;
    const main = c.sameAs && key(c.sameAs) !== key(item.targetQuery) ? find(c.sameAs) : undefined;
    // Fold into the other item only if that one is still a candidate and ranks at least as high.
    if (main && main.status === "candidate" && SOURCE_RANK.indexOf(main.source) <= SOURCE_RANK.indexOf(item.source)) {
      item.status = "duplicate";
      item.reason = `same question as "${main.targetQuery}"`;
      main.supportingQueries.push(item.targetQuery, ...item.supportingQueries);
    }
  }
  return result;
}

// ---- After the intent comparison -------------------------------------------------------

/**
 * What becomes of a candidate whose question an existing page already answers.
 * A Search Console query is real demand, so it is never dropped: it becomes an update
 * candidate for the page it overlaps, carrying its impressions as evidence. A topic from
 * a source with no measured demand is simply marked as covered.
 */
export function afterCollision(
  item: BacklogItem,
  collision: { path: string; similarity: number; reason: string; runs?: number[] }
): Pick<BacklogItem, "status" | "reason" | "updates"> {
  const scored = collision.runs ? `${collision.similarity} (median of ${collision.runs.join(" / ")})` : `${collision.similarity}`;
  const why = `intent overlap of ${scored} with ${collision.path}: ${collision.reason}`;
  if (collision.path.startsWith("(open pull request)")) return { status: "in-review", reason: why };
  const sc = item.evidence.searchConsole;
  if (item.source === "search-console" && sc) {
    return {
      status: "update-candidate",
      updates: collision.path,
      reason: `${why} Improve ${collision.path} for "${item.targetQuery}": ${sc.impressions} impressions, ${sc.clicks} clicks, average position ${sc.position} over ${sc.days} days.`,
    };
  }
  return { status: "covered", reason: why };
}

// ---- Report ----------------------------------------------------------------------------

/** One line of evidence for an item, for logs and for the pull request. */
export function evidenceLine(item: BacklogItem): string {
  const e = item.evidence;
  if (e.searchConsole) {
    const urls = e.searchConsole.urls.map((u) => `${u.page} at position ${u.position}`).join(", ");
    return `Search Console, last ${e.searchConsole.days} days: ${e.searchConsole.impressions} impressions, ${e.searchConsole.clicks} clicks, average position ${e.searchConsole.position}${urls ? `. Our URLs shown: ${urls}` : ""}`;
  }
  if (e.seeds) return `Google autocomplete suggested it for ${e.seeds.length} seed phrase(s): ${e.seeds.join("; ")}. No search volume is known.`;
  if (e.competitors) return `Covered by ${e.competitors.length} competitor site(s): ${e.competitors.map((c) => c.url).join(", ")}. No search volume is known.`;
  return "Listed by hand in seo/manual-topics.txt. No search data.";
}

/** Counts per source and status, and the ranked candidates, as text. */
export function summary(items: BacklogItem[]): string {
  const lines: string[] = [];
  const count = (source: Source, test: (i: BacklogItem) => boolean) => items.filter((i) => i.source === source && test(i)).length;
  lines.push("Items per source:");
  lines.push("  source               found  excluded  below threshold  covered  update  duplicate  in review  candidates");
  for (const s of SOURCE_RANK) {
    const n = (status: Status) => String(count(s, (i) => i.status === status));
    lines.push(
      `  ${SOURCE_NAMES[s].padEnd(20)} ${String(count(s, () => true)).padStart(5)}  ${n("excluded").padStart(8)}  ${n("below-threshold").padStart(15)}  ${n("covered").padStart(7)}  ${n("update-candidate").padStart(6)}  ${n(
        "duplicate"
      ).padStart(9)}  ${n("in-review").padStart(9)}  ${n("candidate").padStart(10)}`
    );
  }
  lines.push("", "Removed by each exclusion:");
  for (const x of EXCLUSIONS) {
    const hit = items.filter((i) => i.status === "excluded" && i.reason?.startsWith(x));
    lines.push(`  ${x.padEnd(32)} ${String(hit.length).padStart(4)}   ${SOURCE_RANK.map((s) => `${SOURCE_NAMES[s]} ${hit.filter((i) => i.source === s).length}`).join(", ")}`);
  }
  const candidates = ranked(items);
  lines.push("", `Candidates, in the order they would be tried (${candidates.length}):`);
  candidates.forEach((i, n) => {
    lines.push(`  ${String(n + 1).padStart(2)}. [${SOURCE_NAMES[i.source]}] ${i.targetQuery}`);
    if (i.supportingQueries.length) lines.push(`        supporting: ${i.supportingQueries.join("; ")}`);
    lines.push(`        evidence: ${evidenceLine(i)}`);
    if (i.angle) lines.push(`        angle: ${i.angle}`);
  });
  const updates = items.filter((i) => i.status === "update-candidate");
  if (updates.length) {
    lines.push("", `Update candidates: an existing page should be improved for the query (${updates.length}):`);
    for (const i of updates) lines.push(`  - ${i.targetQuery} -> ${i.updates ?? "?"}: ${i.reason}`);
  }
  return lines.join("\n");
}

// ---- Weekly cap ------------------------------------------------------------------------

/** True when another page may be written: fewer than the cap were opened in the last 7 days. */
export function underWeeklyCap(openedAt: string[], now = new Date(), cap = CONFIG.topics.weeklyCap): boolean {
  const weekAgo = now.getTime() - 7 * 24 * 60 * 60 * 1000;
  return openedAt.filter((d) => new Date(d).getTime() > weekAgo).length < cap;
}

// ---- Build -----------------------------------------------------------------------------

export interface BuildInput {
  evidence: Evidence | undefined;
  manual: string[];
  pages: KnownPage[];
  ownNames: string[];
  /**
   * Topics that are never tried again, by target query, with the reason: the quality
   * gate failed them twice, or the reviewer closed their pull request.
   */
  rejected: { targetQuery: string; reason: string }[];
}

/** Mark every item whose topic was rejected, whatever status the rules gave it. */
export function applyRejections(items: BacklogItem[], rejected: BuildInput["rejected"]): BacklogItem[] {
  return items.map((item) => {
    const hit = rejected.find((r) => key(r.targetQuery) === key(item.targetQuery) || item.supportingQueries.some((q) => key(q) === key(r.targetQuery)));
    return hit ? { ...item, status: "rejected", reason: hit.reason } : item;
  });
}

/** Build the whole backlog. Pass no client to skip the model's classification. */
export async function buildBacklog(input: BuildInput, client?: Anthropic): Promise<BacklogItem[]> {
  let items = applyRejections(applyRules(collect(input.evidence, input.manual), input.pages, input.ownNames), input.rejected);
  if (client) {
    const toClassify = ranked(items).slice(0, CONFIG.topics.classifyLimit);
    if (toClassify.length) items = applyClassification(items, await classify(client, toClassify.map((i) => i.targetQuery)));
    // Anything beyond the limit was not judged by the model, so it is not offered.
    const judged = new Set(toClassify.map((i) => key(i.targetQuery)));
    for (const item of items) {
      if (item.status === "candidate" && !judged.has(key(item.targetQuery))) {
        item.status = "below-threshold";
        item.reason = `outside the top ${CONFIG.topics.classifyLimit} candidates this round`;
      }
    }
  }
  return items;
}

export function readManualTopics(): string[] {
  return existsSync(MANUAL_TOPICS_FILE) ? manualTopics(readFileSync(MANUAL_TOPICS_FILE, "utf8")) : [];
}

export function saveBacklog(file: string, items: BacklogItem[]): void {
  writeFileSync(file, JSON.stringify({ builtAt: new Date().toISOString(), items }, null, 2) + "\n");
}

export function loadBacklog(file: string): BacklogItem[] {
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).items : [];
}
