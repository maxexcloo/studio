import { History, Pin, X } from "lucide";
import { createSignal, For, Loading, Show, untrack } from "solid-js";

import { clearRecent, likePrompt, useForget, usePin, useRecent } from "../../queries/composer";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { DialogFooter } from "../../ui/modal";
import { Choice, PickerChip } from "../../ui/picker-chip";
import { pickerKeys } from "../../ui/picker-keys";
import { SearchField } from "../../ui/text-field";
import { draft, updateDraft } from "./draft";
import { propose } from "./proposal";

/**
 * Recent prompts, or negative prompts for their own field: search, pinned first, use counts, Pin,
 * Forget, Pin Current, and Clear All with Undo. Loading a prompt replaces it with Undo.
 */
export function RecentChip(props: { field?: "negative" | "prompt" }) {
  const field = () => props.field ?? "prompt";
  const all = useRecent(field(), () => "");
  const current = () => (field() === "negative" ? draft().negative : draft().prompt);
  return (
    <PickerChip
      label={field() === "negative" ? "Recent Negative Prompts" : "Recent"}
      icon={<Icon of={History} />}
      size="md"
      tall
      footer={
        <DialogFooter
          leading={
            <Button
              variant="secondary"
              size="sm"
              disabled={!current().trim()}
              title="Cmd or Ctrl+S"
              onClick={() => void likePrompt(current().trim(), field())}
            >
              <Icon of={Pin} />
              Pin Current
            </Button>
          }
        >
          <Button
            variant="ghost"
            size="sm"
            disabled={!(all.data ?? []).some((p) => !p.pinned)}
            onClick={() => clearRecent(field())}
          >
            Clear All
          </Button>
        </DialogFooter>
      }
    >
      {(close) => <Prompts field={field()} close={close} />}
    </PickerChip>
  );
}

/** The popup's search and prompts; its search starts empty each time it opens. */
function Prompts(props: { field: "negative" | "prompt"; close: () => void }) {
  const [q, setQ] = createSignal("");
  // A popup lists one field for as long as it is open.
  const recent = useRecent(
    untrack(() => props.field),
    q,
  );
  const forget = useForget(),
    pin = usePin();
  const use = (text: string) =>
    props.field === "negative"
      ? updateDraft({ negative: text })
      : text !== draft().prompt && propose(text, "From Recent");
  return (
    <div class="space-y-2" {...pickerKeys}>
      <SearchField label="Search Recent Prompts" value={q()} onChange={setQ} />
      <Loading fallback={<LoadingState label="Loading Recent Prompts" compact />}>
        <ul class="-mx-3">
          <For
            each={recent.data ?? []}
            fallback={
              <li>
                <Empty compact>
                  {q().trim() ? "No recent prompts match." : "No recent prompts yet."}
                </Empty>
              </li>
            }
          >
            {(p) => (
              <li class="group flex items-center gap-1">
                <Choice
                  onClick={() => {
                    use(p.prompt);
                    props.close();
                  }}
                >
                  <span class="line-clamp-3 break-words">{p.prompt}</span>
                  <Show when={p.pinned || p.uses > 1}>
                    <span class="block text-xs text-muted tabular-nums">
                      {[p.pinned && "Pinned", p.uses > 1 && `×${p.uses}`]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </Show>
                </Choice>
                <Button
                  size="sm"
                  variant="ghost"
                  label={p.pinned ? "Unpin" : "Pin"}
                  onClick={() => pin.mutate(p)}
                >
                  <Icon of={Pin} class={p.pinned ? "fill-current" : ""} />
                </Button>
                <Button size="sm" variant="ghost" label="Forget" onClick={() => forget.mutate(p)}>
                  <Icon of={X} />
                </Button>
              </li>
            )}
          </For>
        </ul>
      </Loading>
    </div>
  );
}
