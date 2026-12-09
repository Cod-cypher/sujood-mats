/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Explanatory diagrams for generated pages. They are drawn here, by code, from the
// numbers in the product catalogue, so a diagram can never show a size or thickness the
// catalogue does not state. A page can only ask for one of these by name.

import { PRODUCTS } from "../data";
import { esc } from "./escape";

export const DIAGRAMS = ["size-comparison", "thickness-comparison"] as const;
export type DiagramName = (typeof DIAGRAMS)[number];

const short = (name: string) => name.replace(/^The /, "");

/** "120cm × 70cm (Full Stance)" -> { length: 120, width: 70 } */
export function parseDimensions(text: string): { length: number; width: number } | undefined {
  const m = text.match(/(\d+(?:\.\d+)?)\s*cm\s*[×x]\s*(\d+(?:\.\d+)?)\s*cm/i);
  return m ? { length: Number(m[1]), width: Number(m[2]) } : undefined;
}

/** "12mm (Orthopedic Cushioning)" -> 12 */
export function parseThickness(text: string): number | undefined {
  const m = text.match(/(\d+(?:\.\d+)?)\s*mm/i);
  return m ? Number(m[1]) : undefined;
}

export interface Diagram {
  svg: string;
  /** What the diagram shows, in words: used as its accessible label and in reports. */
  alt: string;
  width: number;
  height: number;
}

const frame = (width: number, height: number, alt: string, body: string) =>
  `<svg class="diagram" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${esc(alt)}" style="max-width:100%;height:auto;font-family:inherit">
${body}
      </svg>`;

/** Each mat as a rectangle to the same scale, side by side, labelled with its size. */
function sizeComparison(ids: string[]): Diagram {
  const mats = ids.map((id) => {
    const p = PRODUCTS.find((x) => x.id === id);
    const d = p && parseDimensions(p.dimensions);
    if (!p || !d) throw new Error(`size-comparison: the catalogue has no dimensions for "${id}"`);
    return { name: short(p.name), ...d };
  });
  const scale = 2; // pixels per centimetre
  const gap = 36;
  const top = 12;
  const tallest = Math.max(...mats.map((m) => m.length)) * scale;
  const width = mats.reduce((n, m) => n + m.width * scale, 0) + gap * (mats.length + 1);
  const height = top + tallest + 58;
  let x = gap;
  const body = mats
    .map((m) => {
      const w = m.width * scale;
      const h = m.length * scale;
      const y = top + tallest - h;
      const cx = x + w / 2;
      const out = `        <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="1.5" />
        <text x="${cx}" y="${top + tallest + 24}" text-anchor="middle" font-size="15" font-weight="600" fill="currentColor">${esc(m.name)}</text>
        <text x="${cx}" y="${top + tallest + 46}" text-anchor="middle" font-size="14" fill="currentColor" fill-opacity="0.8">${m.length} × ${m.width} cm</text>`;
      x += w + gap;
      return out;
    })
    .join("\n");
  const alt = `Size comparison to the same scale: ${mats.map((m) => `${m.name} ${m.length} by ${m.width} cm`).join("; ")}.`;
  return { svg: frame(width, height, alt, body), alt, width, height };
}

/** Each mat's thickness as a horizontal bar to the same scale, labelled in millimetres. */
function thicknessComparison(ids: string[]): Diagram {
  const mats = ids.map((id) => {
    const p = PRODUCTS.find((x) => x.id === id);
    const mm = p && parseThickness(p.thickness);
    if (!p || mm === undefined) throw new Error(`thickness-comparison: the catalogue has no thickness for "${id}"`);
    return { name: short(p.name), mm };
  });
  const scale = 6; // pixels per millimetre
  const width = 560;
  const label = 24; // room for the label above each bar
  const gap = 20; // space between one bar and the next label
  // Each bar sits directly under its own label, and the next label follows the bar.
  let y = 10;
  const body = mats
    .map((m) => {
      const h = m.mm * scale;
      const out = `        <text x="2" y="${y + 16}" font-size="15" font-weight="600" fill="currentColor">${esc(m.name)}: ${m.mm} mm</text>
        <rect x="2" y="${y + label}" width="${width - 4}" height="${h}" rx="3" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="1.5" />`;
      y += label + h + gap;
      return out;
    })
    .join("\n");
  const height = y - gap + 8;
  const alt = `Thickness comparison to the same scale: ${mats.map((m) => `${m.name} ${m.mm} mm`).join("; ")}.`;
  return { svg: frame(width, height, alt, body), alt, width, height };
}

/** Draw a named diagram for the given catalogue IDs. Throws on an unknown name, ID or missing number. */
export function drawDiagram(name: string, productIds: string[]): Diagram {
  if (productIds.length < 2) throw new Error(`${name}: a comparison needs at least two products`);
  if (name === "size-comparison") return sizeComparison(productIds);
  if (name === "thickness-comparison") return thicknessComparison(productIds);
  throw new Error(`there is no diagram called "${name}"; the diagrams are ${DIAGRAMS.join(", ")}`);
}
