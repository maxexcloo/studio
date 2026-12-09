import type { JSX } from "@solidjs/web";
import { Ellipsis, ImagePlus, Search, Upload } from "lucide";
import { createMemo, createSignal, For, Loading, Show } from "solid-js";

import { fileUrl, thumbUrl } from "../../api/media";
import { useUpload } from "../../queries/composer";
import { useMediaList } from "../../queries/media";
import { Button } from "../../ui/button";
import { Empty, Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Modal } from "../../ui/modal";
import { TabList } from "../../ui/tabs";
import { TextField } from "../../ui/text-field";
import { Chip } from "./chip";
import { composer, draft, updateDraft } from "./draft";
import { slots } from "./profile";
import { useCurrent } from "./submit";

const move = (list: number[], from: number, to: number) => {
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
};

/** The References chip: numbered slots by role, unused references, and a picker of the gallery and uploads. */
export function ReferencesChip() {
  const { current } = useCurrent();
  const roles = () => slots(current()?.caps ?? { kind: composer.kind });
  const refs = () => draft().references;
  return (
    <Chip
      label="References"
      active={!!refs().length}
      icon={
        <Show when={refs().length} fallback={<Icon of={ImagePlus} />}>
          <span class="flex -space-x-2">
            <For each={refs().slice(0, 3)}>
              {(id) => (
                <img
                  src={thumbUrl({ id })}
                  alt=""
                  class="size-5 rounded-xs object-cover ring-2 ring-default"
                />
              )}
            </For>
          </span>
        </Show>
      }
      text={refs().length ? `References · ${refs().length}` : "References"}
      class="w-[28rem]"
    >
      {(close) => <Picker roles={roles()} close={close} />}
    </Chip>
  );
}

