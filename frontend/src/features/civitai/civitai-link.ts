/** What a pasted Civitai link names: a model or one of its versions, an image or video, a creator or a tag. */
export type CivitaiLink =
  | { model: number; version?: number }
  | { version: number }
  | { media: number }
  | { creator: string }
  | { tag: string };

/** Reads a link to one of Civitai's sites; anything else is a search. */
export function civitaiLink(text: string): CivitaiLink | undefined {
  const raw = text.trim();
  if (!URL.canParse(raw)) return;
  const url = new URL(raw);
  if (!/^(?:www\.)?civitai\.(?:com|green|red)$/i.test(url.hostname)) return;
  // A download link names the version whose file it downloads.
  const [, kind, name] =
    /^\/(images|model-versions|models|tag|user|api\/download\/models)\/([^/]+)/.exec(
      url.pathname,
    ) ?? [];
  if (!kind || !name) return;
  if (kind === "user") return { creator: decodeURIComponent(name) };
  if (kind === "tag") return { tag: decodeURIComponent(name) };
  const id = Number(name);
  if (!Number.isInteger(id) || id <= 0) return;
  if (kind === "images") return { media: id };
  if (kind !== "models") return { version: id };
  const version = Number(url.searchParams.get("modelVersionId"));
  return { model: id, ...(version > 0 && { version }) };
}

/**
 * The version a model opens on: the one asked for, else the newest one this Studio runs, else the
 * newest. One in early access can't be downloaded yet, so it opens only when asked for.
 */
export const civitaiVersion = <V extends { id: number; baseModel: string; earlyAccess?: boolean }>(
  versions: V[],
  takers: (base: string) => unknown[],
  asked?: number,
) =>
  versions.find((v) => v.id === asked) ??
  versions.find((v) => !v.earlyAccess && takers(v.baseModel).length) ??
  versions.find((v) => !v.earlyAccess) ??
  versions[0];

/** An item's page on Civitai: civitai.com hides anything rated R or above, which civitai.red shows. */
export const civitaiPage = (source: string, restricted: boolean) =>
  restricted ? source.replace("//civitai.com/", "//civitai.red/") : source;
