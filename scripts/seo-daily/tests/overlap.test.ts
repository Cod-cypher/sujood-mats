// Intent overlap near the limit: one judgement does not decide; three do, by the median.

import assert from "node:assert/strict";
import { test } from "node:test";

import { CONFIG } from "../config";
import { decide, medianScores, needsRecheck } from "../overlap";

const LIMIT = CONFIG.topics.intentOverlapMax;
const WITHIN = CONFIG.topics.intentOverlapRecheckWithin;
const s = (similarity: number, path = "/a/") => ({ path, similarity, reason: `scored ${similarity}` });

test("config: the limit is 70 and a score within 15 points of it is rechecked", () => {
  assert.deepEqual([LIMIT, WITHIN], [70, 15]);
});

test("recheck: a first score within 15 points of the limit, on either side, is rechecked", () => {
  assert.equal(needsRecheck([s(LIMIT)]), true);
  assert.equal(needsRecheck([s(LIMIT - WITHIN)]), true);
  assert.equal(needsRecheck([s(LIMIT + WITHIN)]), true);
  assert.equal(needsRecheck([s(72)]), true, "the washing machine query's first score");
});

test("recheck: a clear score is decided on one judgement", () => {
  assert.equal(needsRecheck([s(LIMIT - WITHIN - 1)]), false);
  assert.equal(needsRecheck([s(LIMIT + WITHIN + 1)]), false);
  assert.equal(needsRecheck([s(93)]), false, "the knee pain query's score");
  assert.equal(needsRecheck([s(45), s(12, "/b/")]), false);
});

test("recheck: it is the highest page score that counts", () => {
  assert.equal(needsRecheck([s(10), s(68, "/b/")]), true);
});

test("median: each page gets the middle of its three scores, with all three kept", () => {
  const scores = medianScores([
    [s(72, "/clean/"), s(20, "/size/")],
    [s(82, "/clean/"), s(25, "/size/")],
    [s(66, "/clean/"), s(15, "/size/")],
  ]);
  assert.deepEqual(scores.map((x) => [x.path, x.similarity, x.runs]), [
    ["/clean/", 72, [72, 82, 66]],
    ["/size/", 20, [20, 25, 15]],
  ]);
  assert.equal(scores[0].reason, "scored 72", "the reason comes from the run that gave the median");
});

test("median: one high reading does not reject a topic, and one low reading does not save it", () => {
  // 72 / 60 / 64: the median 64 is under the limit, so the topic is accepted.
  assert.equal(decide(medianScores([[s(72)], [s(60)], [s(64)]])), undefined);
  // 66 / 82 / 75: the median 75 is over the limit, so the topic is rejected.
  assert.equal(decide(medianScores([[s(66)], [s(82)], [s(75)]]))!.similarity, 75);
});
