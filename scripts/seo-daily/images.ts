// Part 7 of the page report: every image on a generated page, from the page's own data.

import { drawDiagram } from "../../src/seo/diagrams";
import { IMAGE_HEIGHT, IMAGE_WIDTH, imageBlocks, productImage, type GeneratedPageContent } from "../../src/seo/generatedPage";
import { imageBytes } from "./context";
import type { ImageReport } from "./report";

/** Each image with its source, alt text, dimensions and file size, or why there are none. */
export function imageReport(page: GeneratedPageContent): ImageReport[] | { none: string } {
  const images = imageBlocks(page).map(({ block: b }): ImageReport => {
    if (b.type === "productImage") {
      const image = productImage(b.productId!);
      return { source: "catalogue photograph of `" + b.productId + "`: " + image.src, alt: image.alt, width: IMAGE_WIDTH, height: IMAGE_HEIGHT, bytes: imageBytes(image.src) ?? 0 };
    }
    const d = drawDiagram(b.diagram!, b.productIds!);
    return {
      source: "**diagram drawn by code** from catalogue numbers: " + b.diagram + " of " + b.productIds!.map((id) => "`" + id + "`").join(", "),
      alt: d.alt,
      width: d.width,
      height: d.height,
      bytes: Buffer.byteLength(d.svg),
    };
  });
  return images.length
    ? images
    : { none: "The writer added no image. A page without one is a valid outcome; images are used only where a product is discussed or a size or thickness comparison helps." };
}
