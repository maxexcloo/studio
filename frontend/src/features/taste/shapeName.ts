/** Common shapes as width and height. */
export const shapes: [number, number][] = [
  [1, 1],
  [4, 5],
  [3, 4],
  [2, 3],
  [9, 16],
  [5, 4],
  [4, 3],
  [3, 2],
  [16, 9],
  [21, 9],
];

/** A shape's readable name, such as "Portrait 2:3" or "Square 1:1". */
export function shapeName(shape: string) {
  const ratio = Number(shape);
  // Trained buckets round common shapes, such as 1344 × 768 for 16:9.
  const [near] = shapes
    .filter(([w, h]) => Math.abs(w / h - ratio) < 0.04)
    .sort(([a, b], [c, d]) => Math.abs(a / b - ratio) - Math.abs(c / d - ratio));
  const orientation = ratio > 1.02 ? "Landscape" : ratio < 0.98 ? "Portrait" : "Square";
  return `${orientation} ${near ? `${near[0]}:${near[1]}` : `${shape}:1`}`;
}

/** A shape as Taste stores it: its width-over-height ratio to two places, such as "0.67". */
export const shapeRatio = ([w, h]: [number, number]) => String(Math.round((w / h) * 100) / 100);
