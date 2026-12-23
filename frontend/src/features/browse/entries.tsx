import { hasPlugin, useMe } from "../../queries/settings";
import { CivitaiLogo, CivitaiMark, RedditLogo, RedditMark } from "../../ui/brand-marks";
import type { MenuItem } from "../../ui/menu";
import { openCivitai, setBrowsing } from "./open";

/**
 * A Browse group for a menu: each outside browser whose plugin runs, A–Z, or nothing. `civitai`
 * opens Civitai filtered to a model type; `logos` shows each site's own logo in place of its name.
 */
export function useBrowseItems() {
  const me = useMe();
  return (opts: { civitai?: string; reddit?: boolean; logos?: boolean } = {}): MenuItem[] =>
    (
      [
        hasPlugin(me, "civitai") && {
          label: "Civitai",
          description: "Models, LoRAs & images.",
          icon: <CivitaiMark />,
          logo: opts.logos ? <CivitaiLogo class="h-4.5" /> : undefined,
          onSelect: () => openCivitai(opts.civitai),
        },
        opts.reddit !== false &&
          hasPlugin(me, "reddit") && {
            label: "Reddit",
            description: "Posts & media.",
            icon: <RedditMark />,
            logo: opts.logos ? <RedditLogo class="h-7" /> : undefined,
            onSelect: () => setBrowsing("reddit"),
          },
      ] as (MenuItem | false)[]
    )
      .filter((i): i is MenuItem => !!i)
      .map((item, i) => ({ ...item, section: i === 0 ? "Browse" : undefined }));
}
