/** A saved Redlib feed: subreddits combined (`/r/a+b`) or a bookmarked user's posts. */
export interface RedlibFeed {
  id: string;
  name: string;
  path: string;
}

export const maxRedlibFeeds = 100;

export function isRedlibFeedPath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path.length <= 7000 &&
    (/^\/r\/[a-z0-9_]{2,21}(?:\+[a-z0-9_]{2,21})*$/i.test(path) ||
      /^\/user\/[\w-]{1,20}\/submitted$/.test(path))
  );
}

/** The user a Redlib page belongs to (`/u/name`, `/user/name/…`), as Reddit spells the name. */
export const redlibUser = (path: string) =>
  path.match(/^\/u(?:ser)?\/([\w-]{1,20})(?=[/?#]|$)/)?.[1];

/** A bookmarked user's feed: the posts they submitted. */
export const redlibUserFeed = (user: string) => ({
  name: `u/${user}`,
  path: `/user/${user}/submitted`,
});

/** The single subreddit a Redlib page belongs to (`/r/name`, `/r/name/…`), lowercased. */
export const redlibSubreddit = (path: string) =>
  path.match(/^\/r\/([a-z0-9_]{2,21})(?=[/?#]|$)/i)?.[1].toLowerCase();

/** A bookmarked subreddit's feed. */
export const redlibSubredditFeed = (name: string) => ({ name: `r/${name}`, path: `/r/${name}` });

export type RedlibStatus = "available" | "banned" | "private" | "restricted" | "unknown";

export const subredditName = /^[a-z0-9_]{2,21}$/;

/**
 * The subreddits in typed names, r/ paths or Redlib links, lowercased, deduplicated and sorted;
 * throws on an invalid name.
 */
export function redlibSubreddits(input: string) {
  const names = input
    .trim()
    .toLowerCase()
    .replace(/https?:\/\/[^\s/]+\/(?:r\/)?/g, "")
    .split(/[\s,+]+/)
    .filter(Boolean)
    .map((value) => value.replace(/^\/?r\//, "").replace(/\/$/, ""));
  const invalid = names.find((name) => !subredditName.test(name));
  if (invalid)
    throw new Error(`Invalid subreddit: ${invalid}. Use 2–21 letters, numbers or underscores.`);
  return [...new Set(names)].sort();
}

export const redlibFeedSubreddits = (path: string) =>
  path.slice(3).toLowerCase().split("+").filter(Boolean);

export const redlibFeedPath = (names: string[]) => `/r/${names.join("+")}`;

export function redlibPagePath(value: unknown) {
  if (
    typeof value !== "string" ||
    value.length > 8192 ||
    !value.startsWith("/") ||
    value.startsWith("//")
  )
    return;
  const origin = "https://redlib.invalid";
  if (!URL.canParse(value, origin)) return;
  const page = new URL(value, origin);
  if (page.origin === origin) return page.pathname + page.search + page.hash;
}

export function redlibPostId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9]{1,16}$/.test(value);
}
