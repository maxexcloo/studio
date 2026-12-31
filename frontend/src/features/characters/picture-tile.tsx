import type { JSX } from "@solidjs/web";
import {
  ArrowUpRight,
  Images,
  ImagePlus,
  RefreshCw,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  Upload,
} from "lucide";
import { Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { StoreJob } from "../../api/types.gen";
import { usePreviews } from "../../queries/jobs/jobs";
import { Button } from "../../ui/buttons/button";
import { Icon } from "../../ui/marks/icon";
import { GeneratingPreview } from "../../ui/media/generating-preview";
import { Menu, type MenuItem } from "../../ui/menus/menu";

/**
 * One picture of a character, whose tap lists what can be done with it: seen, made, chosen,
 * uploaded or taken away.
 */
export function PictureTile(props: {
  label: string;
  /** The picture's ID, 0 for none. */
  id: number;
  running?: boolean;
  /** It is made once the pictures it is made from are. */
  waiting?: boolean;
  /** Shows a landscape sheet whole rather than filling the tile. */
  sheet?: boolean;
  job?: StoreJob;
  /** What a check found plainly wrong with it. */
  fault?: string;
  onOpen: () => void;
  onChoose: () => void;
  onUpload: (file: File) => void;
  onRemove: () => void;
  /** Makes it, or makes it again; none where nothing can. */
  onMake?: () => void;
  onStop?: () => void;
  onUndo?: () => void;
}) {
  let input!: HTMLInputElement;
  const icon = (of: Parameters<typeof Icon>[0]["of"]) => <Icon of={of} />;
  const items = (): MenuItem[] =>
    props.running
      ? props.onStop
        ? [
            {
              label: "Stop",
              icon: <Icon of={Square} class="fill-current" />,
              danger: true,
              onSelect: props.onStop,
            },
          ]
        : []
      : [
          ...(props.id
            ? [{ label: "Open", icon: icon(ArrowUpRight), onSelect: props.onOpen }]
            : []),
          {
            label: "Choose…",
            icon: icon(Images),
            divider: !!props.id,
            onSelect: props.onChoose,
          },
          ...(props.onMake
            ? [
                {
                  label: props.id ? "Make Again" : "Make",
                  icon: icon(props.id ? RefreshCw : Sparkles),
                  onSelect: props.onMake,
                },
              ]
            : []),
          { label: "Upload", icon: icon(Upload), onSelect: () => input.click() },
          ...(props.onUndo
            ? [
                {
                  label: "Undo",
                  icon: icon(Undo2),
                  divider: true,
                  onSelect: props.onUndo,
                },
              ]
            : []),
          ...(props.id
            ? [
                {
                  label: "Remove",
                  icon: icon(Trash2),
                  danger: true,
                  divider: true,
                  onSelect: props.onRemove,
                },
              ]
            : []),
        ];
  return (
    <div class="min-w-0">
      <Menu
        label={`${props.label} Actions`}
        placement="bottom-start"
        items={items}
        trigger={(t) => (
          <button
            type="button"
            {...t}
            aria-label={props.label}
            class={[
              "relative grid aspect-3/4 w-full cursor-pointer place-items-center overflow-hidden rounded-tile text-muted outline-none focus-visible:status-focused",
              props.id || props.running ? "bg-media" : "border border-dashed border-border",
            ]}
          >
            <Show
              when={props.id}
              fallback={!props.running && <Icon of={ImagePlus} class="size-6" />}
            >
              {(id) => (
                <img
                  src={thumbUrl({ id: id() })}
                  alt=""
                  decoding="async"
                  class={[
                    "absolute inset-0 size-full",
                    props.sheet ? "object-contain" : "object-cover",
                  ]}
                />
              )}
            </Show>
            <Show when={props.running}>
              <Making job={props.job} />
            </Show>
          </button>
        )}
      />
      <p class="mt-1 truncate text-center text-xs text-muted">
        {props.label}
        {props.waiting ? " · Waiting" : props.job?.status === "failed" ? " · Failed" : ""}
      </p>
      <Show when={!props.running && props.fault}>
        {(fault) => (
          <div class="mt-1 text-center">
            <p class="text-xs text-warning">{fault()}</p>
            <Show when={props.onMake}>
              {(make) => (
                <Button variant="tertiary" size="sm" onClick={() => make()()}>
                  Make Again
                </Button>
              )}
            </Show>
          </div>
        )}
      </Show>
      <input
        ref={input}
        type="file"
        accept="image/*"
        aria-label={`Upload ${props.label}`}
        tabindex="-1"
        class="sr-only"
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          if (file) props.onUpload(file);
          e.currentTarget.value = "";
        }}
      />
    </div>
  );
}

function Making(props: { job?: StoreJob }): JSX.Element {
  const previews = usePreviews(() => props.job?.id ?? 0);
  return <GeneratingPreview src={previews()[0]} progress={props.job?.progress} />;
}
