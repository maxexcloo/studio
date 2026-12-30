import { useNavigate } from "@solidjs/router";
import { createMemo, For, Show } from "solid-js";

import { openLink } from "../../../app/browse/browsing";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { Button } from "../../../ui/buttons/button";
import { toolLinks } from "../answers/tools";

/** A call's records as buttons that open them. */
export function Links(props: { name: string; result?: string }) {
  const navigate = useNavigate();
  const me = useMe();
  const links = createMemo(() =>
    toolLinks(props.name, props.result).filter(
      (l) =>
        (!l.href.startsWith("/compare/") || hasPlugin(me, "compare")) &&
        (!l.href.startsWith("/storyboard/") || hasPlugin(me, "storyboard")) &&
        (!l.href.startsWith("/dream-settings/taste") || hasPlugin(me, "taste")) &&
        (!l.href.startsWith("/dream-settings/") ||
          l.href.startsWith("/dream-settings/taste") ||
          hasPlugin(me, "dream")) &&
        (l.href !== "/dream" || hasPlugin(me, "dream")) &&
        (!l.href.startsWith("/browse/civitai/") || hasPlugin(me, "civitai")) &&
        (!l.href.startsWith("/browse/reddit/") || hasPlugin(me, "reddit")),
    ),
  );
  const open = (href: string) => {
    if (href.startsWith("/browse/civitai/"))
      return openLink("civitai", href.slice("/browse/civitai".length));
    if (href.startsWith("/browse/reddit/"))
      return openLink("reddit", href.slice("/browse/reddit".length));
    navigate(href);
  };
  return (
    <Show when={links().length}>
      <div class="flex flex-wrap gap-1.5">
        <For each={links()} keyed={(l) => l.href}>
          {(link) => (
            <Button
              size="sm"
              variant="secondary"
              class="max-w-full"
              onClick={() => open(link().href)}
            >
              <span class="truncate">{link().label}</span>
            </Button>
          )}
        </For>
      </div>
    </Show>
  );
}

/** Named lines, as a call's arguments or what it read. */
export const Lines = (props: { lines: [string, string][] }) => (
  <Show when={props.lines.length}>
    <dl class="space-y-0.5 text-xs">
      <For each={props.lines}>
        {([key, value]) => (
          <div class="flex gap-3">
            <dt class="w-24 shrink-0 text-muted">{key}</dt>
            <dd class="min-w-0 break-words whitespace-pre-wrap">{value}</dd>
          </div>
        )}
      </For>
    </dl>
  </Show>
);
