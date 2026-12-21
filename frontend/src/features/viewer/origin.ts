import type { StoreMedia } from "../../api/types.gen";

/** Where an item came from, as a page to open: its chat or comparison here, or its post or page on the web. */
export function useOriginThread() {
  return (m: StoreMedia): { label: string; href: string } | undefined => {
    const ref = m.originRef ?? "";
    const web = /^https?:\/\//.test(ref) ? ref : undefined;
    if (m.origin === "chat" && ref) return { label: "Open Chat", href: `/chat/${ref}` };
    if (m.origin === "compare" && ref) return { label: "Open Comparison", href: `/compare/${ref}` };
    if (m.origin === "reddit" && web) return { label: "Open Post", href: web };
    if ((m.origin === "import" || m.origin === "civitai") && web)
      return { label: "Open Page", href: web };
  };
}
