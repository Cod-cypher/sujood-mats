/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Every server-rendered SEO page, keyed by canonical path. Add a page here and it
// is routed by server.ts, listed on /guides/ and included in /sitemap.xml.

import { esc } from "./escape";
import { GENERATED_CONTENT, REDIRECTS } from "./generated/index";
import { generatedPath, toSeoPage, withInboundLinks, type InboundLink } from "./generatedPage";
import { renderPage } from "./layout";
import { PRODUCT_PAGES } from "./products";
import { absoluteUrl } from "./site";
import type { SeoPage } from "./types";

import { prayerMatGuide } from "./pages/prayer-mat-guide";
import { orthopedicPrayerMats } from "./pages/orthopedic-prayer-mats";
import { travelPrayerMats } from "./pages/travel-prayer-mats";
import { woolPrayerMats } from "./pages/wool-prayer-mats";
import { silkPrayerMats } from "./pages/silk-prayer-mats";
import { prayerMatMaterialsCompared } from "./pages/prayer-mat-materials-compared";
import { prayerMatThickness } from "./pages/prayer-mat-thickness";
import { prayerMatSizeGuide } from "./pages/prayer-mat-size-guide";
import { nonSlipPrayerMats } from "./pages/non-slip-prayer-mats";
import { prayerMatsForElderly } from "./pages/prayer-mats-for-elderly";
import { howToCleanAPrayerMat } from "./pages/how-to-clean-a-prayer-mat";
import { prayerMatGifts } from "./pages/prayer-mat-gifts";
import { islamicGeometricPatternsPrayerMats } from "./pages/islamic-geometric-patterns-prayer-mats";
import { prayerRugs } from "./pages/prayer-rugs";
import { luxuryPrayerMats } from "./pages/luxury-prayer-mats";
import { velvetPrayerMats } from "./pages/velvet-prayer-mats";

export const HOME_UPDATED = "2026-09-20";

// Commercial pages. Kept out of GUIDES so /guides/ and its ItemList stay as they are,
// and listed after the product pages so existing sitemap entries keep their order.
const WRITTEN_SHOP_PAGES: SeoPage[] = [luxuryPrayerMats, velvetPrayerMats];

const HAND_WRITTEN_GUIDES: SeoPage[] = [
  prayerMatGuide,
  orthopedicPrayerMats,
  travelPrayerMats,
  woolPrayerMats,
  silkPrayerMats,
  prayerMatMaterialsCompared,
  prayerMatThickness,
  prayerMatSizeGuide,
  nonSlipPrayerMats,
  prayerMatsForElderly,
  howToCleanAPrayerMat,
  prayerMatGifts,
  islamicGeometricPatternsPrayerMats,
  prayerRugs,
];

// Pages from the daily generator (src/seo/generated/*.json). A link in one of them is
// rendered only if it points at a page that exists.
const linkable = new Set([
  "/",
  "/guides/",
  ...[...HAND_WRITTEN_GUIDES, ...PRODUCT_PAGES, ...WRITTEN_SHOP_PAGES].map((p) => p.path),
  ...GENERATED_CONTENT.map((c) => generatedPath(c.slug)),
]);
export const isLinkablePath = (path: string) => linkable.has(path);

// Sentences that generated pages add to older pages so those link to them. The older
// page's file is untouched; the sentence is inserted here, when the page list is built.
const inbound = new Map<string, InboundLink[]>();
for (const c of GENERATED_CONTENT) {
  for (const link of c.inboundLinks ?? []) inbound.set(link.from, [...(inbound.get(link.from) ?? []), link]);
}
/** How many such sentences a page already carries. */
export const inboundLinkCount = (path: string) => inbound.get(path)?.length ?? 0;
const linked = (p: SeoPage): SeoPage =>
  inbound.has(p.path) ? { ...p, bodyHtml: withInboundLinks(p.bodyHtml, inbound.get(p.path)!, isLinkablePath) } : p;

// A generated file whose address is that of a hand-written guide is a refreshed version
// of it and is served in its place. The hand-written file stays in the repository;
// deleting the generated file brings it back.
const handWrittenPaths = new Set(HAND_WRITTEN_GUIDES.map((p) => p.path));
const refreshed = new Map(GENERATED_CONTENT.filter((c) => handWrittenPaths.has(generatedPath(c.slug))).map((c) => [generatedPath(c.slug), c]));
/** True when the page at this address is a refreshed version of a hand-written guide. */
export const isRefreshed = (path: string) => refreshed.has(path);

const SHOP_PAGES: SeoPage[] = WRITTEN_SHOP_PAGES.map(linked);
const WRITTEN_GUIDES: SeoPage[] = HAND_WRITTEN_GUIDES.map((p) => (refreshed.has(p.path) ? toSeoPage(refreshed.get(p.path)!, isLinkablePath, p.bodyHtml) : p)).map(linked);
const GENERATED_PAGES: SeoPage[] = GENERATED_CONTENT.filter((c) => !refreshed.has(generatedPath(c.slug))).map((c) => linked(toSeoPage(c, isLinkablePath)));
/** The version of a guide that is live now: the refreshed one if there is one. */
const live = (p: SeoPage) => WRITTEN_GUIDES.find((g) => g.path === p.path) ?? p;

