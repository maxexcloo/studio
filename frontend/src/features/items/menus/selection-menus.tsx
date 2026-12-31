import { useNavigate } from "@solidjs/router";
import { BookmarkX, FolderPlus, ListVideo, MessageSquare, Plus } from "lucide";
import { createSignal } from "solid-js";

import type {
  HttpapiCollectionMediaFormInput,
  StoreCollection,
  StoreMedia,
} from "../../../api/types.gen";
import { choices, type Kind } from "../../../app/gallery/gallery-state";
import { finished, selection } from "../../../app/gallery/selected";
import { chatAbout, useAskChat } from "../../../app/openers/handover";
import { byName } from "../../../lib/lists/sort";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { noop, reportError } from "../../../queries/client/client";
import {
  markHolding,
  useAddToCollection,
  useCollections,
  useCollectionsHolding,
  useRemoveFromCollection,
} from "../../../queries/media/collections";
import { useCompareMedia } from "../../../queries/plugins/compare";
import { askText, taken } from "../../../ui/dialogs/dialogs";
import { Icon } from "../../../ui/marks/icon";
import type { MenuItem } from "../../../ui/menus/menu";
import { type Batch, forSeveral, shared } from "../../../ui/menus/menu-items";
import { undoable } from "../../../ui/notices/undo";
import { JOIN_MOST, openJoin } from "../dialogs/dialogs";
import { ABOUT } from "./about";
import type { useItemActions } from "./actions";

/** The selected items, the item menus their rows come from, and what keeps those that failed selected. */
type Selected = {
  picked: StoreMedia[];
  actions: ReturnType<typeof useItemActions>;
  done: (failed?: number[]) => void;
};
const batch = (sel: Selected, items = sel.picked): Batch => ({ items, done: sel.done });

export const animateItems = (sel: Selected): MenuItem[] =>
  forSeveral(sel.actions.menus.animate(sel.picked[0]!), batch(sel));

/** What Animate's own label runs on several items at once, where the assistant can write their motion. */
export const animateDefault = (sel: Selected): Partial<MenuItem> => {
  const { animate } = sel.actions.menus;
  return sel.picked[0] && animate.canRunAll(sel.picked[0])
    ? {
        description: ABOUT.animateEach,
        split: true,
        onSelect: () => animate.runAll(batch(sel)),
      }
    : {};
};

/** Edit's rows, with Join Clips for as many clips as one video takes. */
export const editItems = (sel: Selected): MenuItem[] => {
  const joins =
    sel.picked[0]!.kind === "video" && sel.picked.length >= 2 && sel.picked.length <= JOIN_MOST;
  const join = shared({
    label: "Join Clips…",
    description: "Plays them as one new video.",
    icon: <Icon of={ListVideo} />,
    onSelect: () => {
      // The order they were chosen in, which the dialog can change.
      const chosen = [...selection("video")];
      openJoin(
        sel.picked.toSorted((a, b) => chosen.indexOf(a.id) - chosen.indexOf(b.id)),
        sel.done,
      );
    },
  });
  return forSeveral(sel.actions.menus.edit(sel.picked[0]!, joins ? [join] : []), batch(sel));
};

/** Upscale's models and sizes for the items an upscaler can grow, offering the sizes of the smallest. */
export function upscaleItems(sel: Selected): MenuItem[] {
  const growable = sel.picked.filter((m) => sel.actions.menus.upscale.grows(m));
  const [smallest] = growable.toSorted((a, b) => a.width * a.height - b.width * b.height);
  return smallest
    ? forSeveral(sel.actions.menus.upscale(smallest, growable), batch(sel, growable))
    : [];
}

/** Recreate's rows, read from an item with a prompt, as one without greys them. */
export const recreateItems = (sel: Selected): MenuItem[] =>
  forSeveral(
    sel.actions.menus.recreate(
      sel.picked.find((m) => m.prompt) ?? sel.picked[0]!,
      true,
      sel.picked,
    ),
    batch(sel),
  );

/** Compare, for 2 or more selected images, opening the comparison it makes. */
export function useCompareSelected() {
  const me = useMe(),
    compare = useCompareMedia(),
    navigate = useNavigate();
  return (sel: Selected): MenuItem | undefined =>
    hasPlugin(me, "compare") && sel.picked[0]?.kind === "image" && sel.picked.length >= 2
      ? {
          label: "Compare",
          onSelect: () =>
            void compare.mutate(sel.picked.map((m) => m.id)).then(({ id }) => {
              navigate(`/compare/${id}`);
            }, noop),
        }
      : undefined;
}

/** The most items a chat or project is handed at once. */
export const HANDED = 100;

