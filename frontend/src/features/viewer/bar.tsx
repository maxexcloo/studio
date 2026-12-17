import { Clapperboard, Ellipsis, GalleryHorizontal, Maximize2, Pencil, RefreshCw } from "lucide";
import { createEffect, createMemo, For, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { queueStatuses } from "../../data/core";
import { desktop } from "../../lib/viewport";
import { useQueueJobs } from "../../queries/jobs";
import { ActionButton, NamedAction } from "../../ui/action-bar";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { PREPARE_AFTER } from "../gallery/action-menus";
import { pickActions, type useItemActions } from "../gallery/actions";

type Actions = ReturnType<typeof useItemActions>;
const NAMED = [
  ["Animate", "animate", Clapperboard],
  ["Edit", "edit", Pencil],
  ["Recreate", "recreate", RefreshCw],
  ["Upscale", "upscale", Maximize2],
] as const;
// Phones keep these beside the create menus; desktop shows every action but Title & Notes, which the
// header offers beside Details.
const PHONE_BAR = ["dislike", "like"];

/**
 * The viewer's one bar: the create menus (Animate, Edit, Recreate, Upscale), named where the bar has
 * room, then the item's other actions as icons in their shared order. Phones keep Animate, Edit,
 * Recreate, Like and Dislike and fold the rest into ⋯. Each create menu's trigger carries
 * `data-menu`, so keys can open it.
 */
export function ViewerBar(props: {
  item: StoreMedia;
  actions: Actions;
  onStar: () => void;
  /** A phone's Thumbnails, which leads its ⋯ where the strip is offered. */
  strip?: { on: boolean; toggle: () => void };
}) {
  const modes = {
    animate: "motion",
    edit: "edit",
    recreate: "recreate",
  } as const;
  // The menus' suggestions are asked for once the item has shown for a moment, and again as a
  // menu is about to open.
  createEffect(
    () => props.item,
    (m) => {
      const t = setTimeout(() => props.actions.prepare(m), PREPARE_AFTER);
      return () => clearTimeout(t);
    },
  );
  const want = (key: (typeof NAMED)[number][1]) =>
    key !== "upscale" && props.actions.want(modes[key], props.item);
  // Audio has none of them.
  const creates = () =>
    (desktop() ? NAMED : NAMED.slice(0, 3)).filter(([, key]) => all().some((a) => a.id === key));
  const named = () => (
    <For each={creates()}>
      {([label, key, icon]) => (
        <span
          class="contents"
          onPointerOver={() => want(key)}
          onFocusIn={() => want(key)}
          onClick={() => want(key)}
        >
          <Menu
            label={label}
            placement="top-start"
            items={props.actions.menus[key](props.item)}
            trigger={(p) => (
              <NamedAction {...p} data-menu={key} label={label} icon={<Icon of={icon} />} menu />
            )}
          />
        </span>
      )}
    </For>
  );
  const all = () => props.actions.all(props.item);
  const shown = (end: boolean) =>
    all()
      .filter((a) =>
        desktop()
          ? a.group !== "create" && a.id !== "rename" && (a.group === "end") === end
          : !end && PHONE_BAR.includes(a.id),
      )
      .map((a) => a.id);
  const main = createMemo(() => shown(false)),
    end = createMemo(() => shown(true));
  // A phone's ⋯: Thumbnails, then what its bar leaves out, in their groups.
  const more = (): MenuItem[] => {
    const kept = ["animate", "edit", "recreate", ...PHONE_BAR];
    const rest = all().filter((a) => !kept.includes(a.id));
    const strip = props.strip;
    return [
      ...(strip
        ? [
            {
              label: "Thumbnails",
              icon: <Icon of={GalleryHorizontal} />,
              checked: strip.on,
              onSelect: strip.toggle,
            },
          ]
        : []),
      ...pickActions(
        rest,
        rest.map((a) => a.id),
      ),
    ];
  };
  // Verdicts wait while a new version of this result is made.
  const queue = useQueueJobs((list) =>
    list.some((j) => j.parentId === props.item.id && queueStatuses.slice(0, 3).includes(j.status)),
  );
  const making = () => queue.isSuccess && queue.data;
  // Each action keeps its button while its rows and state change, so an open menu stays open.
  const byId = createMemo(() => new Map(all().map((a) => [a.id, a])));
  const action = (id: string) => {
    const a = () => byId().get(id)!;
    // A toolbar button names its action without the … a menu row takes.
    const label = () => a().label.replace(/…$/, "");
    const verdict = id === "like" ? "star" : id === "dislike" ? "hide" : undefined;
    const given = () => !!verdict && props.item.verdict === verdict;
    return (
      <Show
        when={"items" in a()}
        fallback={
          <ActionButton
            label={label()}
            on={verdict ? given() : undefined}
            disabled={a().disabled || (!!verdict && making())}
            title={verdict && making() ? "Waiting for the new version" : undefined}
            onClick={() => (id === "like" ? props.onStar() : a().onSelect?.())}
          >
            <Show when={given()} fallback={a().icon}>
              <Show
                when={verdict === "star"}
                fallback={<Icon of={DISLIKE} class="pop fill-danger text-danger" />}
              >
                <Icon of={LIKE} class="pop fill-star text-star" />
              </Show>
            </Show>
          </ActionButton>
        }
      >
        <Menu
          label={label()}
          placement="top-end"
          items={a().items!}
          trigger={(p) => (
            <ActionButton {...p} label={label()}>
              {a().icon}
            </ActionButton>
          )}
        />
      </Show>
    );
  };
  // The create menus, the rest, then Report and Delete, a step apart; buttons within each sit at the
  // bar's gap.
  return (
    <div role="toolbar" class="flex flex-wrap items-center justify-center gap-2">
      <Show when={creates().length}>
        <div class="flex flex-wrap items-center justify-center gap-0.5">{named()}</div>
      </Show>
      <div class="flex flex-wrap items-center justify-center gap-0.5">
        <For each={main()}>{(id) => action(id)}</For>
        <Show when={!desktop()}>
          <Menu
            label="More"
            placement="top-end"
            items={more()}
            trigger={(p) => (
              <ActionButton {...p} label="More">
                <Icon of={Ellipsis} />
              </ActionButton>
            )}
          />
        </Show>
      </div>
      <Show when={end().length}>
        <div class="flex flex-wrap items-center justify-center gap-0.5">
          <For each={end()}>{(id) => action(id)}</For>
        </div>
      </Show>
    </div>
  );
}
