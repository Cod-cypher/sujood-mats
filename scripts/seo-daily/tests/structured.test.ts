// A response that does not match its schema is asked for again; a refusal or a cut-off is not.

import assert from "node:assert/strict";
import { test } from "node:test";

import Anthropic from "@anthropic-ai/sdk";

import { SCHEMA_ATTEMPTS, structured } from "../structured";

const ok = { stop_reason: "end_turn", parsed_output: { value: 1 } };
const schemaFailed = { stop_reason: "schema_enforcement_failed", parsed_output: null };

/** A call that returns each of `responses` in turn, and counts how often it was made. */
function calls(responses: (object | Error)[]) {
  let made = 0;
  const call = async () => {
    const next = responses[made++];
    if (next instanceof Error) throw next;
    return next as { stop_reason: string | null; parsed_output: { value: number } | null };
  };
  return { call, made: () => made };
}

test("a good response is returned without a second call", async () => {
  const c = calls([ok]);
  assert.deepEqual(await structured("the thing", c.call), { value: 1 });
  assert.equal(c.made(), 1);
});

test("schema_enforcement_failed is retried", async () => {
  const c = calls([schemaFailed, ok]);
  assert.deepEqual(await structured("the thing", c.call), { value: 1 });
  assert.equal(c.made(), 2);
});

test("a response the SDK could not parse is retried", async () => {
  const c = calls([new Anthropic.AnthropicError("Failed to parse structured output: SyntaxError"), ok]);
  assert.deepEqual(await structured("the thing", c.call), { value: 1 });
  assert.equal(c.made(), 2);
});

test("a missing parsed output is retried", async () => {
  const c = calls([{ stop_reason: "end_turn", parsed_output: null }, ok]);
  assert.deepEqual(await structured("the thing", c.call), { value: 1 });
});

test("it gives up after the allowed attempts and says why", async () => {
  const c = calls(Array.from({ length: SCHEMA_ATTEMPTS + 2 }, () => schemaFailed));
  await assert.rejects(structured("the thing", c.call), /the thing did not match its schema after \d+ attempts \(stop reason schema_enforcement_failed\)/);
  assert.equal(c.made(), SCHEMA_ATTEMPTS);
});

test("a refusal is not retried", async () => {
  const c = calls([{ stop_reason: "refusal", stop_details: { category: "bio" }, parsed_output: null }, ok]);
  await assert.rejects(structured("the thing", c.call), /declined to produce the thing \(bio\)/);
  assert.equal(c.made(), 1);
});

test("a response cut off at max_tokens is not retried", async () => {
  const c = calls([{ stop_reason: "max_tokens", parsed_output: null }, ok]);
  await assert.rejects(structured("the thing", c.call), /cut off at max_tokens/);
  assert.equal(c.made(), 1);
});

test("an error from the API is passed on, not retried", async () => {
  const apiError = new Anthropic.APIError(500, undefined, "server error", undefined);
  const c = calls([apiError, ok]);
  await assert.rejects(structured("the thing", c.call), (e) => e === apiError);
  assert.equal(c.made(), 1);
});
