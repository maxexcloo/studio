import { useNavigate } from "@solidjs/router";

import type { StoreMedia } from "../../api/types.gen";

export const ORIGINS: Record<string, string> = {
  chat: "Chat",
  civitai: "Civitai",
  compare: "Compare",
  composer: "Composer",
  dream: "Dream",
  import: "Import",
  mcp: "MCP",
  reddit: "Reddit",
  upload: "Upload",
};

/** Where an item came from, as a page to open: its chat or comparison here, or its post or page on the web. */
export function useOriginThread() {
  const navigate = useNavigate();
  return (m: StoreMedia): { label: string; open?: () => void; href?: string } | undefined => {
    const ref = m.originRef ?? "";
    const web = /^https?:\/\//.test(ref) ? ref : undefined;
    if (m.origin === "chat" && ref)
      return { label: "Continue in Chat", open: () => navigate(`/chat/${ref}`) };
    if (m.origin === "compare" && ref)
      return { label: "Open Comparison", open: () => navigate(`/compare/${ref}`) };
    if (m.origin === "reddit" && web) return { label: "Open Post", href: web };
    if ((m.origin === "import" || m.origin === "civitai") && web)
      return { label: "Open Page", href: web };
  };
}
