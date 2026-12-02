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

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..", "..");
export const EVIDENCE_FILE = path.join(ROOT, ".seo-research", "evidence.json");

const DAY = 24 * 60 * 60 * 1000;
const GSC_DAYS = 90;
const MAX_QUERIES = 150;
const MAX_TOPICS_PER_COMPETITOR = 80;
const UA = "Mozilla/5.0 (compatible; seo-research/1.0)";

export interface Evidence {
  generatedAt: string;
  searchConsole?: {
    site: string;
    days: number;
    /** Sorted by impressions, highest first. */
    queries: { query: string; impressions: number; clicks: number; position: number; page: string }[];
  };
  competitors: { site: string; topics: string[] }[];
  autocomplete: string[];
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

async function searchConsole(keyFile: string): Promise<Evidence["searchConsole"]> {
  const auth = { authorization: `Bearer ${await googleToken(keyFile)}` };
  const api = "https://www.googleapis.com/webmasters/v3/sites";

  let site = process.env.GSC_SITE;
  if (!site) {
    const sites: { siteUrl: string }[] = (await getJson(api, { headers: auth })).siteEntry ?? [];
    site = sites.find((s) => s.siteUrl.includes("sujoodmats.com"))?.siteUrl;
    if (!site) {
      const email = JSON.parse(readFileSync(keyFile, "utf8")).client_email;
      throw new Error(
        `the service account can see no sujoodmats.com property. In Search Console, add ${email} under Settings > Users and permissions.`
      );
    }
  }

  const day = (offset: number) => new Date(Date.now() - offset * DAY).toISOString().slice(0, 10);
  const rows: { keys: [string, string]; impressions: number; clicks: number; position: number }[] =
    (
      await getJson(`${api}/${encodeURIComponent(site)}/searchAnalytics/query`, {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        // Search Console data lags by about two days.
        body: JSON.stringify({ startDate: day(GSC_DAYS + 2), endDate: day(2), dimensions: ["query", "page"], rowLimit: 5000 }),
      })
    ).rows ?? [];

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
  return { site, days: GSC_DAYS, queries };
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

async function competitorTopics(site: string): Promise<string[]> {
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
  const topics = new Set<string>();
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
    topics.add(topic);
    if (topics.size >= MAX_TOPICS_PER_COMPETITOR) break;
  }
  return [...topics];
}

// ---- Google autocomplete ---------------------------------------------------------------

const SEEDS = [
  "prayer mat",
  "prayer mat for",
  "best prayer mat",
  "how to prayer mat",
  "prayer mat vs",
  "why prayer mat",
  "can you prayer mat",
  "prayer rug",
  "prayer rug for",
  "janamaz",
  "sajjadah",
  "musalla prayer mat",
  "padded prayer mat",
  "prayer mat gift",
];

async function autocomplete(): Promise<string[]> {
  const found = new Set<string>();
  for (const seed of SEEDS) {
    const res = await getJson(`https://suggestqueries.google.com/complete/search?client=firefox&hl=en&gl=us&q=${encodeURIComponent(seed)}`, {
      headers: { "user-agent": UA },
    });
    for (const s of (res[1] as string[]) ?? []) found.add(s.toLowerCase());
  }
  return [...found];
}

// ---- Run -------------------------------------------------------------------------------

/** The saved evidence, or undefined if there is none or it is more than three weeks old. */
export function loadEvidence(): Evidence | undefined {
  if (!existsSync(EVIDENCE_FILE) || Date.now() - statSync(EVIDENCE_FILE).mtimeMs > 21 * DAY) return undefined;
  return JSON.parse(readFileSync(EVIDENCE_FILE, "utf8"));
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

export const REJECTED_FILE = path.join(ROOT, ".seo-research", "rejected.jsonl");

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
  mkdirSync(path.dirname(REJECTED_FILE), { recursive: true });
  writeFileSync(REJECTED_FILE, JSON.stringify(entry) + "\n", { flag: "a" });
}

export function rejectedTitles(): string[] {
  if (!existsSync(REJECTED_FILE)) return [];
  return readFileSync(REJECTED_FILE, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => (JSON.parse(line) as Rejected).title);
}

async function main() {
  if (!process.argv.includes("--force") && existsSync(EVIDENCE_FILE) && Date.now() - statSync(EVIDENCE_FILE).mtimeMs < 7 * DAY) {
    console.log("seo research: evidence is less than 7 days old; not refreshing (use --force)");
    return;
  }

  const evidence: Evidence = { generatedAt: new Date().toISOString(), competitors: [], autocomplete: [], problems: [] };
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
      evidence.competitors.push({ site, topics: await competitorTopics(site) });
    } catch (e) {
      evidence.problems.push(`Competitor ${site}: ${reason(e)}`);
    }
  }

  try {
    evidence.autocomplete = await autocomplete();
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
