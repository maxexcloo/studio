import { useNavigate, useSearchParams } from "@solidjs/router";
import {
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
import { openCharacter } from "../../app/openers/characters";
import { useAskChat } from "../../app/openers/handover";
import { openNewProject, plainDraft } from "../../app/openers/new-project";
import { setDrafting } from "../../app/openers/storyboard-draft";
import { kept } from "../../lib/history/entry";
import { matches } from "../../lib/lists/search";
import { byName } from "../../lib/lists/sort";
import { persisted } from "../../lib/saved/persisted";
import { count } from "../../lib/values/format";
import { hasPlugin, useMe } from "../../queries/account/settings";
import { useCharacters } from "../../queries/media/characters";
import { Toolbar } from "../../ui/bars/toolbar";
import { Button } from "../../ui/buttons/button";
import { Confirm } from "../../ui/dialogs/confirm";
import { Empty } from "../../ui/marks/empty";
import { Icon } from "../../ui/marks/icon";
import { Menu, MoreButton } from "../../ui/menus/menu";
import { SortMenu, type SortChoice } from "../../ui/menus/sort-menu";
import { toast } from "../../ui/notices/toast";
import { composeWith } from "../composer/characters/reference-characters";
import { picturesOf } from "../composer/draft/character-prompt";
import { ABOUT } from "../items/menus/about";
import { showCharacter } from "../items/send/show-results";
import { useDeleteCharacter } from "./queries";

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
    <>
      <Toolbar
        q={q()}
        onQ={setQ}
        noun="Characters"
        count={shown().length ? count(shown().length, "Character") : undefined}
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
    </>
  );
}

function CharacterCard(props: { character: StoreCharacter; onEdit: () => void }) {
  const me = useMe();
  const remove = useDeleteCharacter();
  const navigate = useNavigate();
  const askChat = useAskChat();
  const [confirming, setConfirming] = createSignal(false);
  const c = () => props.character;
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
        <h3 class="truncate text-base font-medium">
          <button
            type="button"
            onClick={() => props.onEdit()}
            class="inline-block max-w-full cursor-pointer truncate rounded-sm text-left align-top hover:underline focus-visible:status-focused pointer-coarse:leading-11"
          >
            {c().name}
          </button>
        </h3>
        <p class="line-clamp-2 text-sm wrap-break-word text-muted">{c().appearance}</p>
      </div>
      <Menu
        label={`${c().name} Actions`}
        trigger={(t) => <MoreButton {...t} for={c().name} />}
        items={() => [
          { label: "Edit", icon: <Icon of={Pencil} />, onSelect: props.onEdit },
          ...(hasPlugin(me, "dream")
            ? [
                {
                  label: "New Project…",
                  icon: <Icon of={Plus} />,
                  onSelect: () =>
                    openNewProject({
                      draft: { ...plainDraft(), cast: { characters: [c().id] } },
                      onCreated: (p) =>
                        void toast.success(`Created ${p.name}`, {
                          action: {
                            label: "Open",
                            onClick: () => navigate(`/dream-settings/projects?project=${p.id}`),
                          },
                        }),
                    }),
                },
              ]
            : []),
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
          {
            label: "Use in Composer",
            description: ABOUT.inComposer,
            icon: <Icon of={WandSparkles} />,
            onSelect: () => {
              composeWith(c());
              navigate("/create");
            },
          },
          ...(hasPlugin(me, "chat")
            ? [
                {
                  label: "Chat About This",
                  icon: <Icon of={MessageSquare} />,
                  divider: true,
                  onSelect: () => {
                    const character = c();
                    askChat({
                      text: "",
                      placeholder: `What would you like to make with ${character.name}?`,
                      images: [],
                      characters: [character.id],
                    });
                  },
                },
              ]
            : []),
          {
            label: "Show in Gallery",
            icon: <Icon of={Images} />,
            divider: !hasPlugin(me, "chat"),
            onSelect: () => void showCharacter(navigate, c().id),
          },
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
