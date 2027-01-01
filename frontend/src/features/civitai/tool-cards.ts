import type { PluginReaders, ToolLink, ToolReader } from "../../app/tools/readers";
import { clip, finish, list, num, str, strings, toolTitle, MOST } from "../../app/tools/words";
import { count } from "../../lib/values/format";
import { isRecord } from "../../lib/values/is-record";

function civitaiInfo(args: Record<string, unknown>, value: unknown) {
  if (!isRecord(value)) return undefined;
  const ctx = [str(args.query), str(args.kind) && toolTitle(str(args.kind)), str(args.base_model)]
    .filter(Boolean)
    .join(" · ");
  if (Array.isArray(value.items)) {
    const items = value.items.filter(isRecord);
    const isModel = items.some((x) => typeof x.type === "string" && typeof x.name === "string");
    return finish({
      context: ctx || undefined,
      badge: items.length ? count(items.length, isModel ? "Model" : "Item") : "None",
      rows: items.map((item) => {
        if (isModel) {
          const versions = list(item.versions).filter(isRecord);
          const base = str(versions[0]?.baseModel);
          return {
            title: str(item.name),
            badges: [str(item.type), str(item.creator), base].filter(Boolean),
            detail: strings(item.tags).slice(0, 6).join(", ") || undefined,
          };
        }
        const fallback = `${toolTitle(str(item.kind) || "Media")} #${item.id ?? ""}`;
        return {
          title: clip(str(item.prompt) || fallback, 100),
          badges: [
            str(item.kind) && toolTitle(str(item.kind)),
            str(item.model),
            str(item.baseModel),
            num(item.likes) ? `${item.likes} Likes` : "",
          ].filter(Boolean),
        };
      }),
    });
  }
  if (str(value.name) && str(value.type)) {
    const versions = list(value.versions).filter(isRecord);
    const words = versions.flatMap((v) => strings(v.trainedWords)).slice(0, 8);
    return finish({
      context: str(value.name),
      badge: [str(value.type), versions.length ? count(versions.length, "Version") : ""]
        .filter(Boolean)
        .join(" · "),
      lines: [
        ["Creator", str(value.creator)],
        ["Base", [...new Set(versions.map((v) => str(v.baseModel)).filter(Boolean))].join(", ")],
        ["Triggers", words.join(", ")],
        ["Tags", strings(value.tags).slice(0, 10).join(", ")],
        ["Description", clip(str(value.description), 240)],
      ],
    });
  }
  return undefined;
}

/** The models a call listed, or the one it read. */
const links = (value: Record<string, unknown>): ToolLink[] =>
  (Array.isArray(value.items) ? value.items : [value])
    .filter(
      (r): r is { id: number; name: string; type: string } =>
        isRecord(r) &&
        typeof r.id === "number" &&
        typeof r.name === "string" &&
        typeof r.type === "string",
    )
    .slice(0, MOST)
    .map((m) => ({ label: m.name, href: `/browse/civitai/models/${m.id}` }));

const POST_STATE: Record<string, string> = {
  draft: "Draft",
  failed: "Failed",
  published: "Published",
  sending: "Sending",
  unsure: "Not Sure",
};
const isPost = (v: unknown): v is Record<string, unknown> =>
  isRecord(v) && typeof v.state === "string" && v.state in POST_STATE;
const postTitle = (p: Record<string, unknown>) => str(p.title) || "Untitled Post";
/** The posts a call listed, or the one it made or changed. */
const posted = (value: unknown) =>
  (isRecord(value) && Array.isArray(value.items) ? value.items : [value]).filter(isPost);
const postInfo: ToolReader["info"] = ({ value }) => {
  const posts = posted(value);
  return posts.length
    ? finish({
        badge: posts.length > 1 ? count(posts.length, "Post") : POST_STATE[str(posts[0]!.state)],
        rows: posts.map((p) => ({
          title: postTitle(p),
          badges: [POST_STATE[str(p.state)]!, count(list(p.media).length, "Item")],
          detail: str(p.problem) || undefined,
        })),
      })
    : undefined;
};
const postLinks = (value: Record<string, unknown>): ToolLink[] =>
  posted(value)
    .filter((p) => str(p.url))
    .slice(0, MOST)
    .map((p) => ({ label: postTitle(p), href: str(p.url) }));

const info: ToolReader["info"] = ({ args, value }) => civitaiInfo(args, value);
export default {
  civitai: { info, links },
  civitai_install: {},
  civitai_look: {},
  civitai_post: { info: postInfo, links: postLinks },
  civitai_save: { info },
} satisfies PluginReaders<"civitai">;
