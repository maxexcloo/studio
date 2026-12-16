import { Ellipsis, Plus, User } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { displayUrl, thumbUrl } from "../../api/media";
import type { LibraryEntry } from "../../api/types.gen";
import { count } from "../../lib/format";
import { persisted } from "../../lib/persisted";
import { useLibraryItems } from "../../queries/library";
import { ActiveFilters, FilterChip } from "../../ui/active-filters";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { FilterFacets, FilterPopup } from "../../ui/filter-popup";
import { Heading } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Modal } from "../../ui/modal";
import { SortMenu, type SortChoice } from "../../ui/sort-menu";
import { blank, openEditor } from "../library/editor";
import { useRecordMenu } from "../library/menu";
import { dataOf, Toolbar } from "../library/parts";

/** People look most alike in results with at least this many reference images. */
const ENOUGH = 4;

const IMAGES = { short: "Needs Images", enough: "Enough Images" } as const;
type Images = keyof typeof IMAGES;
type Sort = "added" | "name";
const SORTS: SortChoice<Sort>[][] = [
  [
    { value: "added", label: "Added", order: ["Oldest First", "Newest First"] },
    { value: "name", label: "Name", order: ["A–Z", "Z–A"] },
  ],
];
const [sorting, setSorting] = persisted("library-people-sort", {
  by: "added" as Sort,
  descending: true,
});

/** People: the faces Studio keeps consistent, each with up to twelve images. */
export function People() {
  const [q, setQ] = createSignal("");
  const [images, setImages] = createSignal<Images | "">("");
  const people = useLibraryItems(() => "people");
  const [preview, setPreview] = createSignal<LibraryEntry>();
  const menu = useRecordMenu();
  const missing = (n: number) => Math.max(0, ENOUGH - n);
  const shown = () =>
    [...(people.data ?? [])]
      .filter((p) =>
        `${p.name} ${p.id} ${p.description}`.toLowerCase().includes(q().trim().toLowerCase()),
      )
      .filter(
        (p) =>
          !images() || !!missing(dataOf(p).referenceIds?.length ?? 0) === (images() === "short"),
      )
      .sort(
        (a, b) =>
          (sorting.descending ? -1 : 1) *
          ((sorting.by === "added" && (a.savedAt ?? 0) - (b.savedAt ?? 0)) ||
            a.name.localeCompare(b.name)),
      );
  return (
    <>
      <Toolbar
        q={q()}
        onQ={setQ}
        noun="People"
        action={
          <Button
            variant="secondary"
            onClick={() => openEditor({ entry: blank("people"), isNew: true })}
          >
            <Icon of={Plus} />
            New Person
          </Button>
        }
      >
        <SortMenu
          groups={SORTS}
          value={sorting.by}
          onChange={(by) => setSorting({ by })}
          descending={sorting.descending}
          onDescending={(descending) => setSorting({ descending })}
        />
        <FilterPopup active={+!!images()}>
          <FilterFacets
            facets={[
              {
                title: "Images",
                value: images(),
                options: Object.entries(IMAGES).map(([value, label]) => ({ value, label })),
                onChange: (v) => setImages(v as Images | ""),
              },
            ]}
          />
        </FilterPopup>
      </Toolbar>
      <ActiveFilters active={images()} onClear={() => setImages("")}>
        <Show when={images()}>
          {(i) => <FilterChip label={IMAGES[i() as Images]} onRemove={() => setImages("")} />}
        </Show>
      </ActiveFilters>
      <Show
        when={shown().length}
        fallback={
          <Empty>
            {q().trim() || images()
              ? "No people match."
              : "No people yet. Add one, then use them in the composer."}
          </Empty>
        }
      >
        <Heading>{count(shown().length, "Person", "People")}</Heading>
        <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          <For each={shown()}>
            {(p) => {
              const refs = () => dataOf(p).referenceIds ?? [];
              return (
                <div class="relative overflow-hidden rounded-lg bg-surface">
                  <Show
                    when={refs()[0]}
                    fallback={
                      <span class="grid aspect-square place-items-center bg-default text-muted">
                        <Icon of={User} class="size-8" />
                      </span>
                    }
                  >
                    {(cover) => (
                      <button
                        class="block w-full"
                        aria-label={`Preview ${p.name}`}
                        onClick={() => setPreview(p)}
                      >
                        <img
                          src={thumbUrl({ id: cover() })}
                          alt=""
                          loading="lazy"
                          class="aspect-square w-full object-cover object-top"
                        />
                      </button>
                    )}
                  </Show>
                  <button class="block w-full text-left" onClick={() => openEditor({ entry: p })}>
                    <span class="block space-y-0.5 p-3">
                      <span class="block truncate text-base md:text-sm">{p.name}</span>
                      <span class="block truncate text-xs text-muted">
                        {p.description || "No description"}
                      </span>
                      <span class="block text-xs text-muted">
                        {count(refs().length, "image")}
                        {missing(refs().length)
                          ? ` · ${missing(refs().length)} more would help`
                          : ""}
                      </span>
                    </span>
                  </button>
                  <Menu
                    label={`${p.name} Actions`}
                    trigger={(t) => (
                      <button
                        {...t}
                        aria-label={`More for ${p.name}`}
                        class="absolute top-2 right-2 grid size-9 place-items-center rounded-full bg-scrim text-white"
                      >
                        <Icon of={Ellipsis} />
                      </button>
                    )}
                    items={menu(p)}
                  />
                </div>
              );
            }}
          </For>
        </div>
      </Show>
      <Modal
        open={!!preview()}
        onOpenChange={(o) => !o && setPreview(undefined)}
        title={preview()?.name ?? ""}
        class="w-[min(40rem,calc(100vw-2rem))]"
      >
        <div class="max-h-[70vh] space-y-3 overflow-y-auto px-6 pb-6">
          <For each={dataOf(preview() ?? { data: {} }).referenceIds}>
            {(id) => (
              <img
                src={displayUrl({ id })}
                alt=""
                loading="lazy"
                class="w-full rounded-md object-contain"
              />
            )}
          </For>
        </div>
      </Modal>
    </>
  );
}
