import type { PluginReaders, ToolLink, ToolReader } from "../../app/tools/readers";
import { clip, finish, list, num, str, MOST } from "../../app/tools/words";
import { count } from "../../lib/values/format";
import { isRecord } from "../../lib/values/is-record";

function redditInfo(args: Record<string, unknown>, value: unknown) {
  if (!isRecord(value)) return undefined;
  const posts = list(value.posts ?? (Array.isArray(value.items) ? value.items : [])).filter(
    isRecord,
  );
  if (posts.length && posts.some((p) => str(p.title) || str(p.subreddit))) {
    return finish({
      context: str(args.path) || undefined,
      badge: count(posts.length, "Post"),
      rows: posts.map((p) => ({
        title: clip(str(p.title) || `Post ${str(p.id)}`, 110),
        badges: [
          str(p.subreddit) && `r/${str(p.subreddit)}`,
          num(p.score) !== undefined ? `${p.score} pts` : "",
          list(p.media).length ? count(list(p.media).length, "Media", "Media") : "",
        ].filter(Boolean),
        detail: str(p.prompt) ? clip(str(p.prompt), 120) : undefined,
      })),
    });
  }
  if (isRecord(value.post)) {
    const p = value.post;
    const comments = list(value.comments);
    return finish({
      context: str(p.subreddit) ? `r/${str(p.subreddit)}` : undefined,
      badge: comments.length ? count(comments.length, "Comment") : "Post",
      lines: [
        ["Title", str(p.title)],
        ["Author", str(p.author) ? `u/${str(p.author)}` : ""],
        ["Score", num(p.score) !== undefined ? String(p.score) : ""],
        ["Prompt", clip(str(p.prompt), 200)],
        ["Text", clip(str(p.text), 240)],
      ],
    });
  }
  return undefined;
}

/** The posts a call looked at, or the one it read. */
const links = (value: Record<string, unknown>, name: string): ToolLink[] =>
  (name === "reddit_look" && Array.isArray(value.posts)
    ? value.posts
    : isRecord(value.post)
      ? [value.post]
      : [value]
  )
    .filter(
      (r): r is { id: string; title: string; subreddit: string } =>
        isRecord(r) &&
        typeof r.id === "string" &&
        typeof r.title === "string" &&
        typeof r.subreddit === "string" &&
        !!r.subreddit,
    )
    .slice(0, MOST)
    .map((p) => ({ label: p.title, href: `/browse/reddit/r/${p.subreddit}/comments/${p.id}` }));

const info: ToolReader["info"] = ({ args, value }) => redditInfo(args, value);
export default {
  reddit: { info, links },
  reddit_look: { info, links },
  reddit_save: { info },
} satisfies PluginReaders<"reddit">;
