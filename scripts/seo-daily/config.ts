// Every threshold of the page pipeline lives in config.json; the phrases for the claims
// scan live in banned-claims.json. This file only loads and types them.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const load = (file: string) => JSON.parse(readFileSync(path.join(HERE, file), "utf8"));

export interface Config {
  quality: {
    /** While false, the evaluator scores every page and reports the result, but a fail does not block. */
    enforce: boolean;
    /** Minimum total out of 100. */
    passMark: number;
    /** Minimum score per criterion, by criterion key. A criterion without an entry has no floor. */
    floors: Partial<Record<"searchIntent" | "accuracy" | "productAccuracy" | "originality" | "relevance" | "readability" | "repetition", number>>;
    /** How many of the closest existing pages the evaluator reads in full. */
    closestPages: number;
    /** How many times each page is scored. The gate decides on the median of each criterion and of the total. */
    runs: number;
  };
  images: {
    /** A page may hold at most this many product photographs and diagrams together. Zero is always fine. */
    maxPerPage: number;
    /** Largest file a product photograph may be, as served (its 1200px WebP variant). */
    maxBytes: number;
  };
  review: {
    /** The performance review runs when the last one is at least this many days old. */
    everyDays: number;
    /** At most this many proposal pull requests are opened by one review. */
    maxProposalsPerRun: number;
    /** A page older than this with almost no impressions is proposed for merging or noindex. */
    oldAfterDays: number;
    /** "Almost no impressions": fewer than this in 90 days. */
    lowImpressions: number;
    /** A page whose average position is in this range, with enough impressions, is proposed for a refresh. */
    refreshPositionMin: number;
    refreshPositionMax: number;
    refreshMinImpressions: number;
    /** "Almost no clicks": a click-through rate under this, with at least lowCtrMinImpressions and a position of lowCtrMaxPosition or better. */
    lowCtr: number;
    lowCtrMinImpressions: number;
    lowCtrMaxPosition: number;
    /** Two pages each need this many impressions for the same query to count as competing. */
    sameQueryMinImpressions: number;
    /** Word overlap at which another page is close enough to merge a dead page into; below it, noindex is proposed. */
    mergeSimilarity: number;
    /** A page still not indexed after this many days counts towards pausing generation. */
    unindexedAfterDays: number;
    /** A page younger than this is not counted as "has no impressions" for the pause rule. */
    pauseMinAgeDays: number;
  };
  refresh: {
    /** At most this many refresh proposals are opened in any 7 days. Separate from the cap on new pages. */
    weeklyCap: number;
    /** A page that was refreshed is not refreshed again for this many days. */
    cooldownDays: number;
    /** A page whose refresh failed the quality gate is not tried again for this many days. */
    retryAfterDays: number;
  };
  topics: {
    /** At most this many pages are written in any 7 days. */
    weeklyCap: number;
    /** Search Console: impressions a query needs over the reporting period. */
    minImpressions: number;
    /** Autocomplete: how many different seed phrases must have produced the suggestion. */
    minAutocompleteSeeds: number;
    /** Competitor sitemaps: how many competitor sites must cover the topic. */
    minCompetitors: number;
    /** A URL ranking at this position or better already serves the query. */
    topPositionCovered: number;
    /** Word overlap at which a ranking URL counts as a page dedicated to the query. */
    dedicatedPageOverlap: number;
    /** Intent similarity (0 to 100) with an existing page at which a topic is rejected. */
    intentOverlapMax: number;
    /** When the first similarity is within this many points of the limit, it is judged three times and the median decides. */
    intentOverlapRecheckWithin: number;
    /** How many top candidates the model classifies each time the backlog is built. */
    classifyLimit: number;
    /** How many candidates in a row may be tried for intent overlap before giving up. */
    selectionAttempts: number;
  };
  checks: {
    slugMaxLength: number;
    titleMin: number;
    titleMax: number;
    descriptionMin: number;
    descriptionMax: number;
    cardBlurbMax: number;
    wordsMin: number;
    wordsMax: number;
    sectionsMin: number;
    faqsMin: number;
    faqsMax: number;
    internalLinksMin: number;
    relatedMin: number;
    relatedMax: number;
    /** Share of topic words two titles may have in common before they count as the same topic. */
    topicWordOverlapMax: number;
    /** Groups in banned-claims.json whose phrases fail even when the catalogue contains them. */
    bannedClaimsNoException: string[];
    inboundLinksMax: number;
    inboundPerPageMax: number;
    inboundSentenceMin: number;
    inboundSentenceMax: number;
    sameness: {
      /** Compare against this many of the most recent generated pages. */
      lastPages: number;
      /** Word overlap at which two headings count as the same heading. */
      headingMatch: number;
      /** Share of a page's headings that may match another page's before it fails. */
      sharedHeadingsMax: number;
    };
  };
}

export const CONFIG: Config = load("config.json");

/** Category name -> regular expressions (case-insensitive) for the banned-claims scan. */
export const BANNED_CLAIMS: Record<string, string[]> = load("banned-claims.json");
