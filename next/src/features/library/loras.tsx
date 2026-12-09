import { Download, EyeOff, RefreshCw, Star } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";
import type { LibraryEntry } from "studio-web/types";

import { ago, bytes } from "../../lib/format";
import {
  useCheckUpdates,
  useDownload,
  useLibraryItems,
  useLoraRatings,
  useRateLora,
} from "../../queries/library";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Segmented } from "../../ui/segmented";
import { LoraTest } from "./lora-test";
import { dataOf, Heading, Pending, RecordRow, Rows, Toolbar } from "./parts";
import { useRecordMenu } from "./records";

type View = "installed" | "available" | "outdated";

/** LoRAs: those installed, those on Civitai not yet downloaded, and those with a newer version. */
export function Loras() {
  const [q, setQ] = createSignal("");
  const [view, setView] = createSignal<View>("installed");
  const [testing, setTesting] = createSignal<LibraryEntry>();
  const loras = useLibraryItems(() => "lora", q);
  const check = useCheckUpdates();
  const download = useDownload();
  const menu = useRecordMenu();
  const of = (v: View) =>
    (loras.data ?? []).filter((l) =>
      v === "available" ? !l.installed : l.installed && (v === "installed" || l.outdated),
    );
  const shown = createMemo(() => of(view()));
  const checked = () => Math.max(0, ...(loras.data ?? []).map((l) => l.latest?.checkedAt ?? 0));
  const meta = (l: LibraryEntry) => {
    const d = dataOf(l);
    return [
      d.family,
      d.kept !== undefined && `Kept ${Math.round(d.kept * 100)}%`,
      l.outdated && l.latest && `${l.latest.name} available`,
      d.size && bytes(d.size),
      d.triggers?.[0] && `“${d.triggers[0]}”`,
    ]
      .filter(Boolean)
      .join(" · ");
  };
  return (
    <>
      <Toolbar q={q()} onQ={setQ} noun="LoRAs">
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
        <Button variant="secondary" disabled={check.isPending} onClick={() => check.mutate()}>
          <Icon of={RefreshCw} class="size-4" />
          Check for Updates
        </Button>
      </Toolbar>
      <Pending directories={["loras"]} />
      <Heading
        action={
          <Show when={checked()}>
            <span class="text-xs text-muted">Checked Civitai {ago(checked())} ago</span>
          </Show>
        }
      >
        {shown().length} LoRAs
      </Heading>
      <Rows>
        <For
          each={shown()}
          fallback={
            <p class="py-8 text-center text-sm text-muted">
              {view() === "outdated" ? "Every LoRA is up to date." : "No LoRAs match."}
            </p>
          }
        >
          {(l) => (
            <RecordRow
              thumb={dataOf(l).cover}
              name={l.name}
              flags={l.uncensored ? ["Uncensored"] : []}
              meta={meta(l)}
              trailing={
                l.installed ? (
                  <Rating name={l.name} />
                ) : (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      download.mutate({
                        url: `https://civitai.com/api/download/${l.id}`,
                        directory: "loras",
                        name: `${l.id}.safetensors`,
                      })
                    }
                  >
                    <Icon of={Download} class="size-4" />
                    Download
                  </Button>
                )
              }
              menu={menu(l, [
                { label: "Test…", disabled: !l.installed, onSelect: () => setTesting(l) },
                ...(l.outdated
                  ? [
                      {
                        label: "Update",
                        onSelect: () =>
                          download.mutate({
                            url: `https://civitai.com/api/download/${l.latest!.versionId}`,
                            directory: "loras",
                            name: `${l.id}.safetensors`,
                          }),
                      },
                    ]
                  : []),
                {
                  label: "Open Source Page",
                  onSelect: () =>
                    open(
                      `https://civitai.com/search/models?query=${encodeURIComponent(l.name)}`,
                      "_blank",
                      "noreferrer",
                    ),
                },
              ])}
            />
          )}
        </For>
      </Rows>
      <Show when={testing()}>
        {(l) => <LoraTest lora={l()} onClose={() => setTesting(undefined)} />}
      </Show>
    </>
  );
}

/** Star or Hide a LoRA; tapping the same one again clears it. */
function Rating(props: { name: string }) {
  const ratings = useLoraRatings();
  const rate = useRateLora();
  const r = () => ratings.data?.get(props.name) ?? null;
  const set = (v: string) => rate.mutate({ name: props.name, rating: r() === v ? null : v });
  return (
    <div class="flex shrink-0">
      <Button
        variant="ghost"
        label={r() === "like" ? "Unstar" : "Star"}
        onClick={() => set("like")}
      >
        <Show when={r() === "like"} fallback={<Icon of={Star} />}>
          <Icon of={Star} class="pop fill-star text-star" />
        </Show>
      </Button>
      <Button
        variant="ghost"
        label={r() === "dislike" ? "Unhide" : "Hide"}
        onClick={() => set("dislike")}
      >
        <Icon of={EyeOff} class={r() === "dislike" ? "text-foreground" : "text-muted"} />
      </Button>
    </div>
  );
}
