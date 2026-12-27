import { useNavigate, useSearchParams } from "@solidjs/router";
import {
  Drama,
  Images,
  ListVideo,
  MessageSquare,
  Pencil,
  Plus,
  Trash2,
  UserRound,
  WandSparkles,
} from "lucide";
import { createMemo, createSignal, For, Show, untrack } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { StoreCharacter } from "../../api/types.gen";
import { kept } from "../../lib/entry";
import { setHandover } from "../../lib/handover";
import { persisted } from "../../lib/persisted";
import { matches } from "../../lib/search";
import { byName } from "../../lib/sort";
import { useCharacters, useDeleteCharacter } from "../../queries/characters";
import { ready } from "../../queries/client";
import { hasPlugin, useMe } from "../../queries/settings";
import { useSaveTaste, useTaste } from "../../queries/taste";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu, MoreButton } from "../../ui/menu";
import { SortMenu, type SortChoice } from "../../ui/sort-menu";
import { Toolbar } from "../../ui/toolbar";
import { picturesOf } from "../composer/character-prompt";
import { composeWith } from "../composer/reference-characters";
import { ABOUT } from "../gallery/about";
import { setDrafting } from "../storyboard/open";
import { openCharacter } from "./open";

type Sort = "name" | "created";
const SORTS: SortChoice<Sort>[][] = [
  [{ value: "name", label: "Name" }],
  [{ value: "created", label: "Created", order: ["Newest First", "Oldest First"] }],
];
const [sorting, setSorting] = persisted("characters-sort", {
  by: "name" as Sort,
  descending: false,
});

/** The account's saved characters, which the composer's Characters chip adds. */
export function Characters() {
  const characters = useCharacters();
  // A character a chat saved opens here on them.
  const [search] = useSearchParams<{ q?: string }>();
  const [q, setQ] = kept("characters:q", untrack(() => search.q) ?? "");
  const all = () => characters.data ?? [];
  const order = (by: Sort, sign: number) => (a: StoreCharacter, b: StoreCharacter) =>
    sign * (by === "created" ? b.id - a.id : byName(a, b));
  const shown = createMemo(() =>
    all()
      .filter((c) => matches(`${c.name} ${c.appearance}`, q()))
      .sort(order(sorting.by, sorting.descending ? -1 : 1)),
  );
  return (
    <div class="flex w-full flex-1 flex-col space-y-3 pb-8">
      <Toolbar
        q={q()}
        onQ={setQ}
        noun="Characters"
        sort={
          <SortMenu
            groups={SORTS}
            value={sorting.by}
            onChange={(by) => setSorting({ by })}
            descending={sorting.descending}
            onDescending={(descending) => setSorting({ descending })}
            fallback="name"
          />
        }
        primary={
          <Button variant="secondary" onClick={() => openCharacter()}>
            <Icon of={Plus} />
            New Character
          </Button>
        }
      />
      <Show
        when={shown().length}
        fallback={<Empty>{all().length ? "No Matches" : "No Characters"}</Empty>}
      >
        <div class="grid gap-3 md:grid-cols-2">
          <For each={shown()} keyed={(c) => c.id}>
            {(c) => (
              <CharacterCard character={c()} onEdit={() => openCharacter({ character: c() })} />
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

function CharacterCard(props: { character: StoreCharacter; onEdit: () => void }) {
  const me = useMe();
  const remove = useDeleteCharacter();
  const navigate = useNavigate();
  const taste = useTaste(),
    saveTaste = useSaveTaste();
  const dreams = () => ready(taste)?.preferences.characters ?? [];
  const inDreams = () => dreams().includes(c().id);
  const [confirming, setConfirming] = createSignal(false);
  const c = () => props.character;
  const pictured = () => !!picturesOf(c()).length;
  return (
    <article class="flex gap-3 rounded-lg bg-(--card-surface) p-4">
      <button
        type="button"
        aria-label={`Edit ${c().name}`}
        onClick={() => props.onEdit()}
        class="grid size-16 shrink-0 cursor-pointer place-items-center overflow-hidden rounded-md bg-default text-muted"
      >
        <Show when={picturesOf(c())[0]} fallback={<Icon of={UserRound} class="size-6" />}>
          {(id) => <img src={thumbUrl({ id: id() })} alt="" class="size-full object-cover" />}
        </Show>
      </button>
      <div class="min-w-0 flex-1">
        <h3 class="truncate text-base font-medium">{c().name}</h3>
        <p class="line-clamp-2 text-sm wrap-break-word text-muted">{c().appearance}</p>
        <Show when={!pictured()}>
          <p class="text-xs text-muted">No Pictures</p>
        </Show>
      </div>
      <Menu
        label={`${c().name} Actions`}
        trigger={(t) => <MoreButton {...t} for={c().name} />}
        items={() => [
          { label: "Edit", icon: <Icon of={Pencil} />, onSelect: props.onEdit },
          ...(pictured()
            ? []
            : [
                {
                  label: "Make Pictures",
                  description: "Keeps their face and build alike.",
                  icon: <Icon of={Images} />,
                  onSelect: () => openCharacter({ character: c(), step: "pictures" }),
                },
              ]),
          {
            label: "Use in Composer",
            description: ABOUT.inComposer,
            icon: <Icon of={WandSparkles} />,
            onSelect: () => {
              composeWith(c());
              navigate("/create");
            },
          },
          ...(hasPlugin(me, "storyboard")
            ? [
                {
                  label: "New Storyboard…",
                  icon: <Icon of={ListVideo} />,
                  onSelect: () => {
                    setDrafting({ characters: [c().id] });
                    navigate("/storyboard");
                  },
                },
              ]
            : []),
          ...(ready(taste) && hasPlugin(me, "dream")
            ? [
                {
                  label: inDreams() ? "Remove From Dream Characters" : "Add to Dream Characters",
                  description: inDreams() ? undefined : "Dream draws its people from them.",
                  icon: <Icon of={Drama} />,
                  onSelect: () =>
                    saveTaste.mutate({
                      characters: inDreams()
                        ? dreams().filter((id) => id !== c().id)
                        : [...dreams(), c().id],
                    }),
                },
              ]
            : []),
          ...(hasPlugin(me, "chat")
            ? [
                {
                  label: "Chat About This",
                  icon: <Icon of={MessageSquare} />,
                  divider: true,
                  onSelect: () => {
                    const character = c();
                    setHandover({
                      text: "",
                      placeholder: `What would you like to make with ${character.name}?`,
                      images: [],
                      characters: [character.id],
                    });
                    navigate("/chat");
                  },
                },
              ]
            : []),
          {
            label: "Delete",
            icon: <Icon of={Trash2} />,
            danger: true,
            divider: true,
            onSelect: () => setConfirming(true),
          },
        ]}
      />
      <Confirm
        open={confirming()}
        onOpenChange={setConfirming}
        title={`Delete ${c().name}`}
        action="Delete"
        danger
        onConfirm={() => remove.mutate(c().id)}
      >
        Its pictures stay in your gallery.
      </Confirm>
    </article>
  );
}
