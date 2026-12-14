import { hasPlugin, useMe } from "../../queries/settings";
import type { MenuItem } from "../../ui/menu";
import { openCivitai, setBrowsing } from "./open";

/**
 * A Browse group for a menu: each outside browser whose plugin runs, A–Z, or nothing. `civitai`
 * opens Civitai filtered to a model type.
 */
export function useBrowseItems() {
  const me = useMe();
  return (opts: { civitai?: string; reddit?: boolean } = {}): MenuItem[] =>
    (
      [
        hasPlugin(me, "civitai") && { label: "Civitai", onSelect: () => openCivitai(opts.civitai) },
        opts.reddit !== false &&
          hasPlugin(me, "reddit") && { label: "Reddit", onSelect: () => setBrowsing("reddit") },
      ] as (MenuItem | false)[]
    )
      .filter((i): i is MenuItem => !!i)
      .map((item, i) => ({ ...item, section: i === 0 ? "Browse" : undefined }));
}
