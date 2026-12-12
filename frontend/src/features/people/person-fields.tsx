import { Ellipsis, GripVertical, Plus, Sparkles, Upload, X } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import { usePeopleIdeas } from "../../queries/library";
import { useMediaList, useUpload } from "../../queries/media";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";

const MAX = 12;

/** A person's images, cover first, up to twelve; and AI name ideas from them. */
export function PersonFields(props: {
  images: number[];
  onChange: (images: number[]) => void;
  onName?: (name: string) => void;
}) {
  const ideas = usePeopleIdeas();
  const [tried, setTried] = createSignal<string[]>([]);
  const [picking, setPicking] = createSignal(false);
  const move = (id: number, to: number) => {
    const rest = props.images.filter((x) => x !== id);
    props.onChange([...rest.slice(0, to), id, ...rest.slice(to)]);
  };
  const upload = useUpload();
  const [dragging, setDragging] = createSignal(-1);
  const drag = (to: number) => {
    const from = dragging();
    if (from < 0 || from === to) return;
    const next = [...props.images];
    next.splice(to, 0, ...next.splice(from, 1));
    props.onChange(next);
    setDragging(to);
  };
  const add = (input: HTMLInputElement) =>
    void (
      input.files?.length &&
      upload.mutate([...input.files].slice(0, MAX - props.images.length)).then((done) => {
        input.value = "";
        const ids = (done ?? []).flatMap((r) => (r.media ? [r.media.id] : []));
        props.onChange([...props.images, ...ids].slice(0, MAX));
      })
    );
  const suggest = () => ideas.mutate({ assetIds: props.images, avoid: tried() });
  return (
    <div class="space-y-3">
      <div class="flex items-center justify-between">
        <p class="label">
          Images{" "}
          <span class="text-muted">
            {props.images.length} of {MAX}
          </span>
        </p>
        <Show when={props.onName}>
          <Button
            size="sm"
            variant="ghost"
            disabled={!props.images.length || ideas.isPending}
            onClick={suggest}
          >
            <Icon of={Sparkles} />
            Suggest Name
          </Button>
        </Show>
      </div>
      <Show when={ideas.data?.options?.length}>
        <div class="flex flex-wrap gap-2">
          <For each={ideas.data?.options}>
            {(n) => (
              <button
                class="chip chip--md chip--default min-h-8 pointer-coarse:min-h-11"
                onClick={() => {
                  props.onName?.(n);
                  setTried((t) => [...t, ...(ideas.data?.options ?? [])]);
                }}
              >
                {n}
              </button>
            )}
          </For>
        </div>
      </Show>
      <div class="grid grid-cols-4 gap-2">
        <For each={props.images}>
          {(id, i) => (
            <div
              draggable={dragging() === i() ? "true" : "false"}
              onDragOver={(e) => (e.preventDefault(), drag(i()))}
              onDragEnd={() => setDragging(-1)}
              class="relative aspect-square overflow-hidden rounded-md bg-default"
            >
              <span
                aria-hidden="true"
                onPointerDown={() => setDragging(i())}
                onPointerUp={() => setDragging(-1)}
                class="absolute top-1 left-1 grid size-8 cursor-grab place-items-center rounded-full bg-scrim text-white max-md:hidden"
              >
                <Icon of={GripVertical} class="size-4" />
              </span>
              <img src={thumbUrl({ id })} alt="" class="size-full object-cover" />
              <Show when={i() === 0}>
                <span class="absolute bottom-1 left-1 rounded-sm bg-scrim px-1.5 text-xs text-white">
                  Cover
                </span>
              </Show>
              <Menu
                label="Image Actions"
                trigger={(p) => (
                  <button
                    {...p}
                    aria-label="Image Actions"
                    class="absolute top-1 right-1 grid size-8 place-items-center rounded-full bg-scrim text-white"
                  >
                    <Icon of={Ellipsis} />
                  </button>
                )}
                items={[
                  { label: "Make Cover", disabled: i() === 0, onSelect: () => move(id, 0) },
                  { label: "Move Earlier", disabled: i() === 0, onSelect: () => move(id, i() - 1) },
                  {
                    label: "Move Later",
                    disabled: i() === props.images.length - 1,
                    onSelect: () => move(id, i() + 1),
                  },
                  {
                    label: "Remove",
                    danger: true,
                    divider: true,
                    onSelect: () => props.onChange(props.images.filter((x) => x !== id)),
                  },
                ]}
              />
            </div>
          )}
        </For>
        <Show when={props.images.length < MAX}>
          <label
            class="grid aspect-square cursor-pointer place-items-center rounded-md border border-dashed border-border text-muted hover:text-foreground has-focus-visible:status-focused"
            aria-label="Upload Images"
          >
            <Icon of={Upload} class="size-5" />
            <input
              type="file"
              accept="image/*"
              multiple
              class="sr-only"
              onChange={(e) => add(e.currentTarget)}
            />
          </label>
          <button
            class="grid aspect-square place-items-center rounded-md border border-dashed border-border text-muted hover:text-foreground"
            aria-label="Add Images"
            aria-expanded={picking() ? "true" : "false"}
            onClick={() => setPicking((p) => !p)}
          >
            <Icon of={picking() ? X : Plus} class="size-5" />
          </button>
        </Show>
      </div>
      <Show when={picking() && props.images.length < MAX}>
        <p class="label">Add From Gallery</p>
        <Picker taken={props.images} onPick={(id) => props.onChange([...props.images, id])} />
      </Show>
    </div>
  );
}

/** Recent images from the gallery to add. */
function Picker(props: { taken: number[]; onPick: (id: number) => void }) {
  const list = useMediaList(() => ({ kind: "image" }));
  const items = () =>
    (list.data?.pages[0]?.items ?? []).filter((m) => !props.taken.includes(m.id)).slice(0, 24);
  return (
    <div class="grid grid-cols-6 gap-1.5">
      <For each={items()}>
        {(m) => (
          <button
            class="aspect-square overflow-hidden rounded-sm"
            aria-label={`Add ${m.title}`}
            onClick={() => props.onPick(m.id)}
          >
            <img src={thumbUrl(m)} alt="" class="size-full object-cover" />
          </button>
        )}
      </For>
    </div>
  );
}
