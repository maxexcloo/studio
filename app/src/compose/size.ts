// One size vocabulary everywhere: "2:3 · 1.5K", the aspect and the long edge, as legacy's chip reads.
// Radiance takes `size` as "WxH" in multiples of 64, or no size for the model's native area.
export const ASPECTS = ["1:1", "2:3", "3:2", "3:4", "4:3", "9:16", "16:9"] as const;
export const EDGES = [1024, 1536, 2048] as const;

const ratio = (aspect: string) => {
  const [w = 1, h = 1] = aspect.split(":").map(Number);
  return w / h;
};

const round = (value: number) => Math.round(value / 64) * 64;

/** "1024x1536" for 2:3 at a 1.5K long edge. */
export function sizeOf(aspect: string, edge: number) {
  const r = ratio(aspect);
  return r >= 1 ? `${edge}x${round(edge / r)}` : `${round(edge * r)}x${edge}`;
}

/**
 * "1024x1536" from "1024 x 1536", "1024×1536" or "1024*1536", rounded to Radiance's multiples of 64;
 * undefined when it isn't a width and a height.
 */
export function customSize(text: string) {
  const match = /^\s*(\d{2,5})\s*[x×*]\s*(\d{2,5})\s*$/i.exec(text);
  if (!match) return undefined;
  const [width, height] = [Number(match[1]), Number(match[2])].map((each) =>
    Math.max(64, round(each)),
  );
  return `${width}x${height}`;
}

export function parseSize(size: string | undefined) {
  const [w, h] = (size ?? "").split("x").map(Number);
  return w && h ? { height: h, width: w } : undefined;
}

/** The closest named aspect, so 832 × 1216 still reads "2:3". */
export function aspectOf(width: number, height: number) {
  const r = width / height;
  return ASPECTS.reduce((best, each) =>
    Math.abs(Math.log(ratio(each) / r)) < Math.abs(Math.log(ratio(best) / r)) ? each : best,
  );
}

const edgeLabel = (edge: number) => `${+(edge / 1024).toFixed(1)}K`;

/** "2:3 · 1.5K", or "Auto Size" when the model picks. */
export function sizeLabel(size: string | undefined) {
  const parsed = parseSize(size);
  if (!parsed) return "Auto Size";
  return `${aspectOf(parsed.width, parsed.height)} · ${edgeLabel(Math.max(parsed.width, parsed.height))}`;
}

export const aspectRatio = (size: string | undefined, fallback = 1) => {
  const parsed = parseSize(size);
  return parsed ? parsed.width / parsed.height : fallback;
};

export const edgeOf = (size: string | undefined) => {
  const parsed = parseSize(size);
  return parsed ? Math.max(parsed.width, parsed.height) : EDGES[0];
};

export { edgeLabel };
