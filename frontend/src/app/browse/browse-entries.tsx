import { hasPlugin, useMe } from "../../queries/account/settings";
import { closeDialogs } from "../../ui/layers/overlay";
import type { MenuItem } from "../../ui/menus/menu";
import { openCivitai, openLink, setBrowsing, type Source } from "./browsing";
import { civitaiLink } from "./civitai-link";
import { CivitaiLogo, CivitaiMark, RedditLogo, RedditMark } from "./site-marks";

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

/** The browser that shows a web page itself: a Reddit page, or a Civitai model, picture, creator or tag. */
export const sourceOf = (url: string): Source | undefined =>
  /^https?:\/\/(?:(?:[\w-]+\.)?reddit\.com|redd\.it)\//i.test(url)
    ? "reddit"
    : civitaiLink(url) && "civitai";

/** What opens a web page inside Studio, over the page it was opened from; nothing where only the web shows it. */
export function usePageHere() {
  const me = useMe();
  return (url: string | undefined) => {
    const source = url ? sourceOf(url) : undefined;
    if (!url || !source || !hasPlugin(me, source)) return undefined;
    return () => {
      // A phone's Details lie above it, and a clip beneath would play on.
      closeDialogs();
      document.querySelectorAll<HTMLMediaElement>("video, audio").forEach((m) => m.pause());
      openLink(source, url);
    };
  };
}
