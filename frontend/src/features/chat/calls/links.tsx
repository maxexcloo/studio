import { useNavigate } from "@solidjs/router";
import { createMemo, For, Show } from "solid-js";

import { openLink, type Source } from "../../../app/browse/browsing";
import { toolReader } from "../../../app/tools/readers";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { Button } from "../../../ui/buttons/button";
import { toolLinks } from "../answers/tool-info";

/** A call's records as buttons that open them. */
export function Links(props: { name: string; result?: string }) {
  const navigate = useNavigate();
  const me = useMe();
  // A plugin's records open only while it is on.
  const links = createMemo(() => {
    const plugin = toolReader(props.name)?.plugin;
    return plugin && !hasPlugin(me, plugin) ? [] : toolLinks(props.name, props.result);
  });
  const open = (href: string) => {
    // One on another site, as a post's, opens beside Studio.
    if (href.startsWith("https://")) return void window.open(href, "_blank", "noopener,noreferrer");
    const [, site, path] = /^\/browse\/([^/]+)(\/.*)$/.exec(href) ?? [];
    if (site && path) return openLink(site as Source, path);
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

/** Longer than this, a line's text wraps beside its label on a phone. */
const LONG = 36;

/** Named lines, as a call's arguments or what it read. On a phone a long one goes under its label, at full width. */
export const Lines = (props: { lines: [string, string][] }) => (
  <Show when={props.lines.length}>
    <dl class="space-y-0.5 text-xs">
      <For each={props.lines}>
        {([key, value]) => (
          <div
            class={[
              "flex gap-3",
              { "max-md:flex-col max-md:gap-0.5 max-md:py-1": value.length > LONG },
            ]}
          >
            <dt class="w-24 shrink-0 text-muted">{key}</dt>
            <dd class="min-w-0 break-words whitespace-pre-wrap">{value}</dd>
          </div>
        )}
      </For>
    </dl>
  </Show>
);
