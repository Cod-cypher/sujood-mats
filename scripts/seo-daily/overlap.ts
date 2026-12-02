// Overlap by intent: is a proposed topic the same question an existing page already
// answers, even when the words differ?
//
// The cheap shared-words test and the Search Console per-URL rule run first, in
// topics.ts. This is the last check: one model call that compares the target query and
// the planned angle with the title, heading and target query of every existing page,
// including hand-written pages, the guides hub and pages waiting in open pull requests.
// There is no embeddings service to measure this with, so the similarity is a model's
// judgement on a 0 to 100 scale, not a vector distance.

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

import { CONFIG } from "./config";
import type { OverlapReport } from "./report";
import type { BacklogItem, KnownPage } from "./topics";

const MODEL = process.env.SEO_MODEL || "claude-opus-5-5";

const OverlapSchema = z.object({
  pages: z.array(
    z.object({
      path: z.string().describe("The page's path or label exactly as given"),
      similarity: z.number().describe("0 to 100: how much of the proposed topic's question this page already answers"),
      reason: z.string().describe("One sentence"),
    })
  ),
});

const SYSTEM = `You compare a proposed guide topic with the pages a website already has, to stop it publishing the same answer twice.

For every existing page give a similarity from 0 to 100: how much of the question behind the proposed topic that page already answers.
- 90 to 100: the same question. A reader of the existing page would find nothing new.
- 70 to 89: mostly the same question; a new page would compete with the existing one.
- 40 to 69: a related question that shares some ground. A new page with its own focus is justified.
- 0 to 39: a different question.

Judge by what a searcher wants, not by shared words. "Prayer mat for tile floors" and "non-slip prayer mats" overlap heavily although they share few words; "wool prayer mat" and "wool prayer mat care" share many words but are different questions. A broad page that mentions a topic in one paragraph does not make a dedicated page on it redundant. Return every page you were given.`;

export interface OverlapResult {
  /** Every page with its similarity, most similar first. `runs` is present when it was judged three times. */
  scores: { path: string; similarity: number; reason: string; runs?: number[] }[];
  /** The page the topic collides with, if any reaches the limit. */
  collision?: { path: string; similarity: number; reason: string; runs?: number[] };
}

type Score = { path: string; similarity: number; reason: string; runs?: number[] };

/** True when the highest score is close enough to the limit that one judgement should not decide. */
export function needsRecheck(scores: { similarity: number }[]): boolean {
  const top = Math.max(0, ...scores.map((s) => s.similarity));
  return Math.abs(top - CONFIG.topics.intentOverlapMax) <= CONFIG.topics.intentOverlapRecheckWithin;
}

/** Per page, the median similarity over several judgements, with the reason from a run that gave the median. */
export function medianScores(runs: Score[][]): Score[] {
  return runs[0]
    .map((first) => {
      const all = runs.map((r) => r.find((s) => s.path === first.path)).filter((s): s is Score => Boolean(s));
      const sorted = [...all].sort((a, b) => a.similarity - b.similarity);
      const mid = sorted[Math.floor((sorted.length - 1) / 2)];
      return { path: first.path, similarity: mid.similarity, reason: mid.reason, runs: all.map((s) => s.similarity) };
    })
    .sort((a, b) => b.similarity - a.similarity);
}

/**
 * Compare a topic with every existing page. One judgement is enough when the answer is
 * clear. When the highest score lands near the limit, the comparison is made three times
 * and the median of each page's scores decides, so a borderline topic is not accepted or
 * rejected on a single reading.
 */
export async function intentOverlap(client: Anthropic, item: BacklogItem, pages: KnownPage[]): Promise<OverlapResult> {
  const first = await scoreOnce(client, item, pages);
  if (!needsRecheck(first)) return { scores: first, collision: decide(first) };
  const more = await Promise.all([scoreOnce(client, item, pages), scoreOnce(client, item, pages)]);
  const scores = medianScores([first, ...more]);
  return { scores, collision: decide(scores) };
}

async function scoreOnce(client: Anthropic, item: BacklogItem, pages: KnownPage[]): Promise<Score[]> {
  const label = (p: KnownPage) => (p.kind === "open pull request" ? `(open pull request) ${p.title}` : p.path);
  const response = await client.beta.messages.parse({
    model: MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: SYSTEM,
    messages: [
      {
        role: "user",
        content: `Proposed topic
Target query: ${item.targetQuery}
Supporting queries: ${item.supportingQueries.join("; ") || "none"}
What the page would cover: ${item.angle ?? "not stated"}

Existing pages (path or label | title | main heading | target query | kind):
${pages.map((p) => `${label(p)} | ${p.title} | ${p.h1} | ${p.targetQuery ?? "-"} | ${p.kind}`).join("\n")}`,
      },
    ],
    output_config: { effort: "medium", format: betaZodOutputFormat(OverlapSchema) },
  });
  if (response.stop_reason === "refusal") throw new Error(`the overlap check declined (${response.stop_details?.category ?? "no category given"})`);
  if (!response.parsed_output) throw new Error("the overlap check did not match the schema");
  const known = new Set(pages.map(label));
  return response.parsed_output.pages
    .filter((p) => known.has(p.path))
    .map((p) => ({ ...p, similarity: Math.max(0, Math.min(100, Math.round(p.similarity))) }))
    .sort((a, b) => b.similarity - a.similarity);
}

/** The most similar page, if it reaches the limit in config.json. */
export function decide(scores: { path: string; similarity: number; reason: string }[]) {
  const top = [...scores].sort((a, b) => b.similarity - a.similarity)[0];
  return top && top.similarity >= CONFIG.topics.intentOverlapMax ? top : undefined;
}

/** Part 2 of the pull request report. */
export function overlapReport(result: OverlapResult, item: BacklogItem): OverlapReport {
  const sc = item.evidence.searchConsole;
  return {
    closest: result.scores.slice(0, 3).map((s) => ({ path: s.path, score: s.similarity, runs: s.runs, reason: s.reason })),
    limit: CONFIG.topics.intentOverlapMax,
    searchConsoleCheck: sc
      ? sc.urls.length
        ? `our URLs shown for "${item.targetQuery}": ${sc.urls.map((u) => `${u.page} at position ${u.position} (${u.impressions} impressions)`).join(", ")}. None ranks at position ${CONFIG.topics.topPositionCovered} or better, and none is a page dedicated to the query.`
        : `no URL of ours is recorded for "${item.targetQuery}".`
      : `the topic did not come from Search Console, and Search Console shows no URL of ours for "${item.targetQuery}".`,
  };
}
