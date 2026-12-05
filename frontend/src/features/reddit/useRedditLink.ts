import { useLocation, useNavigate } from "react-router";

import { usePlugin } from "../auth/AccountGate";
import { useRemembered } from "../auth/useRemembered";
import { type RedditPage, redditDefaultViews, redditPage, redditPath } from "./pages";

/** The account's view for each kind of Reddit listing, which each opens in. */
export const useRedditViews = () => useRemembered("redditViews", redditDefaultViews);

/**
 * Reddit opens over any page as its `?reddit=` page, so a link to it works and closing it leaves
 * the page beneath as it was.
 */
export function useRedditLink() {
  const location = useLocation();
  const navigate = useNavigate();
  const show = (page?: RedditPage) => {
    const next = new URLSearchParams(location.search);
    if (page) next.set("reddit", redditPath(page));
    else next.delete("reddit");
    void navigate(
      { pathname: location.pathname, search: next.size ? `?${next}` : "", hash: location.hash },
      { replace: true, state: location.state },
    );
  };
  return {
    /** Studio runs the Reddit plugin for this account. */
    available: usePlugin("reddit"),
    page: redditPage(new URLSearchParams(location.search).get("reddit")),
    show,
    open: () => show({ place: { kind: "front" } }),
    close: () => show(),
  };
}
