// A pull request the reviewer closed without merging is a rejection. This records each
// one on the state branch (declined.json). What follows from it differs by kind:
//   - a closed new page: its topic is rejected for good and never written again;
//   - a closed refresh: the page is left alone for refresh.cooldownDays from the day it
//     was closed, like a completed refresh, and is then due again.
// Remove an entry by hand to allow a retry sooner.
//
//   npm run seo:declined -- <file>
//
// <file> holds the output of:
//   gh pr list --state closed --limit 200 --json number,title,body,mergedAt,closedAt,labels

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { stateFile } from "./state";

export interface ClosedPullRequest {
  number: number;
  title: string;
  body: string;
  mergedAt: string | null;
  closedAt: string | null;
  labels: { name: string }[];
}

export interface Declined {
  /** New-page topics the reviewer rejected. */
  topics: { targetQuery: string; title: string; pr: number; date: string }[];
  /** Pages whose refresh the reviewer rejected. */
  refreshes: { path: string; title: string; pr: number; date: string }[];
}

const NEW_PAGE_LABELS = ["new-page", "seo-daily"];
const REFRESH_LABEL = "refresh";

/** The value of a row in the report's two-column tables, e.g. "| Target query | prayer mat for kids |". */
const row = (body: string, name: string) => body.match(new RegExp(`^\\|\\s*${name}\\s*\\|\\s*(.+?)\\s*\\|\\s*$`, "m"))?.[1];

/** What the closed-without-merging pull requests of the pipeline rejected. */
export function declinedFrom(prs: ClosedPullRequest[]): Declined {
  const declined: Declined = { topics: [], refreshes: [] };
  for (const pr of prs) {
    if (pr.mergedAt) continue;
    const labels = pr.labels.map((l) => l.name);
    const date = (pr.closedAt ?? "").slice(0, 10);
    if (labels.includes(REFRESH_LABEL)) {
      const url = row(pr.body, "Page");
      const p = url?.match(/https?:\/\/[^/\s]+(\/[^\s|]*)/)?.[1];
      if (p) declined.refreshes.push({ path: p, title: pr.title, pr: pr.number, date });
    } else if (labels.some((l) => NEW_PAGE_LABELS.includes(l))) {
      // Older reports have no "Target query" row; the title then stands in for the topic.
      const targetQuery = row(pr.body, "Target query") ?? pr.title.replace(/^New (page|guide):\s*/i, "");
      declined.topics.push({ targetQuery, title: pr.title.replace(/^New (page|guide):\s*/i, ""), pr: pr.number, date });
    }
  }
  return declined;
}

/** Add newly closed pull requests to what is already recorded. Nothing is ever removed here. */
export function mergeDeclined(known: Declined, found: Declined): Declined {
  return {
    topics: [...known.topics, ...found.topics.filter((t) => !known.topics.some((k) => k.pr === t.pr))],
    refreshes: [...known.refreshes, ...found.refreshes.filter((r) => !known.refreshes.some((k) => k.pr === r.pr))],
  };
}

export const declinedFile = () => stateFile("declined.json");

export function loadDeclined(): Declined {
  return existsSync(declinedFile()) ? JSON.parse(readFileSync(declinedFile(), "utf8")) : { topics: [], refreshes: [] };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (!file || !existsSync(file)) {
    console.error("usage: npm run seo:declined -- <file with the closed pull requests as JSON>");
    process.exit(1);
  }
  const known = loadDeclined();
  const merged = mergeDeclined(known, declinedFrom(JSON.parse(readFileSync(file, "utf8"))));
  writeFileSync(declinedFile(), JSON.stringify(merged, null, 2) + "\n");
  const added = merged.topics.length + merged.refreshes.length - known.topics.length - known.refreshes.length;
  console.log(`seo declined: ${merged.topics.length} rejected topic(s), ${merged.refreshes.length} rejected refresh(es); ${added} newly recorded`);
}
