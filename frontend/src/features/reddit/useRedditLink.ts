import { useLocation, useNavigate } from "react-router";

import { iosStandalone } from "../../ui/installedApp";
import { usePlugin } from "../auth/AccountGate";
import { redlibPath } from "./redlib";

/** Whether Reddit opened over the page beneath, which closing returns to. */
type RedditState = { redditOpened?: boolean };

/**
 * Reddit opens over any page as its `?reddit=` link, naming the Redlib page it shows, so a link to
 * it works and closing it leaves the page beneath as it was. Its pages replace that one entry; a
 * post's comments page adds Redlib's own entries.
 */
export function useRedditLink() {
  const location = useLocation();
  const navigate = useNavigate();
  const state = location.state as RedditState | null;
  const to = (path?: string) => {
    const next = new URLSearchParams(location.search);
    if (path) next.set("reddit", path);
    else next.delete("reddit");
    return {
      pathname: location.pathname,
      search: next.size ? `?${next}` : "",
      hash: location.hash,
    };
  };
  return {
    /** Studio runs the Reddit plugin for this account. */
    available: usePlugin("reddit"),
    start: redlibPath(new URLSearchParams(location.search).get("reddit")),
    open: (path = "/") => void navigate(to(path), { state: { ...state, redditOpened: true } }),
    /** Shows another page in place of this one. */
    show: (path: string) => void navigate(to(path), { replace: true, state: location.state }),
    /** Closes past the frame's `depth` entries back to the page Reddit opened over. */
    close: (depth: number) => {
      if (!state?.redditOpened) navigate(to(), { replace: true, state: location.state });
      else if (iosStandalone) navigate(-1);
      else window.history.go(-(depth + 1));
    },
  };
}
