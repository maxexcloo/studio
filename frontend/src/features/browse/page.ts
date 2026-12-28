import { hasPlugin, useMe } from "../../queries/settings";
import { closeDialogs } from "../../ui/overlay";
import { civitaiLink } from "../civitai/civitai-link";
import { openLink, type Source } from "./open";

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
