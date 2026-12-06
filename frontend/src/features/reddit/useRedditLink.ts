import { useLocation, useNavigate } from "react-router";

import { usePlugin } from "../auth/AccountGate";
import { useRemembered } from "../auth/useRemembered";
import { type RedditPage, redditDefaultViews, redditPage, redditPath } from "./pages";

/** The account's view for each kind of Reddit listing, which each opens in. */
export const useRedditViews = () => useRemembered("redditViews", redditDefaultViews);

/**
 * How many Reddit pages before this one the visit has history entries for, and whether it opened
 * over the page beneath, which closing returns to.
 */
type RedditState = { redditDepth?: number; redditOpened?: boolean };

const isReddit = (url: string | null | undefined, pathname: string) => {
  const next = url ? new URL(url) : undefined;
  return next?.pathname === pathname && next.searchParams.has("reddit");
};

/**
 * Reddit opens over any page as its `?reddit=` page, so a link to it works and closing it leaves
 * the page beneath as it was. Each page it opens is a history entry, so the device's Back and
 * Forward move through them too.
 */
export function useRedditLink() {
  const location = useLocation();
  const navigate = useNavigate();
  const state = location.state as RedditState | null;
  const depth = state?.redditDepth;
  const to = (page?: RedditPage) => {
    const next = new URLSearchParams(location.search);
    if (page) next.set("reddit", redditPath(page));
    else next.delete("reddit");
    return {
      pathname: location.pathname,
      search: next.size ? `?${next}` : "",
      hash: location.hash,
    };
  };
  const visit = (page: RedditPage, next: RedditState) =>
    void navigate(to(page), { state: { ...state, ...next } });
  const shown = new URLSearchParams(location.search).get("reddit");
  const ahead = navigation.entries()[navigation.currentEntry!.index + 1];
  return {
    /** Studio runs the Reddit plugin for this account. */
    available: usePlugin("reddit"),
    page: redditPage(shown),
    open: () => visit({ place: { kind: "front" } }, { redditDepth: 0, redditOpened: true }),
    /** Opens another page, which Back returns from. */
    follow: (page: RedditPage) => {
      if (redditPath(page) !== shown) visit(page, { redditDepth: (depth ?? 0) + 1 });
    },
    /** Shows the same page another way, such as in another sort. */
    show: (page: RedditPage) => void navigate(to(page), { replace: true, state: location.state }),
    back: depth ? () => void navigate(-1) : undefined,
    forward: isReddit(ahead?.url, location.pathname) ? () => void navigate(1) : undefined,
    close: () =>
      state?.redditOpened
        ? void navigate(-(depth! + 1))
        : void navigate(to(), { replace: true, state: location.state }),
  };
}
