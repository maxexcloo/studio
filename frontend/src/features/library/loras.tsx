import { Globe, RefreshCw } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import type { LibraryEntry } from "../../api/types.gen";
import { copy } from "../../lib/clipboard";
import { ago, count } from "../../lib/format";
import {
  useCheckUpdates,
  useLibraryItems,
  useLoraRatings,
  useRateLora,
} from "../../queries/library";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import { Segmented } from "../../ui/segmented";
import { Select } from "../../ui/select";
import { openCivitai } from "../browse/open";
import { Pending } from "./downloads";
import { openEditor } from "./editor";
import { LoraTest } from "./lora-test";
import { useRecordMenu } from "./menu";
import { dataOf, Heading, RecordRow, Rows, Toolbar } from "./parts";

type View = "installed" | "available" | "outdated";
const RATINGS = [
  { value: "", label: "Any Rating" },
  { value: "star", label: "Liked" },
  { value: "hide", label: "Disliked" },
  { value: "none", label: "Unrated" },
];

/** LoRAs: those installed, those on Civitai not yet downloaded, and those with a newer version. */
export function Loras() {
  const [q, setQ] = createSignal("");
  const [view, setView] = createSignal<View>("installed");
  const [rating, setRating] = createSignal("");
  const [testing, setTesting] = createSignal<LibraryEntry>();
  const loras = useLibraryItems(() => "loras");
  const ratings = useLoraRatings();
  const me = useMe();
  const check = useCheckUpdates();
  const menu = useRecordMenu();
  const of = (v: View) =>
    (loras.data ?? []).filter(
      (l) =>
        `${l.name} ${l.id}`.toLowerCase().includes(q().trim().toLowerCase()) &&
        (!rating() || (ratings.data?.get(l.id) ?? "none") === rating()) &&
        (v === "available" ? !l.installed : l.installed && (v === "installed" || l.outdated)),
    );
  const shown = createMemo(() => of(view()));
  const checked = () => Math.max(0, ...(loras.data ?? []).map((l) => l.latest?.checkedAt ?? 0));
  const meta = (l: LibraryEntry) => {
    const d = dataOf(l);
    return [
      d.family,
      d.hidden && "Hidden",
      l.outdated && l.latest && `${l.latest.name} available`,
      d.triggers?.[0] && `“${d.triggers[0]}”`,
    ]
      .filter(Boolean)
      .join(" · ");
  };
  return (
    <>
      <Toolbar q={q()} onQ={setQ} noun="LoRAs" stacked>
        <Segmented
          label="Show"
          value={view()}
          onChange={setView}
          options={[
            {
              value: "installed",
              label: <span class="whitespace-nowrap">Installed {of("installed").length}</span>,
            },
            {
              value: "available",
              label: <span class="whitespace-nowrap">Available {of("available").length}</span>,
            },
            {
              value: "outdated",
              label: <span class="whitespace-nowrap">Outdated {of("outdated").length}</span>,
            },
          ]}
        />
        <Show when={hasPlugin(me, "civitai")}>
          <Button variant="secondary" disabled={check.isPending} onClick={() => check.mutate()}>
            <Icon of={RefreshCw} />
            Check for Updates
          </Button>
          <Button variant="ghost" label="Civitai" onClick={() => openCivitai("lora")}>
            <Icon of={Globe} />
          </Button>
        </Show>
      </Toolbar>
      <Pending directories={["loras"]} />
      <Heading
        action={
          <div class="flex items-center gap-3">
            <Show when={checked()}>
              <span class="text-xs text-muted">
                Checked Civitai {ago(checked()) === "now" ? "now" : `${ago(checked())} ago`}
              </span>
            </Show>
            <Select
              label="Rating"
              value={rating()}
              options={RATINGS}
              onChange={setRating}
              class="w-auto"
            />
          </div>
        }
      >
        {count(shown().length, "LoRA")}
      </Heading>
      <Show
        when={shown().length}
        fallback={
          <Empty>
            {q().trim()
              ? "No LoRAs match."
              : {
                  installed: "No LoRAs installed yet.",
                  available: "No LoRAs available.",
                  outdated: "Every LoRA is up to date.",
                }[view()]}
          </Empty>
        }
      >
        <Rows>
          <For each={shown()}>
            {(l) => (
              <RecordRow
                name={l.name}
                flags={l.uncensored ? ["Uncensored"] : []}
                cover={dataOf(l).cover}
                meta={meta(l)}
                onOpen={() => openEditor({ entry: l })}
                trailing={l.installed ? <Rating name={l.id} /> : undefined}
                menu={menu(l, [
                  ...(dataOf(l).triggers?.length
                    ? [
                        {
                          label: "Copy Trigger Words",
                          onSelect: () => void copy(dataOf(l).triggers!.join(", ")),
                        },
                      ]
                    : []),
                  { label: "Test…", disabled: !l.installed, onSelect: () => setTesting(l) },
                  ...(dataOf(l).source
                    ? [
                        {
                          label: "Open Source Page",
                          onSelect: () => open(dataOf(l).source, "_blank", "noreferrer"),
                        },
                      ]
                    : []),
                ])}
              />
            )}
          </For>
        </Rows>
      </Show>
      <Show when={testing()}>
        {(l) => <LoraTest lora={l()} onClose={() => setTesting(undefined)} />}
      </Show>
    </>
  );
}

/** Like or dislike a LoRA; tapping the same one again clears it. */
function Rating(props: { name: string }) {
  const ratings = useLoraRatings();
  const rate = useRateLora();
  const r = () => ratings.data?.get(props.name) ?? null;
  const set = (v: string) => rate.mutate({ name: props.name, rating: r() === v ? null : v });
  return (
    <div class="flex shrink-0">
      <Button
        variant="ghost"
        label="Like"
        aria-pressed={String(r() === "star")}
        onClick={() => set("star")}
      >
        <Show when={r() === "star"} fallback={<Icon of={LIKE} />}>
          <Icon of={LIKE} class="pop fill-star text-star" />
        </Show>
      </Button>
      <Button
        variant="ghost"
        label="Dislike"
        aria-pressed={String(r() === "hide")}
        onClick={() => set("hide")}
      >
        <Icon of={DISLIKE} class={r() === "hide" ? "text-foreground" : "text-muted"} />
      </Button>
    </div>
  );
}
