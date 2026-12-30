import type { StoreMedia } from "../../../api/types.gen";
import { usePageHere } from "../../../app/browse/browse-entries";
import { trailPath } from "../../../app/openers/trails";
import { hasPlugin, useMe } from "../../../queries/account/settings";

/**
 * Where an item or job came from, as a page to open: its chat, comparison, Dream project, Iterate
 * trail or storyboard here, or its post or page on the web, which `open` shows inside Studio where
 * it can.
 */
export function useOriginThread() {
  const me = useMe();
  const pageHere = usePageHere();
  return (
    m: Pick<StoreMedia, "origin" | "originRef">,
  ): { label: string; href: string; open?: () => void } | undefined => {
    const ref = m.originRef ?? "";
    const web = /^https?:\/\//.test(ref) ? ref : undefined;
    if (ref.startsWith("trail:")) return { label: "Open Session", href: trailPath(ref) };
    if (ref.startsWith("storyboard:") && hasPlugin(me, "storyboard"))
      return { label: "Open Storyboard", href: `/storyboard/${ref.slice("storyboard:".length)}` };
    if (m.origin === "chat" && ref && hasPlugin(me, "chat"))
      return { label: "Open Chat", href: `/chat/${ref}` };
    if (m.origin === "compare" && ref && hasPlugin(me, "compare"))
      return { label: "Open Comparison", href: `/compare/${ref}` };
    if (m.origin === "dream" && /^\d+$/.test(ref) && hasPlugin(me, "dream"))
      return { label: "Open Dream Project", href: `/dream-settings/projects?project=${ref}` };
    if (m.origin === "reddit" && web) return { label: "Open Post", href: web, open: pageHere(web) };
    if ((m.origin === "import" || m.origin === "civitai") && web)
      return { label: "Open Page", href: web, open: pageHere(web) };
  };
}
