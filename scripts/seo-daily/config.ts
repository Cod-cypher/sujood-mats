// Every threshold of the page pipeline lives in config.json; the phrases for the claims
// scan live in banned-claims.json. This file only loads and types them.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const load = (file: string) => JSON.parse(readFileSync(path.join(HERE, file), "utf8"));

export interface Config {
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
