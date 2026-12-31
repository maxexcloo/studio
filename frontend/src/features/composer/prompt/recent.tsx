import { History, Pin, X } from "lucide";
import { createEffect, For, Loading, Show, untrack } from "solid-js";

import { SHORTCUTS } from "../../../lib/keys/shortcut-keys";
import { withKeys } from "../../../lib/keys/shortcuts";
import { createSearch } from "../../../lib/lists/search";
import { ago } from "../../../lib/values/format";
import { usePreferences } from "../../../queries/account/settings";
import { useModelName } from "../../../queries/models/models";
import { Button } from "../../../ui/buttons/button";
import { TextLink } from "../../../ui/buttons/text-link";
import { SearchField } from "../../../ui/fields/text-field";
import { DialogFooter } from "../../../ui/layers/modal";
import { Empty, LoadingState } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import { SPEEDS } from "../../../ui/menus/menu-items";
import { highlight, options, PickerHeading, pickerKeys } from "../../../ui/pickers/grouped-picker";
import { Choice, PickerChip } from "../../../ui/pickers/picker-chip";
import { composer, draft, shelf, swapDraft, updateDraft } from "../draft/draft";
import { propose } from "./proposal";
import { clearRecent, likePrompt, useForget, usePin, useRecent } from "./queries";

/**
 * The open kind's recent prompts, or negative prompts for their own field: search, pinned first, use
 * counts, Forget, Pin, Pin Current, and Clear All with Undo. Loading a prompt replaces it with Undo. Above them,
 * the drafts this output's draft replaced swap back in.
 */
