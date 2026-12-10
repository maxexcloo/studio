import { History, Search, Star, X } from "lucide";
import { createSignal, For, Loading, Show } from "solid-js";

import { useForget, usePin, useRecent } from "../../queries/composer";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { TextField } from "../../ui/text-field";
import { Chip } from "./chip";
import { draft } from "./draft";
import { propose } from "./proposal";

/** Recent prompts: search, starred first, use counts, Star and Forget. Loading one replaces the prompt with Undo. */
export function RecentChip() {
  const [q, setQ] = createSignal("");
  const recent = useRecent(q);
  const forget = useForget(),
    pin = usePin();
  return (
    <Chip label="Recent" icon={<Icon of={History} />} class="w-96">
      {(close) => (
        <div class="space-y-2">
          <TextField
            label="Search Recent"
            hideLabel
            value={q()}
            onChange={setQ}
            placeholder="Search Recent Prompts"
            icon={<Icon of={Search} />}
            inputmode="search"
            class="text-base md:text-sm"
          />
          <Loading
            fallback={
              <p class="flex items-center gap-2 py-4 text-sm text-muted">
                <Spinner />
                Loading…
              </p>
            }
          >
            <ul>
              <For
                each={recent.data ?? []}
                fallback={
                  <li class="py-4 text-center text-sm text-muted">No recent prompts match.</li>
                }
              >
                {(p) => (
                  <li class="group flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        if (p.prompt !== draft().prompt) propose(p.prompt, "From Recent");
                        close();
                      }}
                      class="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-default md:min-h-9"
                    >
                      <span class="min-w-0 flex-1 truncate">{p.prompt}</span>
                      <Show when={p.uses > 1}>
                        <span class="text-xs text-muted tabular-nums">×{p.uses}</span>
                      </Show>
                    </button>
                    <Button
                      size="sm"
                      variant="ghost"
                      label={p.pinned ? "Unstar" : "Star"}
                      onClick={() => pin.mutate(p)}
                    >
                      <Icon of={Star} class={p.pinned ? "fill-star text-star" : ""} />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      label="Forget"
                      onClick={() => forget.mutate(p)}
                    >
                      <Icon of={X} />
                    </Button>
                  </li>
                )}
              </For>
            </ul>
          </Loading>
        </div>
      )}
    </Chip>
  );
}