/** Chat About These: opens a chat holding the items themselves, so "all of these" means them. */
export function useChatAboutThese() {
  const me = useMe(),
    askChat = useAskChat();
  return (kind: Kind, read: () => StoreMedia[] | Promise<StoreMedia[]>): MenuItem[] =>
    // Audio clips don't attach to chat.
    kind !== "audio" && hasPlugin(me, "chat")
      ? [
          {
            label: "Chat About These",
            icon: <Icon of={MessageSquare} />,
            onSelect: () =>
              void Promise.resolve(read()).then((items) => askChat(chatAbout(items)), reportError),
          },
        ]
      : [];
}

/**
 * Add to Collection, whose rows are the collections, with a box after those holding every item, then
 * a new one; given the selection's kind, Remove From Collection in a collection's view. Items chosen
 * by a query, or too many to ask about at once, show no boxes. `accept` runs before anything is added,
 * for an item Dream still holds, and answers whether it was accepted.
 */
export function useCollectionItems() {
  /** The items to tick by: up to the hundred one request takes. */
  const named = ({ ids }: HttpapiCollectionMediaFormInput) => (ids && ids.length <= 100 ? ids : []);
  const addTo = useAddToCollection(),
    removeFrom = useRemoveFromCollection(),
    collections = useCollections();
  // One hook serves a whole listing's menus, so it reads what the open one asks about.
  const [asked, setAsked] = createSignal<number[]>([], { ownedWrite: true });
  const holding = useCollectionsHolding(asked);
  const holds = (ids: number[], id: string) =>
    asked().join() === ids.join() && holding.isSuccess && !!holding.data?.includes(id);
  type Accept = () => Promise<boolean>;
  const put = async (form: Parameters<typeof addTo.mutate>[0], accept?: Accept) => {
    // A refusal has already been reported.
    if (accept && !(await accept())) throw new Error("Not accepted");
    return addTo.mutate(form);
  };
  const toggle = (c: StoreCollection, ids: number[], kind?: Kind, accept?: Accept): void => {
    const media = { ids };
    const on = holds(ids, c.id);
    const change = (add: boolean) => {
      markHolding(ids, c.id, add);
      const form = { collection: c.id, media };
      return add ? put(form, accept) : removeFrom.mutate(form);
    };
    const undoMark = () => markHolding(ids, c.id, on);
    if (!on) return void change(true).catch(undoMark);
    void change(false).then(() => {
      if (kind && choices(kind).view === `collection:${c.id}`) finished(kind, ids);
      undoable(`Removed from ${c.name}`, () => void change(true).catch(noop));
    }, undoMark);
  };
  const rows = (
    media: HttpapiCollectionMediaFormInput,
    kind?: Kind,
    accept?: Accept,
  ): MenuItem[] => [
    ...[...(collections.isSuccess ? (collections.data ?? []) : [])]
      .sort(byName)
      .map((c): MenuItem => {
        const ids = named(media);
        const add = (): void => void put({ collection: c.id, media }, accept).catch(noop);
        const press = (): void => (ids.length ? toggle(c, ids, kind, accept) : add());
        return {
          label: c.name,
          hint: String(c.count),
          ...(ids.length > 0 && { checked: holds(ids, c.id), toggle: true }),
          onSelect: press,
        };
      }),
    {
      divider: true,
      label: "New Collection…",
      icon: <Icon of={Plus} />,
      onSelect: () =>
        askText({
          title: "New Collection",
          label: "Name",
          action: "Create",
          refuse: taken(collections.data),
          run: (name) => void put({ name, media }, accept).catch(noop),
        }),
    },
    ...(kind && choices(kind).view.startsWith("collection:")
      ? [
          {
            divider: true,
            label: "Remove From Collection",
            icon: <Icon of={BookmarkX} />,
            danger: true,
            onSelect: () => {
              const collection = choices(kind).view.slice(11),
                removed = [...selection(kind)];
              void removeFrom
                .mutate({ collection, media })
                .then(() => {
                  finished(kind, removed);
                  // The collection's query no longer matches them, so Undo names them, a hundred a call.
                  undoable("Removed from collection", () => {
                    for (let i = 0; i < removed.length; i += 100)
                      void addTo
                        .mutate({ collection, media: { ids: removed.slice(i, i + 100) } })
                        .catch(noop);
                  });
                })
                .catch(noop);
            },
          },
        ]
      : []),
  ];
  return (media: HttpapiCollectionMediaFormInput, kind?: Kind, accept?: Accept): MenuItem => ({
    label: "Add to Collection",
    icon: <Icon of={FolderPlus} />,
    onOpen: () => setAsked(named(media)),
    get items() {
      return rows(media, kind, accept);
    },
  });
}
