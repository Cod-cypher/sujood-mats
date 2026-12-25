// Collects evidence of what people search for, so the daily page is written about a topic
// with real demand. Writes .seo-research/evidence.json, which generate.ts reads.
//
//   npm run seo:research              refresh if the evidence is older than 7 days
//   npm run seo:research -- --force   refresh now
//
// Sources, each optional (a source that fails is skipped and the rest still run):
//   - Google Search Console: queries this site already appears for. Needs a service
//     account key file (GSC_KEY_FILE, default ./gsc-key.json) whose account has been
//     added as a user on the Search Console property.
//   - Competitor sitemaps: page topics on the sites listed in competitors.json.
//   - Google autocomplete: what people type after a few seed phrases.

import "dotenv/config";

import { createSign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { PRODUCTS } from "../../src/data";
import { SEO_PAGES } from "../../src/seo/registry";
import { stateFile } from "./state";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..", "..");
export const EVIDENCE_FILE = path.join(ROOT, ".seo-research", "evidence.json");

const DAY = 24 * 60 * 60 * 1000;
const GSC_DAYS = 90;
const MAX_QUERIES = 150;
const MAX_TOPICS_PER_COMPETITOR = 80;
const MAX_SEARCH_CONSOLE_SEEDS = 25;
const UA = "Mozilla/5.0 (compatible; seo-research/1.0)";

/** Bump when the shape of evidence.json changes; older files are then refreshed. */
export const EVIDENCE_VERSION = 2;

export interface Evidence {
  version: number;
  generatedAt: string;
  searchConsole?: {
    site: string;
    days: number;
    /** One row per query, all its URLs added together. Sorted by impressions, highest first. */
    queries: { query: string; impressions: number; clicks: number; position: number; page: string }[];
    /** One row per query and URL, as Search Console reports it: which of our pages ranked, and where. */
    rows: { query: string; page: string; impressions: number; clicks: number; position: number }[];
  };
  competitors: { site: string; topics: string[]; pages: { topic: string; url: string }[] }[];
  /** Every suggestion, for prompts that only need the list. */
  autocomplete: string[];
  /** Each suggestion with the seed phrases that produced it. */
  suggestions: { suggestion: string; seeds: string[] }[];
  /** Sources that could not be read this time, with the reason. */
  problems: string[];
}

async function getJson(url: string, init?: RequestInit): Promise<any> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

// ---- Google Search Console -------------------------------------------------------------

const b64url = (data: string | Buffer) => Buffer.from(data).toString("base64url");

async function googleToken(keyFile: string): Promise<string> {
  const key = JSON.parse(readFileSync(keyFile, "utf8"));
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64url(
    JSON.stringify({
      iss: key.client_email,
      scope: "https://www.googleapis.com/auth/webmasters.readonly",
      aud: key.token_uri,
      iat: now,
      exp: now + 600,
    })
  )}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(key.private_key);
  const res = await getJson(key.token_uri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${b64url(signature)}`,
    }),
  });
  return res.access_token;
}

const SITES_API = "https://www.googleapis.com/webmasters/v3/sites";
export const defaultKeyFile = () => process.env.GSC_KEY_FILE || path.join(ROOT, "gsc-key.json");

/** A signed-in connection to the site's Search Console property. One client for every caller. */
export interface SearchConsoleSession {
  auth: { authorization: string };
  site: string;
}

export async function searchConsoleSession(keyFile = defaultKeyFile()): Promise<SearchConsoleSession> {
  const auth = { authorization: `Bearer ${await googleToken(keyFile)}` };
  let site = process.env.GSC_SITE;
  if (!site) {
    const sites: { siteUrl: string }[] = (await getJson(SITES_API, { headers: auth })).siteEntry ?? [];
    site = sites.find((s) => s.siteUrl.includes("sujoodmats.com"))?.siteUrl;
    if (!site) {
      const email = JSON.parse(readFileSync(keyFile, "utf8")).client_email;
      throw new Error(
        `the service account can see no sujoodmats.com property. In Search Console, add ${email} under Settings > Users and permissions.`
      );
    }
  }
  return { auth, site };
}

export interface PerformanceRow {
  query: string;
  page: string;
  impressions: number;
  clicks: number;
  position: number;
}

/** Search Console's rows for the last `days` days: one per query and URL of ours. */
export async function searchRows(session: SearchConsoleSession, days: number): Promise<PerformanceRow[]> {
  const day = (offset: number) => new Date(Date.now() - offset * DAY).toISOString().slice(0, 10);
  const rows: { keys: [string, string]; impressions: number; clicks: number; position: number }[] =
    (
      await getJson(`${SITES_API}/${encodeURIComponent(session.site)}/searchAnalytics/query`, {
        method: "POST",
        headers: { ...session.auth, "content-type": "application/json" },
        // Search Console data lags by about two days.
        body: JSON.stringify({ startDate: day(days + 2), endDate: day(2), dimensions: ["query", "page"], rowLimit: 5000 }),
      })
    ).rows ?? [];
  return rows
    .filter((r) => r.keys[0].length <= 80 && !/site:|inurl:|intitle:/.test(r.keys[0]))
    .map((r) => ({ query: r.keys[0], page: r.keys[1].replace(/^https?:\/\/[^/]+/, ""), impressions: r.impressions, clicks: r.clicks, position: Math.round(r.position * 10) / 10 }));
}

/**
 * Whether Google has a page in its index, from the URL Inspection API.
 * `verdict` is PASS when it is indexed; `coverage` is Google's own wording.
 */
export async function inspectUrl(session: SearchConsoleSession, url: string): Promise<{ verdict: string; coverage: string; lastCrawl?: string }> {
  const res = await getJson("https://searchconsole.googleapis.com/v1/urlInspection/index:inspect", {
    method: "POST",
    headers: { ...session.auth, "content-type": "application/json" },
    body: JSON.stringify({ inspectionUrl: url, siteUrl: session.site }),
  });
  const status = res.inspectionResult?.indexStatusResult ?? {};
  return { verdict: status.verdict ?? "UNKNOWN", coverage: status.coverageState ?? "unknown", lastCrawl: status.lastCrawlTime };
}

async function searchConsole(keyFile: string): Promise<Evidence["searchConsole"]> {
  const session = await searchConsoleSession(keyFile);
  const site = session.site;
  const rows = (await searchRows(session, GSC_DAYS)).map((r) => ({ keys: [r.query, `https://x${r.page}`] as [string, string], impressions: r.impressions, clicks: r.clicks, position: r.position }));

  const clean = rows.filter((r) => r.keys[0].length <= 80 && !/site:|inurl:|intitle:/.test(r.keys[0]));
  const perUrl = clean
    .map((r) => ({ query: r.keys[0], page: r.keys[1].replace(/^https?:\/\/[^/]+/, ""), impressions: r.impressions, clicks: r.clicks, position: Math.round(r.position * 10) / 10 }))
    .sort((a, b) => b.impressions - a.impressions);

  // One query can show several pages; add them up and keep the page shown most.
  const byQuery = new Map<string, { impressions: number; clicks: number; weighted: number; page: string; top: number }>();
  for (const r of rows) {
    const [query, page] = r.keys;
    // Automated lookups that use search operators are not real demand.
    if (query.length > 80 || /site:|inurl:|intitle:/.test(query)) continue;
    const q = byQuery.get(query) ?? { impressions: 0, clicks: 0, weighted: 0, page, top: 0 };
    q.impressions += r.impressions;
    q.clicks += r.clicks;
    q.weighted += r.position * r.impressions;
    if (r.impressions > q.top) {
      q.top = r.impressions;
      q.page = page;
    }
    byQuery.set(query, q);
  }
  const queries = [...byQuery.entries()]
    .map(([query, q]) => ({
      query,
      impressions: q.impressions,
      clicks: q.clicks,
      position: Math.round((q.weighted / q.impressions) * 10) / 10,
      page: q.page.replace(/^https?:\/\/[^/]+/, ""),
    }))
    .sort((a, b) => b.impressions - a.impressions)
    .slice(0, MAX_QUERIES);
  const kept = new Set(queries.map((q) => q.query));
  return { site, days: GSC_DAYS, queries, rows: perUrl.filter((r) => kept.has(r.query)) };
}

// ---- Competitor sitemaps ---------------------------------------------------------------

async function getText(url: string): Promise<string> {
  const res = await fetch(url, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${res.status} for ${url}`);
  return res.text();
}

const RELEVANT =
  /pray|mat\b|mats\b|rug|salah|salat|namaz|sajad|sejad|sajjad|janamaz|musalla|wudu|ramadan|eid\b|quran|dua\b|mosque|masjid|islam|muslim|hajj|umrah|qibla|sujood|knee/;

const locs = (xml: string) => [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, "&"));

async function competitorTopics(site: string): Promise<{ topic: string; url: string }[]> {
  const root = await getText(`https://${site}/sitemap.xml`);
  let urls = locs(root);
  if (/<sitemapindex/i.test(root)) {
    // Articles, pages and collections say what a site writes about; product listings do not.
    // Sites with many languages list each one separately; take the main (English) ones
    // first, and articles before pages and collections.
    const childRank = (u: string) =>
      (/^https?:\/\/[^/]+\/[a-z]{2}(-[a-z]{2})?\//i.test(u) ? 10 : 0) + (/blog|article/i.test(u) ? 0 : /page/i.test(u) ? 1 : 2);
    const children = urls
      .filter((u) => !/product/i.test(u))
      .sort((a, b) => childRank(a) - childRank(b))
      .slice(0, 6);
    urls = (await Promise.all(children.map((u) => getText(u).then(locs).catch(() => [] as string[])))).flat();
  }
  const topics = new Map<string, string>();
  // Articles first, so they survive the cap.
  const rank = (u: string) => (/\/(blogs?|guides?|articles?|journal|learn)\//i.test(u) ? 0 : 1);
  for (const url of urls.sort((a, b) => rank(a) - rank(b))) {
    const { pathname } = new URL(url);
    if (/\/products?\//i.test(pathname)) continue;
    const slug = pathname.split("/").filter(Boolean).pop();
    if (!slug) continue;
    const topic = decodeURIComponent(slug).replace(/\.[a-z]+$/i, "").replace(/[-_]+/g, " ").replace(/^\d+\s+/, "").trim().toLowerCase();
    // Keep only pages about prayer and what surrounds it; shops also sell unrelated things.
    if (!RELEVANT.test(topic)) continue;
    if (!topics.has(topic)) topics.set(topic, url);
    if (topics.size >= MAX_TOPICS_PER_COMPETITOR) break;
  }
  return [...topics].map(([topic, url]) => ({ topic, url }));
}

// ---- Google autocomplete ---------------------------------------------------------------

/** Suggestions must be about prayer mats; autocomplete drifts to other meanings of the words. */
const ABOUT_MATS = /prayer (mat|rug)|janamaz|jai ?namaz|sajjad|sajad|sejad|musall?a|praying (mat|rug)/;

/**
 * What to ask autocomplete about: the searches our site already appears for, plus the
 * product types and guide categories we cover. Each seed is tried as typed and with a
 * trailing space, which makes Google suggest the next word.
 */
export function autocompleteSeeds(searchConsoleQueries: string[]): string[] {
  const types = PRODUCTS.flatMap((p) => [p.tagline, p.name.replace(/^The /, "")]).map((t) => `${t} prayer mat`);
  const categories = SEO_PAGES.filter((p) => p.schema !== "product" && p.path !== "/guides/").map((p) => p.cardTitle);
  const seeds = [...searchConsoleQueries.slice(0, MAX_SEARCH_CONSOLE_SEEDS), ...categories, ...types, "prayer mat", "prayer rug", ...discoverySeeds()];
  return [...new Set(seeds.map((x) => x.toLowerCase().trim()).filter(Boolean))];
}

const QUESTION_WORDS = ["how to", "how", "why", "what", "which", "can", "do", "is"];
const FOLLOWING_WORDS = ["for", "with", "without", "vs", "or", "and", "in", "to", "that", "like"];

/**
 * Seeds that reach past what the site already covers. The seeds above start from our own
 * pages and rankings, so they mostly find topics we have written. These ask the questions
 * people begin with ("how to ... prayer mat") and the words they put after the name
 * ("prayer mat for ..."), which is where topics with no page yet turn up.
 */
export function discoverySeeds(): string[] {
  return ["prayer mat", "prayer rug"].flatMap((name) => [
    ...QUESTION_WORDS.flatMap((q) => [`${q} ${name}`, `${q} a ${name}`]),
    ...FOLLOWING_WORDS.map((w) => `${name} ${w}`),
  ]);
}

async function autocomplete(seeds: string[]): Promise<Evidence["suggestions"]> {
  const found = new Map<string, Set<string>>();
  for (const seed of seeds) {
    for (const typed of [seed, `${seed} `]) {
      const res = await getJson(`https://suggestqueries.google.com/complete/search?client=firefox&hl=en&gl=us&q=${encodeURIComponent(typed)}`, {
        headers: { "user-agent": UA },
      });
      for (const raw of (res[1] as string[]) ?? []) {
        const suggestion = raw.toLowerCase().trim();
        // The seed itself is not an expansion.
        if (suggestion === seed || !ABOUT_MATS.test(suggestion)) continue;
        found.set(suggestion, (found.get(suggestion) ?? new Set()).add(seed));
      }
    }
  }
  return [...found].map(([suggestion, from]) => ({ suggestion, seeds: [...from] })).sort((x, y) => y.seeds.length - x.seeds.length);
}

// ---- Run -------------------------------------------------------------------------------

/** The saved evidence, or undefined if there is none or it is more than three weeks old. */
export function loadEvidence(): Evidence | undefined {
  if (!existsSync(EVIDENCE_FILE) || Date.now() - statSync(EVIDENCE_FILE).mtimeMs > 21 * DAY) return undefined;
  const evidence: Evidence = JSON.parse(readFileSync(EVIDENCE_FILE, "utf8"));
  // A file written by an older version lacks fields the backlog needs.
  return evidence.version === EVIDENCE_VERSION ? evidence : undefined;
}

/** The Search Console numbers for one query, as a sentence, or a statement that there are none. */
export function searchConsoleEvidence(query: string): string {
  const sc = loadEvidence()?.searchConsole;
  const row = sc?.queries.find((q) => q.query.toLowerCase() === query.toLowerCase());
  return row && sc
    ? `Search Console, last ${sc.days} days: ${row.impressions} impressions, ${row.clicks} clicks, average position ${row.position}.`
    : "No Search Console data for this query.";
}

// ---- Rejected topics -------------------------------------------------------------------
// A page that fails the quality gate twice gets no pull request. It is logged here with
// the full report it would have carried, and its topic is not tried again.

/** On the state branch when it is checked out, otherwise in the local research folder. */
export const rejectedFile = () => stateFile("rejected.jsonl");

export interface Rejected {
  date: string;
  targetQuery: string;
  title: string;
  slug: string;
  failedOn: string[];
  /** The same report a pull request would have had. */
  report: string;
}

export function logRejected(entry: Rejected): void {
  writeFileSync(rejectedFile(), JSON.stringify(entry) + "\n", { flag: "a" });
}

/** Every page that failed the quality gate twice. */
export function rejectedPages(): Rejected[] {
  if (!existsSync(rejectedFile())) return [];
  return readFileSync(rejectedFile(), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Rejected);
}

export const rejectedTitles = () => rejectedPages().map((r) => r.title);

async function main() {
  if (!process.argv.includes("--force") && loadEvidence() && Date.now() - statSync(EVIDENCE_FILE).mtimeMs < 7 * DAY) {
    console.log("seo research: evidence is less than 7 days old; not refreshing (use --force)");
    return;
  }

  const evidence: Evidence = { version: EVIDENCE_VERSION, generatedAt: new Date().toISOString(), competitors: [], autocomplete: [], suggestions: [], problems: [] };
  const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

  const keyFile = process.env.GSC_KEY_FILE || path.join(ROOT, "gsc-key.json");
  if (existsSync(keyFile)) {
    try {
      evidence.searchConsole = await searchConsole(keyFile);
    } catch (e) {
      evidence.problems.push(`Search Console: ${reason(e)}`);
    }
  } else {
    evidence.problems.push(`Search Console: no key file at ${keyFile}`);
  }

  const competitors: string[] = JSON.parse(readFileSync(path.join(HERE, "competitors.json"), "utf8"));
  for (const site of competitors) {
    try {
      const pages = await competitorTopics(site);
      evidence.competitors.push({ site, topics: pages.map((p) => p.topic), pages });
    } catch (e) {
      evidence.problems.push(`Competitor ${site}: ${reason(e)}`);
    }
  }

  try {
    evidence.suggestions = await autocomplete(autocompleteSeeds(evidence.searchConsole?.queries.map((q) => q.query) ?? []));
    evidence.autocomplete = evidence.suggestions.map((x) => x.suggestion);
  } catch (e) {
    evidence.problems.push(`Autocomplete: ${reason(e)}`);
  }

  mkdirSync(path.dirname(EVIDENCE_FILE), { recursive: true });
  writeFileSync(EVIDENCE_FILE, JSON.stringify(evidence, null, 2) + "\n");

  console.log(
    `seo research: ${evidence.searchConsole?.queries.length ?? 0} Search Console queries, ` +
      `${evidence.competitors.reduce((n, c) => n + c.topics.length, 0)} competitor topics from ${evidence.competitors.length} site(s), ` +
      `${evidence.autocomplete.length} autocomplete suggestions`
  );
  for (const p of evidence.problems) console.log(`  could not read: ${p}`);
}

// Only when run directly, not when generate.ts imports loadEvidence.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`seo:research failed: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
}
