import type { StoreMedia } from "../../api/types.gen";
import { hasPlugin, useMe } from "../../queries/settings";
import { trailPath } from "../iterate/shown";

/**
 * Where an item or job came from, as a page to open: its chat, comparison, Dream project or Iterate
 * trail here, or its post or page on the web.
 */
export function useOriginThread() {
  const me = useMe();
  return (
    m: Pick<StoreMedia, "origin" | "originRef">,
  ): { label: string; href: string } | undefined => {
    const ref = m.originRef ?? "";
    const web = /^https?:\/\//.test(ref) ? ref : undefined;
    if (ref.startsWith("trail:")) return { label: "Open Session", href: trailPath(ref) };
    if (m.origin === "chat" && ref && hasPlugin(me, "chat"))
      return { label: "Open Chat", href: `/chat/${ref}` };
    if (m.origin === "compare" && ref && hasPlugin(me, "compare"))
      return { label: "Open Comparison", href: `/compare/${ref}` };
    if (m.origin === "dream" && /^\d+$/.test(ref) && hasPlugin(me, "dream"))
      return { label: "Open Dream Project", href: `/dream-settings/projects?project=${ref}` };
    if (m.origin === "reddit" && web) return { label: "Open Post", href: web };
    if ((m.origin === "import" || m.origin === "civitai") && web)
      return { label: "Open Page", href: web };
  };
}