export function RecentChip(props: { field?: "negative" | "prompt" }) {
  const field = () => props.field ?? "prompt";
  const all = useRecent(
    field(),
    () => composer.kind,
    () => "",
  );
  const current = () => (field() === "negative" ? draft().negative : draft().prompt);
  return (
    <PickerChip
      label={field() === "negative" ? "Recent Negative Prompts" : "Recent"}
      icon={<Icon of={History} />}
      size="md"
      ghost
      tall
      mark={field() === "prompt" ? "recent" : undefined}
      footer={
        <DialogFooter
          leading={
            <Button
              variant="secondary"
              size="sm"
              disabled={!current().trim()}
              title={withKeys("Pin Current", SHORTCUTS.Composer.pin.keys)}
              onClick={() => void likePrompt(current().trim(), composer.kind, field())}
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
            onClick={() => clearRecent(field(), composer.kind)}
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

let onNewest = false;
/** ↑ in the empty prompt opens Recent on its newest prompt, so ↑ then Enter loads the last one; true when it did. */
export function recentKey(e: KeyboardEvent, prompt: HTMLTextAreaElement, form: HTMLElement) {
  if (e.key !== "ArrowUp" || e.target !== prompt || prompt.value) return false;
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.isComposing) return false;
  const chip = form.querySelector<HTMLElement>('[data-chip="recent"]');
  if (!chip) return false;
  e.preventDefault();
  onNewest = true;
  chip.click();
  return true;
}

/** A prompt with each run of the search's text marked, matched as the server matches it. */
function Marked(props: { text: string; q: string }) {
  const parts = () =>
    props.q
      ? props.text.split(new RegExp(`(${props.q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "i"))
      : [props.text];
  return (
    <For each={parts()} keyed={false}>
      {(part, i) => (
        <Show when={i % 2} fallback={part()}>
          <mark class="rounded-xs bg-accent-soft text-accent-soft-foreground">{part()}</mark>
        </Show>
      )}
    </For>
  );
}

/** The popup's search and prompts; its search starts empty each time it opens. */
function Prompts(props: { field: "negative" | "prompt"; close: () => void }) {
  let root!: HTMLDivElement;
  const newest = onNewest;
  onNewest = false;
  const [typed, q, setQ] = createSearch();
  // A popup lists one field for as long as it is open.
  const recent = useRecent(
    untrack(() => props.field),
    () => composer.kind,
    q,
  );
  const forget = useForget(),
    pin = usePin(),
    preferences = usePreferences();
  const use = (text: string) =>
    props.field === "negative"
      ? updateDraft({ negative: text })
      : text !== draft().prompt && propose(text, { summary: "From Recent", review: false });
  const modelName = useModelName();
  const earlier = () =>
    props.field === "prompt"
      ? shelf[composer.kind].filter((d) => d.prompt.toLowerCase().includes(q().toLowerCase()))
      : [];
  const highlighted = () =>
    (recent.data ?? [])[
      options(root).findIndex((o) => o.hasAttribute("data-highlighted")) - earlier().length
    ];
  // Pinned prompts list first, so the newest is found by its time.
  createEffect(
    () => newest && recent.data,
    (list) => {
      if (!list || !list.length || typed()) return;
      const at = list.reduce((best, p, i) => (p.updatedAt > list[best]!.updatedAt ? i : best), 0);
      requestAnimationFrame(() => highlight(options(root), earlier().length + at));
    },
  );
  return (
    <div
      ref={root}
      class="flex flex-1 flex-col space-y-2"
      onInput={pickerKeys.onInput}
      onKeyDown={(e) => {
        const pins = (e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "s",
          forgets = e.shiftKey && e.key === "Delete";
        if (!(pins || forgets) || !(e.target instanceof HTMLInputElement))
          return pickerKeys.onKeyDown(e);
        // Kept from the composer's own Cmd or Ctrl+S, which pins the prompt being written.
        e.stopPropagation();
        e.preventDefault();
        const p = highlighted();
        if (p) (pins ? pin : forget).mutate(p);
      }}
    >
      <SearchField label="Search Recent Prompts" value={typed()} onChange={setQ} />
      <Show when={earlier().length}>
        <div class="-mx-3">
          <PickerHeading>Earlier Drafts</PickerHeading>
          <ul aria-label="Earlier Drafts">
            <For each={earlier()} keyed={(d) => d.prompt}>
              {(d) => (
                <li>
                  <Choice
                    onClick={() => {
                      swapDraft(d());
                      props.close();
                    }}
                  >
                    <span class="line-clamp-2 break-words">{d().prompt}</span>
                    <Show when={SPEEDS[d().model] ?? modelName(d().model)}>
                      <span class="block text-xs text-muted">
                        {SPEEDS[d().model] ?? modelName(d().model)}
                      </span>
                    </Show>
                  </Choice>
                </li>
              )}
            </For>
          </ul>
          <PickerHeading>Recent Prompts</PickerHeading>
        </div>
      </Show>
      <Loading fallback={<LoadingState label="Loading Recent Prompts" compact class="flex-1" />}>
        <ul class="-mx-3 flex flex-1 flex-col">
          <For
            each={recent.data ?? []}
            fallback={
              <li class="flex flex-1 flex-col">
                <Empty compact>
                  <Show
                    when={!q() && preferences.isSuccess && !preferences.data.promptHistory}
                    fallback={q() ? "No Matches" : "No Recent Prompts"}
                  >
                    <TextLink href="/settings/account" onClick={() => props.close()}>
                      Recent Prompts Is Off
                    </TextLink>
                  </Show>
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
                  <span class="line-clamp-3 break-words">
                    <Marked text={p.prompt} q={q()} />
                  </span>
                  <span class="block text-xs text-muted tabular-nums">
                    {[p.pinned && "Pinned", p.uses > 1 && `×${p.uses}`, ago(p.updatedAt)]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </Choice>
                <Button size="sm" variant="ghost" label="Forget" onClick={() => forget.mutate(p)}>
                  <Icon of={X} />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  label={p.pinned ? "Unpin" : "Pin"}
                  onClick={() => pin.mutate(p)}
                >
                  <Icon of={Pin} class={p.pinned ? "fill-current" : ""} />
                </Button>
              </li>
            )}
          </For>
        </ul>
      </Loading>
    </div>
  );
}
