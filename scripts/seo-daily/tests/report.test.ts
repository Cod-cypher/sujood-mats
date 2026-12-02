// The pull request description: fixed layout, "not run" shown as such, missing parts refuse.

import assert from "node:assert/strict";
import { test } from "node:test";

import { buildReport, type RunReport } from "../report";
import { runChecks } from "../validate";
import { goodPage, testContext } from "./fixtures";

const run = (overrides: Partial<RunReport> = {}): RunReport => ({
  page: { url: "https://sujoodmats.com/prayer-mat-on-carpet/", title: "T", description: "D", model: "test-model" },
  topic: { notRun: "No backlog yet." },
  overlap: { notRun: "No overlap stage yet." },
  checks: runChecks(goodPage(), testContext()),
  quality: { notRun: "No evaluator yet." },
  claims: { notRun: "No evaluator yet." },
  products: { ids: ["rawdah-ortho"], priceRendering: "1 amount(s): $185." },
  images: { none: "Text only." },
  links: { out: ["/wool-prayer-mats/"], inbound: goodPage().inboundLinks! },
  ...overrides,
});

test("report: has all eight parts in order", () => {
  const md = buildReport(run());
  const heads = [...md.matchAll(/^## (\d)\. /gm)].map((m) => m[1]);
  assert.deepEqual(heads, ["1", "2", "3", "4", "5", "6", "7", "8"]);
});

test("report: a stage that did not run says so and gives the reason", () => {
  const md = buildReport(run());
  assert.match(md, /## 4\. Quality scorecard\n\n\*\*Not run\.\*\* No evaluator yet\./);
  assert.doesNotMatch(md.split("## 4.")[1].split("## 5.")[0], /pass/i);
});

test("report: a failed check is shown as FAIL with its measured value", () => {
  const page = goodPage();
  page.title = "Too short";
  const md = buildReport(run({ checks: runChecks(page, testContext()) }));
  assert.match(md, /\*\*1 of \d+ failed\.\*\*/);
  assert.match(md, /\| Title length \| 9 characters \| 30 to 60 \| \*\*FAIL\*\* \|/);
});

test("report: a missing part refuses to build", () => {
  const broken = run();
  delete (broken as Partial<RunReport>).quality;
  assert.throws(() => buildReport(broken), /"quality" is missing; the pull request must not be opened/);
});

test("report: no checks refuses to build", () => {
  assert.throws(() => buildReport(run({ checks: [] })), /"checks" is empty/);
});

test("report: a second quality attempt must say what the first failed on", () => {
  const quality = {
    attempt: 2 as const,
    runTotals: [83, 84, 86],
    criteria: [{ name: "Search intent", runs: [18, 18, 19], score: 18, max: 20, justification: "Answers early." }],
    total: 84,
    passMark: 80,
    floors: [{ name: "Accuracy", score: "17", min: "16", pass: true }],
    pass: true,
    enforced: true,
  };
  assert.throws(() => buildReport(run({ quality })), /firstAttempt/);
  const md = buildReport(run({ quality: { ...quality, firstAttempt: { failedOn: "Accuracy 14 of 20", changed: "Removed an unsupported claim." } } }));
  assert.match(md, /First attempt failed on: Accuracy 14 of 20/);
});
