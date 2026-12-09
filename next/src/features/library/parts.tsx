import type { JSX } from "@solidjs/web";
import { Ellipsis, FileText, Search } from "lucide";
import { For, Show } from "solid-js";
import type { AgentDownload, LibraryEntry } from "studio-web/types";

import { thumbUrl } from "../../api/media";
import { bytes } from "../../lib/format";
import { useDownload, useFiles, useStopDownload } from "../../queries/library";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { Progress } from "../../ui/progress";
import { TextField } from "../../ui/text-field";

/** The fields Library's record kinds keep in `data`. */
export type RecordData = {
  cover?: number;
  text?: string;
  instruction?: string;
  type?: string;
  group?: string;
  showIn?: string[];
  enabled?: boolean;
  usedBy?: number;
  output?: "image" | "video";
  parts?: string[];
  model?: string;
  models?: string[];
  images?: number[];
  aspectRatio?: string;
  count?: number;
  steps?: number;
  guidance?: number;
  seconds?: number;
  family?: string;
  strength?: number;
  triggers?: string[];
  kept?: number;
  size?: number;
  source?: string;
  loras?: { name: string; strength: number }[];
};
export const dataOf = (e: Pick<LibraryEntry, "data">) => (e.data ?? {}) as RecordData;

/** A section's sticky top: search, then the section's own filters and New. */
export const Toolbar = (props: {
  q: string;
  onQ: (q: string) => void;
  noun: string;
  children?: JSX.Element;
}) => (
  <div class="sticky top-0 z-10 -mx-4 flex flex-wrap items-center gap-2 bg-background px-4 py-3 md:-mx-8 md:bg-overlay md:px-8">
    <TextField
      class="min-w-48 flex-1"
      label={`Search ${props.noun}`}
      hideLabel
      placeholder={`Search ${props.noun}`}
      icon={<Icon of={Search} />}
      inputmode="search"
      value={props.q}
      onChange={props.onQ}
    />
    {props.children}
  </div>
);

export const Heading = (props: { children: JSX.Element; action?: JSX.Element }) => (
  <div class="flex min-h-8 items-end justify-between gap-3 px-1 pt-3 pb-2">
    <h3 class="text-xs text-muted">{props.children}</h3>
    {props.action}
  </div>
);

export const Thumb = (props: { id?: number; class?: string }) => (
  <Show
    when={props.id}
    fallback={
      <span
        class={[
          "grid size-11 shrink-0 place-items-center rounded-sm bg-default text-muted",
          props.class,
        ]}
      >
        <Icon of={FileText} class="size-4" />
      </span>
    }
  >
    {(id) => (
      <img
        src={thumbUrl({ id: id() })}
        alt=""
        loading="lazy"
        class={["size-11 shrink-0 rounded-sm bg-default object-cover", props.class]}
      />
    )}
  </Show>
);

/** A list row: thumbnail, name with its flags, a detail line, then trailing controls and the row menu. */
export function RecordRow(props: {
  thumb?: number;
  name: string;
  flags?: string[];
  meta: JSX.Element;
  onOpen?: () => void;
  trailing?: JSX.Element;
  menu: MenuItem[];
  dim?: boolean;
}) {
  return (
    <div class={["flex min-h-16 items-center gap-3 py-2", { "opacity-60": props.dim }]}>
      <button
        class="flex min-w-0 flex-1 items-center gap-3 text-left"
        onClick={() => props.onOpen?.()}
        disabled={!props.onOpen}
      >
        <Thumb id={props.thumb} />
        <span class="min-w-0 flex-1">
          <span class="flex items-center gap-2">
            <span class="truncate text-base md:text-sm">{props.name}</span>
            <For each={props.flags}>
              {(f) => <span class="chip chip--sm chip--default shrink-0">{f}</span>}
            </For>
          </span>
          <span class="block truncate text-xs text-muted">{props.meta}</span>
        </span>
      </button>
      {props.trailing}
      <Menu
        label={`${props.name} actions`}
        trigger={(p) => (
          <Button {...p} variant="ghost" label={`More for ${props.name}`}>
            <Icon of={Ellipsis} />
          </Button>
        )}
        items={props.menu}
      />
    </div>
  );
}

/** A card of rows with dividers. */
export const Rows = (props: { children: JSX.Element }) => (
  <div class="divide-y divide-separator rounded-lg bg-surface px-4">{props.children}</div>
);

const STATE: Record<string, string> = { done: "Done", failed: "Failed", stopped: "Paused" };

/** Downloads and imports into these directories, above the section's list; nothing when there are none. */
export function Pending(props: { directories: string[] }) {
  const files = useFiles();
  const downloads = () =>
    (files.data?.downloads ?? []).filter((d) => props.directories.includes(d.directory));
  return (
    <Show when={downloads().length}>
      <Heading>Downloading / Importing</Heading>
      <Rows>
        <For each={downloads()}>{(d) => <DownloadRow download={d} />}</For>
      </Rows>
    </Show>
  );
}

export function DownloadRow(props: { download: AgentDownload }) {
  const stop = useStopDownload();
  const retry = useDownload();
  const d = () => props.download;
  const pct = () => Math.round((d().received / (d().total || 1)) * 100);
  const again = () => retry.mutate({ url: d().url, directory: d().directory, name: d().name });
  return (
    <div class="flex min-h-16 items-center gap-3 py-2">
      <Thumb />
      <div class="min-w-0 flex-1 space-y-1.5">
        <div class="flex justify-between gap-2 text-base md:text-sm">
          <span class="truncate">{d().name}</span>
          <span
            class={[
              "shrink-0 tabular-nums",
              d().state === "failed"
                ? "text-danger"
                : d().state === "stopped"
                  ? "text-warning"
                  : "text-muted",
            ]}
          >
            {d().state === "downloading" ? `${pct()}%` : (STATE[d().state] ?? d().state)}
          </span>
        </div>
        <Show when={d().state !== "done"}>
          <Progress value={pct()} label={`Downloading ${d().name}`} />
        </Show>
        <p class="truncate text-xs text-muted">
          {d().error ?? `${bytes(d().received)} of ${bytes(d().total ?? 0)} · ${d().directory}`}
        </p>
      </div>
      <Show
        when={d().state === "downloading"}
        fallback={
          <Show
            when={d().state === "done"}
            fallback={
              <>
                <Button size="sm" variant="secondary" onClick={again}>
                  {d().state === "failed" ? "Retry" : "Resume"}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => stop.mutate(d().id)}>
                  {d().state === "failed" ? "Clear" : "Discard"}
                </Button>
              </>
            }
          >
            <Button size="sm" variant="ghost" onClick={() => stop.mutate(d().id)}>
              Clear
            </Button>
          </Show>
        }
      >
        <Button size="sm" variant="secondary" onClick={() => stop.mutate(d().id)}>
          Stop
        </Button>
      </Show>
    </div>
  );
}
