// Section 7: at most two link insertions in older pages, each shown in the report as the
// section it goes into followed by the one added sentence.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { SeoPage } from "../../../src/seo/types";
import { CONFIG } from "../config";
import { pageParts } from "../pageParts";
import { buildReport } from "../report";
import { runChecks } from "../validate";
import { goodPage, testContext } from "./fixtures";

const wool: SeoPage = {
  path: "/wool-prayer-mats/",
  title: "Wool Prayer Mats | Sujood Mats",
  description: "About wool mats.",
  kicker: "Guide",
  h1: "Wool Prayer Mats",
  lede: "Intro.",
  bodyHtml: "<h2>Why choose wool</h2><p>It lasts.</p><h2>How to care for a wool prayer mat</h2><ul><li>Shake it out.</li><li>Do not soak it.</li></ul>",
  faqs: [],
  related: [],
  schema: "article",
  updated: "2026-09-17",
  cardTitle: "Wool",
  cardBlurb: "Natural",
};

test("limit: at most two link insertions per new page", () => {
  assert.equal(CONFIG.checks.inboundLinksMax, 2);
  const page = goodPage();
  const link = page.inboundLinks![0];
  const sources = ["/a/", "/b/", "/c/"].map((path) => ({ path, headings: [link.afterHeading], inboundCount: 0 }));
  page.inboundLinks = sources.map((s) => ({ ...link, from: s.path }));
  const check = (n: number) => runChecks({ ...page, inboundLinks: page.inboundLinks!.slice(0, n) }, testContext({ linkSources: sources })).find((c) => c.id === "inbound-links")!;
  assert.equal(check(2).pass, true, check(2).problems.join("; "));
  assert.equal(check(3).pass, false);
  assert.match(check(3).problems.join(), /3 inbound links; the limit is 2/);
});

test("no insertion is a valid outcome", () => {
  const page = goodPage();
  page.inboundLinks = [];
  assert.equal(runChecks(page, testContext()).find((c) => c.id === "inbound-links")!.pass, true);
});

test("report: an insertion is shown as the section as it reads now, then the one added line", () => {
  const link = goodPage().inboundLinks![0];
  const section = pageParts(wool).find((s) => s.heading === link.afterHeading)!;
  const md = buildReport({
    page: { url: "https://sujoodmats.com/x/", title: "T", description: "D", model: "m" },
    topic: { notRun: "x" },
    overlap: { notRun: "x" },
    checks: runChecks(goodPage(), testContext()),
    quality: { notRun: "x" },
    claims: { notRun: "x" },
    products: { ids: [], priceRendering: "none" },
    images: { none: "x" },
    links: { out: [], inbound: [{ ...link, sectionBefore: section.text.split("\n").filter(Boolean) }] },
  });
  assert.ok(
    md.includes(
      ['- `/wool-prayer-mats/`, section "How to care for a wool prayer mat":', "  ```diff", "    - Shake it out.", "    - Do not soak it.", `  + ${link.sentence}`, "  ```"].join("\n")
    ),
    md.slice(md.indexOf("## 8.")),
  );
  assert.match(md, /nothing else in that page changes/);
});

test("report: no insertions says so", () => {
  const md = buildReport({
    page: { url: "https://sujoodmats.com/x/", title: "T", description: "D", model: "m" },
    topic: { notRun: "x" },
    overlap: { notRun: "x" },
    checks: runChecks(goodPage(), testContext()),
    quality: { notRun: "x" },
    claims: { notRun: "x" },
    products: { ids: [], priceRendering: "none" },
    images: { none: "x" },
    links: { out: [], inbound: [] },
  });
  assert.match(md, /None\. No existing page had a natural place for one\./);
});
