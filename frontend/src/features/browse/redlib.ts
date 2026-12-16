import type { RedditFeed } from "../../data/plugins/reddit/queries";

/** A Reddit place: the front page (""), `/r/<names>` or a user's `/user/<name>/submitted`. */
export type Member = { kind: "subreddit" | "user"; name: string };

export const memberPath = (m: Member) =>
  m.kind === "user" ? `/user/${m.name}/submitted` : `/r/${m.name}`;
export const memberLabel = (m: Member) => `${m.kind === "user" ? "u" : "r"}/${m.name}`;
export const feedPlace = (f: RedditFeed) =>
  f.user ? `/user/${f.user}/submitted` : `/r/${(f.subreddits ?? []).join("+")}`;

/** The one subreddit or user a place shows, lowercased, or nothing for the front page and feeds. */
export function memberOf(place: string): Member | undefined {
  const sub = /^\/r\/([a-z0-9_]{2,21})$/i.exec(place)?.[1];
  if (sub) return { kind: "subreddit", name: sub.toLowerCase() };
  const user = /^\/user\/([\w-]{1,20})\/submitted$/i.exec(place)?.[1];
  if (user) return { kind: "user", name: user.toLowerCase() };
}

export const placeLabel = (place: string) => {
  const m = memberOf(place);
  return m ? memberLabel(m) : place.startsWith("/r/") ? place.slice(1) : "Front Page";
};

/** What a pasted Reddit link names: a post, a share link Studio resolves to one, or a place to list. */
export type Link =
  | { post: { id: string; subreddit?: string } }
  | { share: { subreddit: string; code: string } }
  | { place: string; sort?: string; period?: string };

/** A Reddit path on the Redlib Studio links to, else on reddit.com. */
export const redditUrl = (redlib: string | undefined, path: string) =>
  `${redlib || "https://www.reddit.com"}${path}`;

/** Reads a pasted reddit.com, redd.it or share link; anything else is a search. */
export function redditLink(text: string): Link | undefined {
  const raw = text.trim();
  if (!URL.canParse(raw)) return;
  const url = new URL(raw);
  const host = url.hostname.toLowerCase();
  if (!/^(?:[\w-]+\.)?(?:reddit\.com|redd\.it)$/.test(host)) return;
  const short = host === "redd.it" && /^\/(\w+)\/?$/.exec(url.pathname);
  const path = short ? `/comments/${short[1]}` : url.pathname;
  const post = /^\/(?:r\/(\w+)\/)?comments\/([a-z0-9]{1,16})(?:\/|$)/i.exec(path);
  if (post) return { post: { id: post[2]!.toLowerCase(), subreddit: post[1] } };
  const share = /^\/r\/(\w+)\/s\/(\w+)\/?$/i.exec(path);
  if (share) return { share: { subreddit: share[1]!, code: share[2]! } };
  const sub = /^\/r\/([\w+]+)/i.exec(path)?.[1];
  if (sub) {
    const sort = /^\/r\/[\w+]+\/(hot|new|top)\/?$/i.exec(path)?.[1]?.toLowerCase();
    return {
      place: `/r/${sub}`,
      sort,
      period: sort === "top" ? (url.searchParams.get("t") ?? undefined) : undefined,
    };
  }
  const user = /^\/u(?:ser)?\/([\w-]{1,20})/i.exec(path)?.[1];
  if (user) return { place: `/user/${user}/submitted` };
  return { place: "" };
}
