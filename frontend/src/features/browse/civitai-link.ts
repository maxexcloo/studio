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
  const [, kind, name] =
    /^\/(images|model-versions|models|tag|user)\/([^/]+)/.exec(url.pathname) ?? [];
  if (!kind || !name) return;
  if (kind === "user") return { creator: decodeURIComponent(name) };
  if (kind === "tag") return { tag: decodeURIComponent(name) };
  const id = Number(name);
  if (!Number.isInteger(id) || id <= 0) return;
  if (kind === "images") return { media: id };
  if (kind === "model-versions") return { version: id };
  const version = Number(url.searchParams.get("modelVersionId"));
  return { model: id, ...(version > 0 && { version }) };
}
