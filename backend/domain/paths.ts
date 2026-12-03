import path from "node:path";

/** A resolved native path for comparisons. */
export const pathKey = (value: unknown) => path.resolve(String(value || ""));

/** Whether a native path is inside a folder, optionally including the folder itself. */
export function isInside(base: unknown, file: unknown, { orSame = false } = {}) {
  if (!base || !file) return false;
  const relative = path.relative(pathKey(base), pathKey(file));
  return relative
    ? relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
    : orSame;
}
