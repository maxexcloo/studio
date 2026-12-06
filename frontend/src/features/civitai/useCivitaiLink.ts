import { useLocation, useNavigate } from "react-router";

import {
  type CivitaiPage,
  type CivitaiSearch,
  civitaiDefaultViews,
  civitaiPage,
  civitaiPath,
  civitaiSearch,
} from "../../../shared/civitai";
import { usePlugin } from "../auth/AccountGate";
import { useRemembered } from "../auth/useRemembered";

/** The account's view for each kind of Civitai listing, which each opens in. */
export const useCivitaiViews = () => useRemembered("civitaiViews", civitaiDefaultViews);

/**
 * Browse Civitai opens over any page as its `?civitai=` page, so a link to it works and closing it
 * leaves the page beneath as it was.
 */
export function useCivitaiLink() {
  const location = useLocation();
  const navigate = useNavigate();
  const [views] = useCivitaiViews();
  const params = new URLSearchParams(location.search);
  const show = (page?: CivitaiPage) => {
    const next = new URLSearchParams(location.search);
    if (page) next.set("civitai", civitaiPath(page));
    else next.delete("civitai");
    void navigate(
      { pathname: location.pathname, search: next.size ? `?${next}` : "", hash: location.hash },
      { replace: true, state: location.state },
    );
  };
  return {
    /** Studio runs the Civitai plugin for this account. */
    available: usePlugin("civitai"),
    page: civitaiPage(params.get("civitai")),
    show,
    open: (view: CivitaiSearch["view"], types: string[] = []) =>
      show(civitaiSearch(view, { ...views[view], types })),
    close: () => show(),
  };
}
