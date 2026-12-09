// Builds the topic backlog from the collected search data:  npm run seo:topics
//
//   npm run seo:topics                  build, print the summary, save backlog.json
//   npm run seo:topics -- --dry-run     build and print; save nothing
//   npm run seo:topics -- --no-model    skip the model's classification (rules only)
//
// Reads .seo-research/evidence.json (written by `npm run seo:research`) and
// seo/manual-topics.txt. SEO_AVOID may hold the titles of open pull requests, one per
// line. The backlog is saved on the state branch when it is checked out.

import "dotenv/config";

import Anthropic from "@anthropic-ai/sdk";

import { knownPages, ownNames } from "./context";
import { loadDeclined } from "./declined";
import { loadEvidence, rejectedPages } from "./research";
import { stateFile } from "./state";
import { buildBacklog, loadBacklog, readManualTopics, saveBacklog, summary } from "./topics";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const useModel = !args.includes("--no-model");

async function main() {
  const evidence = loadEvidence();
  if (!evidence) console.log("No fresh search data (run `npm run seo:research`). Only the manual list can produce topics.");
  if (useModel && !process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set. Put it in .env, or pass --no-model.");

  const waiting = (process.env.SEO_AVOID || "").split("\n").map((t) => t.trim()).filter(Boolean);
  const file = stateFile("backlog.json");

  const items = await buildBacklog(
    {
      evidence,
      manual: readManualTopics(),
      pages: knownPages(waiting),
      ownNames,
      // Never tried again: failed the quality gate twice, or closed by the reviewer.
      rejected: [
        ...rejectedPages().map((r) => ({ targetQuery: r.targetQuery, reason: `failed the quality gate twice on ${r.date}` })),
        ...loadDeclined().topics.map((t) => ({ targetQuery: t.targetQuery, reason: `rejected by the reviewer: pull request #${t.pr} was closed on ${t.date}` })),
      ],
    },
    useModel ? new Anthropic() : undefined
  );

  // A decision already made about a topic stays made: it was put in review, rejected, or
  // found to overlap an existing page by intent.
  for (const old of loadBacklog(file)) {
    if (old.status !== "in-review" && old.status !== "rejected" && !old.reason?.startsWith("intent overlap")) continue;
    const item = items.find((i) => i.targetQuery === old.targetQuery);
    // A topic whose pull request the reviewer closed is rejected, not still in review.
    if (item && item.status === "candidate") Object.assign(item, { status: old.status, reason: old.reason, updates: old.updates });
  }

  if (evidence) console.log(`Search data collected ${evidence.generatedAt.slice(0, 10)}.${evidence.problems.length ? ` Not read: ${evidence.problems.join("; ")}` : ""}`);
  console.log(useModel ? "" : "Model classification skipped: only wording rules were applied.\n");
  console.log(summary(items));

  if (dryRun) {
    console.log("\nDry run: nothing was saved.");
  } else {
    saveBacklog(file, items);
    console.log(`\nSaved ${items.length} items to ${file}`);
  }
}

main().catch((error: unknown) => {
  console.error(`seo:topics failed: ${error instanceof Anthropic.APIError ? `Claude API error ${error.status}: ${error.message}` : error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
