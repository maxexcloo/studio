import { useLocation, useNavigate } from "react-router";

import {
  type CivitaiPage,
  type CivitaiSearch,
  civitaiPage,
  civitaiPath,
  civitaiSearch,
} from "../../../../shared/civitai";

/**
 * Browse Civitai opens over any page as its `?civitai=` page, so a link to it works and closing it
 * leaves the page beneath as it was.
 */
export function useCivitaiLink() {
  const location = useLocation();
  const navigate = useNavigate();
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
    page: civitaiPage(params.get("civitai")),
    show,
    open: (view: CivitaiSearch["view"], types: string[] = []) =>
      show(civitaiSearch(view, { types })),
    close: () => show(),
  };
}