// Pages whose job is to sell: the shop pages, the product pages, and the guides listed
// here that are really category pages. They link to products, not out to guides.
const COMMERCIAL_GUIDES = new Set(["/prayer-rugs/"]);
const commercial = new Set(["/", ...COMMERCIAL_GUIDES, ...WRITTEN_SHOP_PAGES.map((p) => p.path), ...PRODUCT_PAGES.map((p) => p.path)]);
/** True for a page whose job is to sell rather than to explain. */
export const isCommercialPage = (path: string) => commercial.has(path);

/**
 * Pages that may be given a sentence linking to a new generated page: guides only.
 * A commercial page is never given a link out to a guide.
 */
export const LINK_SOURCE_PAGES: SeoPage[] = [...WRITTEN_GUIDES, ...GENERATED_PAGES].filter((p) => !isCommercialPage(p.path));

/** The hand-written version of a guide, whether or not a refreshed version is being served in its place. */
export const handWrittenGuide = (path: string) => HAND_WRITTEN_GUIDES.find((p) => p.path === path);

const GUIDES: SeoPage[] = [...WRITTEN_GUIDES, ...GENERATED_PAGES];

const cardList = (pages: SeoPage[]) =>
  `      <div class="related">
${pages.map((p) => `        <a href="${esc(p.path)}"><strong>${esc(p.cardTitle)}</strong>${esc(p.cardBlurb)}</a>`).join("\n")}
      </div>`;

const guidesHub: SeoPage = {
  path: "/guides/",
  title: "Prayer Mat Guides: Choosing, Sizing & Care | Sujood Mats",
  description:
    "All Sujood prayer mat guides in one place: how to choose a prayer mat, orthopedic, wool, silk and travel mats, sizes, thickness, cleaning, gifts and designs.",
  kicker: "Guides",
  h1: "Prayer Mat Guides",
  lede:
    "Practical, straightforward guides to choosing, using and caring for a prayer mat, plus details on each of our mats.",
  schema: "collection",
  updated: "2026-09-17",
  cardTitle: "All guides",
  cardBlurb: "Choosing, sizing & care",
  related: [],
  faqs: [],
  bodyHtml: `
      <h2>Start here</h2>
${cardList([prayerMatGuide, prayerMatMaterialsCompared, prayerRugs].map(live))}

      <h2>By type &amp; material</h2>
${cardList([orthopedicPrayerMats, woolPrayerMats, silkPrayerMats, travelPrayerMats].map(live))}

      <h2>Size, thickness &amp; grip</h2>
${cardList([prayerMatSizeGuide, prayerMatThickness, nonSlipPrayerMats].map(live))}

      <h2>Care, gifts &amp; design</h2>
${cardList([howToCleanAPrayerMat, prayerMatsForElderly, prayerMatGifts, islamicGeometricPatternsPrayerMats].map(live))}

      <h2>Our prayer mats</h2>
${cardList(PRODUCT_PAGES)}
${GENERATED_PAGES.length ? `\n      <h2>More guides</h2>\n${cardList([...GENERATED_PAGES].reverse())}\n` : ""}`,
  jsonLd: [
    {
      "@type": "CollectionPage",
      "@id": `${absoluteUrl("/guides/")}#collection`,
      name: "Prayer Mat Guides",
      url: absoluteUrl("/guides/"),
      mainEntity: {
        "@type": "ItemList",
        itemListElement: [...GUIDES, ...PRODUCT_PAGES].map((p, i) => ({
          "@type": "ListItem",
          position: i + 1,
          url: absoluteUrl(p.path),
          name: p.cardTitle,
        })),
      },
    },
  ],
};

// Generated pages go last so existing sitemap entries keep their order.
export const SEO_PAGES: SeoPage[] = [
  guidesHub,
  ...WRITTEN_GUIDES,
  ...PRODUCT_PAGES,
  ...SHOP_PAGES,
  ...GENERATED_PAGES,
];

const byPath = new Map(SEO_PAGES.map((p) => [p.path, p]));

export const findSeoPage = (path: string) => byPath.get(path);

// Addresses of pages that were merged into another page (src/seo/redirects.json). A
// redirect is followed only while its target exists and its own address is free.
const redirects = new Map(REDIRECTS.filter((r) => byPath.has(r.to) && !byPath.has(r.from)).map((r) => [r.from, r.to]));
/** Where a retired address now leads, if anywhere. */
export const findRedirect = (path: string) => redirects.get(path);

// Pages are static between deploys, so render each once and reuse the HTML.
const htmlCache = new Map<string, string>();
export function renderSeoPage(page: SeoPage): string {
  let html = htmlCache.get(page.path);
  if (!html) {
    html = renderPage(page, findSeoPage);
    htmlCache.set(page.path, html);
  }
  return html;
}
