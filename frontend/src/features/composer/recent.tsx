import { History, Search, Star, X } from "lucide";
import { createSignal, For, Loading, Show } from "solid-js";

import { useClearRecent, useForget, usePin, useRecent } from "../../queries/composer";
import { usePreferences, useSavePreferences } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Empty, Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { SwitchRow } from "../../ui/switch";
import { TextField } from "../../ui/text-field";
import { Chip } from "./chip";
import { draft, updateDraft } from "./draft";
import { propose } from "./proposal";

/**
 * Recent prompts, or negative prompts for their own field: search, starred first, use counts, Star,
 * Forget, Clear and Keep. Loading a prompt replaces it with Undo.
 */
export function RecentChip(props: { field?: "negative" | "prompt" }) {
  const field = () => props.field ?? "prompt";
  const [q, setQ] = createSignal("");
  const recent = useRecent(field(), q);
  const forget = useForget(),
    pin = usePin(),
    clear = useClearRecent(field());
  const preferences = usePreferences(),
    save = useSavePreferences();
  const use = (text: string) =>
    field() === "negative"
      ? updateDraft({ negative: text })
      : text !== draft().prompt && propose(text, "From Recent");
  return (
    <Chip
      label={field() === "negative" ? "Recent Negative Prompts" : "Recent"}
      icon={<Icon of={History} />}
      size="md"
      class="w-96"
      footer={
        <div class="flex w-full items-center justify-between gap-2">
          <SwitchRow
            label="Keep"
            checked={preferences.data?.promptHistory ?? true}
            onChange={(promptHistory) => save.mutate({ promptHistory })}
          />
          <Button variant="ghost" onClick={() => clear.mutate()}>
            Clear
          </Button>
        </div>
      }
    >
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
            class="text-sm pointer-coarse:text-base"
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
                  <li>
                    <Empty class="py-4">No recent prompts match.</Empty>
                  </li>
                }
              >
                {(p) => (
                  <li class="group flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        use(p.prompt);
                        close();
                      }}
                      class="flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-default pointer-coarse:min-h-11"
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
