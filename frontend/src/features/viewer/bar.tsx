import { Clapperboard, Ellipsis, Maximize2, Pencil, RefreshCw } from "lucide";
import { createEffect, createMemo, For, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { SHORTCUTS } from "../../lib/shortcuts";
import { ActionButton, NamedAction } from "../../ui/action-bar";
import { Spinner } from "../../ui/empty";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import { buttonLabel, Menu, type MenuItem } from "../../ui/menu";
import { PREPARE_AFTER } from "../gallery/action-menus";
import { divide, type useItemActions } from "../gallery/actions";
import { writingLabel } from "../gallery/item-jobs";

type Actions = ReturnType<typeof useItemActions>;
// Each create menu with its suggestions' mode; Upscale has none.
const NAMED = [
  ["Animate", "animate", Clapperboard, "motion"],
  ["Edit", "edit", Pencil, "edit"],
  ["Recreate", "recreate", RefreshCw, "recreate"],
  ["Upscale", "upscale", Maximize2, undefined],
] as const;
/** The keys that press the bar's actions, which their tooltips name; a menu a key doesn't open shows none. */
const KEYS: Record<string, string> = {
  accept: SHORTCUTS.Viewer.accept.keys,
  dislike: SHORTCUTS.Viewer.dislike.keys,
  like: SHORTCUTS.Viewer.like.keys,
};
// These stay beside the create menus; ⋯ holds the rest by name. Accept takes Dislike's place,
// so a phone's bar keeps to one row.
const BAR = ["accept", "dislike", "like"];

/**
 * The viewer's one bar: the create menus (Animate, Edit, Recreate, Upscale), named where the bar has
 * room, then Like and Dislike (or Accept, where the item has it) and the rest, by name and in their shared groups, in ⋯, on every
 * device. Each create menu's trigger carries
 * `data-menu`, so keys can open it.
 */
export function ViewerBar(props: { item: StoreMedia; actions: Actions; onStar: () => void }) {
  // The menus' suggestions are asked for once the item has shown for a moment, and again as a
  // menu is about to open.
  createEffect(
    () => props.item,
    (m) => {
      const t = setTimeout(() => props.actions.prepare(m), PREPARE_AFTER);
      return () => clearTimeout(t);
    },
  );
  const writing = (key: string) => writingLabel(key, props.item.id);
  // Audio has none of them.
  const creates = () => NAMED.filter(([, key]) => all().some((a) => a.id === key));
  const named = () => (
    <For each={creates()}>
      {([label, key, icon, mode]) => (
        <span
          class="contents"
          onPointerOver={() => mode && props.actions.want(mode, props.item)}
          onFocusIn={() => mode && props.actions.want(mode, props.item)}
          onClick={() => mode && props.actions.want(mode, props.item)}
        >
          <Menu
            label={label}
            placement="top-start"
            items={props.actions.menus[key](props.item)}
            trigger={(p) => (
              <NamedAction
                {...p}
                data-menu={key}
                label={writing(key) ?? label}
                keys={KEYS[key]}
                icon={writing(key) ? <Spinner /> : <Icon of={icon} />}
                menu
              />
            )}
          />
        </span>
      )}
    </For>
  );
  const all = createMemo(() => props.actions.all(props.item));
  const main = createMemo(() => {
    const ids = all()
      .filter((a) => BAR.includes(a.id))
      .map((a) => a.id);
    return ids.includes("accept") ? ids.filter((id) => id !== "dislike") : ids;
  });
  // ⋯: what the bar leaves out, in their groups.
  const more = (): MenuItem[] => {
    const kept = [...creates().map(([, key]) => key as string), ...main()];
    return divide(all().filter((a) => !kept.includes(a.id)));
  };
  // Each action keeps its button while its rows and state change, so an open menu stays open.
  const byId = createMemo(() => new Map(all().map((a) => [a.id, a])));
  const action = (id: string) => {
    const a = () => byId().get(id)!;
    // A toolbar button names its action without the … a menu row takes.
    const label = () => buttonLabel(a().label);
    const verdict = id === "like" ? "star" : id === "dislike" ? "hide" : undefined;
    const given = () => !!verdict && props.item.verdict === verdict;
    return (
      <Show
        when={"items" in a()}
        fallback={
          <ActionButton
            label={label()}
            keys={KEYS[id]}
            on={verdict ? given() : undefined}
            disabled={a().disabled}
            title={verdict && a().disabled ? "Waiting for the new version" : undefined}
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
            <ActionButton {...p} label={label()} keys={KEYS[id]}>
              {a().icon}
            </ActionButton>
          )}
          lone={(item) => (
            <ActionButton
              label={buttonLabel(item.label)}
              keys={KEYS[id]}
              disabled={item.disabled}
              onClick={() => item.onSelect?.()}
            >
              {item.icon}
            </ActionButton>
          )}
        />
      </Show>
    );
  };
  // The create menus, then the rest, a step apart; buttons within each sit at the bar's gap.
  return (
    <div role="toolbar" class="flex flex-wrap items-center justify-center gap-2">
      <Show when={creates().length}>
        <div class="flex flex-wrap items-center justify-center gap-0.5">{named()}</div>
      </Show>
      <div class="flex flex-wrap items-center justify-center gap-0.5">
        <For each={main()}>{(id) => action(id)}</For>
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
      </div>
    </div>
  );
}
