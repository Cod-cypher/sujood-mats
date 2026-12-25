// One structured-output call, with the checks every caller needs.
//
// A model can, rarely, return a response that does not match the schema it was given:
// the stop reason is then "schema_enforcement_failed", or the text is not valid JSON and
// the SDK's parser throws. Asking again usually works, so those cases are retried a
// limited number of times. A refusal or a response cut off at max_tokens is not retried:
// the same request would end the same way.

import Anthropic from "@anthropic-ai/sdk";

/** How many times a call is made in all when its response keeps failing the schema. */
export const SCHEMA_ATTEMPTS = 3;

/** The parts of a parsed response this needs. The SDK's parsed message fits it. */
interface ParsedResponse<T> {
  stop_reason: string | null;
  stop_details?: { category?: string | null } | null;
  parsed_output: T | null;
}

/** The SDK's own error for output it could not parse, as opposed to an error from the API. */
const isParseError = (error: unknown) => error instanceof Anthropic.AnthropicError && !(error instanceof Anthropic.APIError);

/**
 * Make the call and return its parsed output. `what` names the thing asked for in error
 * messages, e.g. "the page" or "the evaluation".
 */
export async function structured<T>(what: string, call: () => Promise<ParsedResponse<T>>, attempts = SCHEMA_ATTEMPTS): Promise<T> {
  let problem = "";
  for (let attempt = 1; attempt <= attempts; attempt++) {
    let response: ParsedResponse<T>;
    try {
      response = await call();
    } catch (error) {
      if (!isParseError(error)) throw error;
      problem = (error as Error).message;
      console.error(`${what}: the response could not be parsed (attempt ${attempt} of ${attempts}).`);
      continue;
    }
    if (response.stop_reason === "refusal") throw new Error(`the model declined to produce ${what} (${response.stop_details?.category ?? "no category given"})`);
    if (response.stop_reason === "max_tokens") throw new Error(`${what} was cut off at max_tokens`);
    if (response.stop_reason !== "schema_enforcement_failed" && response.parsed_output) return response.parsed_output;
    problem = response.stop_reason === "schema_enforcement_failed" ? "stop reason schema_enforcement_failed" : "no parsed output";
    console.error(`${what}: the response did not match its schema (attempt ${attempt} of ${attempts}).`);
  }
  throw new Error(`${what} did not match its schema after ${attempts} attempts (${problem})`);
}