function Picker(props: { roles: string[]; close: () => void }) {
  const { current } = useCurrent();
  const upload = useUpload();
  const [tab, setTab] = createSignal<"gallery" | "uploads">("gallery");
  const [q, setQ] = createSignal("");
  const [replacing, setReplacing] = createSignal<number | null>(null);
  const [preview, setPreview] = createSignal<number | null>(null);
  const refs = () => draft().references;
  const full = () => refs().length >= props.roles.length && replacing() === null;
  const pick = (id: number) => {
    const at = replacing();
    if (at !== null) {
      updateDraft({ references: refs().map((r, i) => (i === at ? id : r)) });
      setReplacing(null);
      return;
    }
    if (refs().includes(id)) return updateDraft({ references: refs().filter((r) => r !== id) });
    if (full()) return;
    updateDraft({ references: [...refs(), id] });
    // Single-picture models are done after one pick.
    if (props.roles.length === 1) props.close();
  };
  const files = async (list: FileList | null) => {
    if (!list?.length) return;
    const items = (await upload.mutate([...list])) ?? [];
    updateDraft({
      references: [...refs(), ...items.map((m) => m.id)].slice(
        0,
        Math.max(props.roles.length, refs().length),
      ),
    });
  };

  return (
    <Show
      when={props.roles.length}
      fallback={
        <p class="text-sm text-muted">
          {current()?.name} doesn't take references. Pick an edit model to use them.
        </p>
      }
    >
      <div class="space-y-3">
        <ol class="flex flex-wrap gap-2">
          <For each={props.roles}>
            {(role, i) => (
              <li class="w-20 text-center">
                <Show
                  when={refs()[i()]}
                  fallback={
                    <div
                      class={[
                        "grid aspect-square place-items-center rounded-md border border-dashed border-border text-xs text-muted",
                        { "border-foreground text-foreground": replacing() === i() },
                      ]}
                    >
                      {i() + 1}
                    </div>
                  }
                >
                  {(id) => (
                    <div
                      class={[
                        "relative aspect-square overflow-hidden rounded-md",
                        { "ring-2 ring-foreground": replacing() === i() },
                      ]}
                    >
                      <img src={thumbUrl({ id: id() })} alt={role} class="size-full object-cover" />
                      <span class="absolute top-1 left-1 grid size-5 place-items-center rounded-full bg-black/70 text-xs text-white tabular-nums">
                        {i() + 1}
                      </span>
                      <Menu
                        label={`${role} Actions`}
                        placement="bottom-start"
                        trigger={(p) => (
                          <button
                            {...p}
                            type="button"
                            aria-label={`${role} Actions`}
                            class="absolute right-0.5 bottom-0.5 grid size-7 place-items-center rounded-full bg-black/60 text-white"
                          >
                            <Icon of={Ellipsis} class="size-4" />
                          </button>
                        )}
                        items={[
                          {
                            label: "Move Earlier",
                            disabled: i() === 0,
                            onSelect: () => updateDraft({ references: move(refs(), i(), i() - 1) }),
                          },
                          {
                            label: "Move Later",
                            disabled: i() >= refs().length - 1,
                            onSelect: () => updateDraft({ references: move(refs(), i(), i() + 1) }),
                          },
                          { label: "Preview", onSelect: () => setPreview(id()) },
                          { label: "Replace", onSelect: () => setReplacing(i()) },
                          {
                            label: "Remove",
                            danger: true,
                            divider: true,
                            onSelect: () =>
                              updateDraft({ references: refs().filter((_, k) => k !== i()) }),
                          },
                        ]}
                      />
                    </div>
                  )}
                </Show>
                <p class="mt-1 truncate text-xs text-muted">{role}</p>
              </li>
            )}
          </For>
        </ol>
        <Show when={refs().length > props.roles.length}>
          <div class="rounded-md bg-danger/10 p-3 text-xs">
            <p class="mb-2 text-danger">
              {current()?.name} uses {props.roles.length}. Remove the rest to generate.
            </p>
            <div class="flex flex-wrap gap-2">
              <For each={refs().slice(props.roles.length)}>
                {(id) => (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => updateDraft({ references: refs().filter((r) => r !== id) })}
                  >
                    <img src={thumbUrl({ id })} alt="" class="size-5 rounded-xs object-cover" />
                    Remove
                  </Button>
                )}
              </For>
            </div>
          </div>
        </Show>
        <Show when={full()}>
          <p class="text-xs text-muted">
            All slots are filled. Tap a picture to remove it, or use a slot's Replace.
          </p>
        </Show>
        <Show when={replacing() !== null}>
          <p class="text-xs text-muted">Pick the picture for slot {replacing()! + 1}.</p>
        </Show>
        <div class="flex items-center gap-2">
          <TabList
            label="Source"
            value={tab()}
            onChange={setTab}
            options={[
              { value: "gallery", label: "Gallery" },
              { value: "uploads", label: "Uploads" },
            ]}
          />
          <TextField
            label="Search"
            hideLabel
            value={q()}
            onChange={setQ}
            placeholder="Search"
            icon={<Icon of={Search} />}
            inputmode="search"
            class="text-base md:text-sm"
          />
        </div>
        <Loading
          fallback={
            <p class="flex items-center gap-2 py-6 text-sm text-muted">
              <Spinner />
              Loading pictures…
            </p>
          }
        >
          <Grid
            filter={
              tab() === "uploads"
                ? { origin: "upload", q: q() || undefined }
                : { kind: "image", q: q() || undefined }
            }
            picked={refs()}
            onPick={pick}
            upload={
              <label class="grid aspect-square cursor-pointer place-items-center rounded-md border border-dashed border-border text-center text-xs text-muted hover:bg-default">
                <span class="flex flex-col items-center gap-1 px-1">
                  <Show when={upload.isPending} fallback={<Icon of={Upload} class="size-5" />}>
                    <Spinner />
                  </Show>
                  Upload
                </span>
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  class="sr-only"
                  onChange={(e) => files(e.currentTarget.files)}
                />
              </label>
            }
          />
        </Loading>
        <p class="text-xs text-muted">Upload, paste or drop images on the composer.</p>
      </div>
      <Modal
        open={preview() !== null}
        onOpenChange={(o) => !o && setPreview(null)}
        title="Preview"
        class="w-[min(40rem,calc(100vw-2rem))]"
      >
        <div class="px-6 pb-6">
          <Show when={preview()}>
            {(id) => (
              <img
                src={fileUrl({ id: id() })}
                alt="Reference preview"
                class="max-h-[70vh] w-full rounded-md object-contain"
              />
            )}
          </Show>
        </div>
      </Modal>
    </Show>
  );
}

function Grid(props: {
  filter: { kind?: string; origin?: string; q?: string };
  picked: number[];
  onPick: (id: number) => void;
  upload: JSX.Element;
}) {
  const list = useMediaList(() => props.filter);
  const items = createMemo(() =>
    (list.data?.pages ?? []).flatMap((p) => p.items ?? []).slice(0, 60),
  );
  return (
    <div class="grid max-h-72 grid-cols-4 gap-1.5 overflow-y-auto sm:grid-cols-5">
      {props.upload}
      <For each={items()} fallback={<Empty class="col-span-3 py-6">Nothing matches.</Empty>}>
        {(m) => {
          const at = () => props.picked.indexOf(m.id);
          return (
            <button
              type="button"
              aria-label={m.title || `Picture ${m.id}`}
              aria-pressed={at() >= 0 ? "true" : "false"}
              onClick={() => props.onPick(m.id)}
              class="relative aspect-square overflow-hidden rounded-md outline-offset-2 aria-pressed:outline-2 aria-pressed:outline-foreground"
            >
              <img src={thumbUrl(m)} alt="" loading="lazy" class="size-full object-cover" />
              <Show when={at() >= 0}>
                <span class="tick absolute top-1 right-1 grid size-5 place-items-center rounded-full bg-foreground text-xs text-background tabular-nums">
                  {at() + 1}
                </span>
              </Show>
            </button>
          );
        }}
      </For>
    </div>
  );
}
