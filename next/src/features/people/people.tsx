import { Ellipsis, Plus, User } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import { useLibraryItems } from "../../queries/library";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Segmented } from "../../ui/segmented";
import { blank, openEditor } from "../library/editor";
import { dataOf, Toolbar } from "../library/parts";
import { useRecordMenu } from "../library/records";

/** People look most alike in results with at least this many reference images. */
const ENOUGH = 4;

/** People: the faces Studio keeps consistent, newest first, each with up to twelve images. */
export function People() {
  const [q, setQ] = createSignal("");
  const [filter, setFilter] = createSignal<"all" | "short">("all");
  const people = useLibraryItems(() => "people");
  const menu = useRecordMenu();
  const missing = (n: number) => Math.max(0, ENOUGH - n);
  const shown = () =>
    [...(people.data ?? [])]
      .filter((p) => p.name.toLowerCase().includes(q().trim().toLowerCase()))
      .filter((p) => filter() === "all" || missing(dataOf(p).referenceIds?.length ?? 0))
      .sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
  return (
    <>
      <Toolbar q={q()} onQ={setQ} noun="people">
        <Segmented
          label="Images"
          value={filter()}
          onChange={setFilter}
          options={[
            { value: "all", label: "All" },
            { value: "short", label: <span class="whitespace-nowrap">Needs Images</span> },
          ]}
        />
        <Button
          variant="secondary"
          onClick={() => openEditor({ entry: blank("person"), isNew: true })}
        >
          <Icon of={Plus} class="size-4" />
          New Person
        </Button>
      </Toolbar>
      <div class="grid grid-cols-2 gap-3 pt-2 sm:grid-cols-3 lg:grid-cols-4">
        <For
          each={shown()}
          fallback={
            <p class="col-span-full py-12 text-center text-sm text-muted">
              No people yet. Add one, then use them in the composer.
            </p>
          }
        >
          {(p) => {
            const images = () => dataOf(p).referenceIds ?? [];
            return (
              <div class="relative overflow-hidden rounded-lg bg-surface">
                <button class="block w-full text-left" onClick={() => openEditor({ entry: p })}>
                  <Show
                    when={images()[0]}
                    fallback={
                      <span class="grid aspect-square place-items-center bg-default text-muted">
                        <Icon of={User} class="size-8" />
                      </span>
                    }
                  >
                    {(cover) => (
                      <img
                        src={thumbUrl({ id: cover() })}
                        alt=""
                        loading="lazy"
                        class="aspect-square w-full object-cover"
                      />
                    )}
                  </Show>
                  <span class="block space-y-0.5 p-3">
                    <span class="block truncate text-base md:text-sm">{p.name}</span>
                    <span class="block truncate text-xs text-muted">
                      {p.description || "No description"}
                    </span>
                    <span class="block text-xs text-muted">
                      {images().length} images
                      {missing(images().length)
                        ? ` · ${missing(images().length)} more would help`
                        : ""}
                    </span>
                  </span>
                </button>
                <Menu
                  label={`${p.name} actions`}
                  trigger={(t) => (
                    <button
                      {...t}
                      aria-label={`More for ${p.name}`}
                      class="absolute top-2 right-2 grid size-9 place-items-center rounded-full bg-black/60 text-white"
                    >
                      <Icon of={Ellipsis} class="size-4" />
                    </button>
                  )}
                  items={menu(p)}
                />
              </div>
            );
          }}
        </For>
      </div>
    </>
  );
}
