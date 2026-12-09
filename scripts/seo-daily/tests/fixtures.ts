// Test fixtures for the structural checks. `goodPage()` passes every check against
// `testContext()`; each test changes one thing to make one check fail.
//
// Nothing in this folder is ever built or published: the page index is made only from
// src/seo/generated/*.json.

import type { GeneratedPageContent } from "../../../src/seo/generatedPage";
import type { ValidationContext } from "../validate";

const SENTENCES = [
  "A prayer mat that stays flat makes each movement feel steadier on the floor.",
  "Thicker padding spreads your weight when you kneel on tile or concrete.",
  "Natural fibres such as wool breathe well and keep their shape for years.",
  "Rolling a mat loosely for storage helps it lie flat the next time you use it.",
  "Choose a size that leaves room for your hands and forehead in prostration.",
  "A plain backing can slide on smooth floors, so look at what is underneath.",
];

/** About `words` words of plain filler, starting at a different sentence for each seed. */
export function filler(words: number, seed = 0): string {
  const out: string[] = [];
  for (let i = seed; out.join(" ").split(" ").length < words; i++) out.push(SENTENCES[i % SENTENCES.length]);
  return out.join(" ");
}

export const PRODUCTS = [
  { id: "rawdah-ortho", name: "The Rawdah Orthopedic", slug: "rawdah-orthopedic", price: 185 },
  { id: "silk-route", name: "The Silk Route Travel", slug: "silk-route-travel", price: 145 },
];

const PATHS = ["/", "/guides/", "/wool-prayer-mats/", "/prayer-mat-thickness/", "/non-slip-prayer-mats/", "/products/rawdah-orthopedic/"];

export function testContext(overrides: Partial<ValidationContext> = {}): ValidationContext {
  return {
    isLinkablePath: (p) => PATHS.includes(p),
    existing: [
      { path: "/wool-prayer-mats/", title: "Wool Prayer Mats: Handwoven & Natural | Sujood Mats", description: "Why choose a hand-woven wool prayer mat." },
      { path: "/prayer-mat-thickness/", title: "Prayer Mat Thickness Guide | Sujood Mats", description: "How thick a prayer mat should be." },
    ],
    products: PRODUCTS,
    catalogueText: "the rawdah orthopedic has a medical-grade memory foam core. free shipping on every order. some say it is permissible.",
    linkSources: [{ path: "/wool-prayer-mats/", headings: ["Why choose wool", "How to care for a wool prayer mat"], inboundCount: 0 }],
    imageBytes: () => 120_000,
    recentPages: [{ path: "/older-generated-page/", headings: ["What a stand is for", "Wall hooks and racks", "Keeping it tidy", "Costs"] }],
    ...overrides,
  };
}

export function goodPage(): GeneratedPageContent {
  return {
    slug: "prayer-mat-on-carpet",
    title: "Using a Prayer Mat on Carpet: A Guide | Sujood Mats",
    description:
      "How to stop a prayer mat moving or wrinkling on carpet, whether you still need one, and which kind of mat sits best on a soft floor at home.",
    kicker: "Guide",
    h1: "Using a prayer mat on carpet",
    lede: "A mat on carpet tends to creep and wrinkle. Here is why it happens and what helps.",
    cardTitle: "Prayer mat on carpet",
    cardBlurb: "Stop it creeping",
    updated: "2026-12-01",
    targetQueries: ["prayer mat on carpet"],
    related: ["/wool-prayer-mats/", "/prayer-mat-thickness/"],
    sections: [
      {
        heading: "Why mats move on carpet",
        blocks: [
          { type: "paragraph", text: `${filler(170, 0)} See our guide to [non-slip prayer mats](/non-slip-prayer-mats/).`, items: [] },
        ],
      },
      {
        heading: "Stopping the creep",
        blocks: [
          { type: "paragraph", text: filler(160, 1), items: [] },
          { type: "list", text: "", items: ["Use a gripper made for carpet.", "Lay the mat the same way each time."] },
        ],
      },
      {
        heading: "Is carpet enough cushioning",
        blocks: [{ type: "paragraph", text: `${filler(170, 2)} Our guide to [prayer mat thickness](/prayer-mat-thickness/) explains more.`, items: [] }],
      },
      {
        heading: "Which mat suits a carpeted room",
        blocks: [
          {
            type: "paragraph",
            text: `${filler(150, 3)} The [Rawdah Orthopedic](/products/rawdah-orthopedic/) costs $185. A [wool flatweave](/wool-prayer-mats/) sits flat.`,
            items: [],
          },
        ],
      },
    ],
    faqs: [
      { question: "Why does my prayer mat move on carpet?", answer: "Carpet gives under your weight, so each movement nudges the mat a little." },
      { question: "Do I need a prayer mat on carpet?", answer: "Many people use one for a clean, dedicated place. Views on the details differ." },
      { question: "How do I get creases out of a mat?", answer: "Lay it flat and let it settle for a day or two." },
    ],
    productIds: ["rawdah-ortho"],
    inboundLinks: [
      {
        from: "/wool-prayer-mats/",
        afterHeading: "How to care for a wool prayer mat",
        sentence: "If your wool mat sits on carpet, see [using a prayer mat on carpet](/prayer-mat-on-carpet/).",
      },
    ],
  };
}
