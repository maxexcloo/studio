import type { JSX } from "@solidjs/web";
import { Clapperboard, GitBranch, Maximize2, Pencil, RefreshCw } from "lucide";
import { Show } from "solid-js";

import type { StoreMedia } from "../../../api/types.gen";
import { useOpenViewer } from "../../../app/viewer/viewer-link";
import { desktop } from "../../../lib/screen/viewport";
import { cachedMedia } from "../../../queries/media/media";
import { Button } from "../../../ui/buttons/button";
import { Icon, LIKE } from "../../../ui/marks/icon";
import { Menu, type MenuItem, MoreButton } from "../../../ui/menus/menu";
import type { useItemActions } from "../../items/menus/actions";
import { animateDefault, animateItems } from "../../items/menus/selection-menus";
import type { Mode } from "../../items/runs/suggestions";
import { showVersions } from "../../viewer/bars/strip";
import type { menuOpen } from "./menu-open";
import { useShownItem } from "./queries";

type Actions = ReturnType<typeof useItemActions>;
type Watch = ReturnType<typeof menuOpen>[1];
/** The actions the row shows; the rest, but Chat About This, are under More. */
const SHOWN = new Set(["animate", "edit", "recreate", "upscale", "chat"]);

/**
 * `items` but those `drop` matches, each dropped row's divider passing to the row after it so its
 * group still starts after one. Copies keep a row's `items` getter, so submenus build as they open.
 */
export function without<T extends MenuItem>(items: T[], drop: (item: T) => boolean): T[] {
  const out: T[] = [];
  let carry = false;
  for (const item of items) {
    if (drop(item)) {
      carry ||= !!item.divider;
      continue;
    }
    out.push(
      carry
        ? Object.defineProperties({} as T, {
            ...Object.getOwnPropertyDescriptors(item),
            divider: { value: true, enumerable: true },
          })
        : item,
    );
    carry = false;
  }
  return out;
}

/** A compact action: its name on desktop, as `NamedAction` in a bar, and its icon on phones. */
export function Act(props: {
  label: string;
  icon: JSX.Element;
  menu?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  trigger?: object;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      label={desktop() ? undefined : props.label}
      menu={props.menu && desktop()}
      disabled={props.disabled}
      tone="muted"
      {...(props.trigger ?? { onClick: props.onClick })}
    >
      <Show when={desktop()} fallback={props.icon}>
        {props.label}
      </Show>
    </Button>
  );
}

/** A named action's menu, which asks for its suggestions as it is about to open. */
function ActMenu(props: {
  label: string;
  icon: JSX.Element;
  items: MenuItem[] | (() => MenuItem[]);
  want?: () => void;
  watch: Watch;
}) {
  const want = () => props.want?.();
  return (
    <span class="contents" onPointerOver={want} onFocusIn={want} onClick={want}>
      <Menu
        label={props.label}
        placement="bottom-start"
        items={props.items}
        trigger={(t) => <Act trigger={props.watch(t)} label={props.label} icon={props.icon} menu />}
      />
    </span>
  );
}

/**
 * A result card's visible actions for one of its results: the viewer's Animate (a clip's Extend),
 * Edit, Recreate and Upscale menus, Versions for an edit, then everything else under More.
 */
export function CardActions(props: {
  id: number;
  actions: Actions;
  /** What the menus' triggers pass through, to tell the card one is open. */
  watch: Watch;
  ready?: boolean;
  /** Every result on the card, which Animate All and Animate Liked run on together. */
  all: () => number[];
}) {
  const item = useShownItem(
    () => props.id,
    () => !!cachedMedia(props.id) || props.ready !== false,
  );
  return (
    <Show when={item.isSuccess && item.data}>
      {(m) => <Row m={m()} actions={props.actions} all={props.all} watch={props.watch} />}
    </Show>
  );
}

function Row(props: { m: StoreMedia; actions: Actions; all: () => number[]; watch: Watch }) {
  const menus = () => props.actions.menus;
  const want = (mode: Mode) => () => props.actions.want(mode, props.m);
  // With several images on the card, Animate also runs on all of them, or on those liked.
  const animate = (): MenuItem[] => {
    const images = props
      .all()
      .map(cachedMedia)
      .filter((m): m is StoreMedia => m?.kind === "image");
    const liked = images.filter((m) => m.verdict === "star");
    const batch = (
      label: string,
      icon: JSX.Element,
      picked: StoreMedia[],
      divider?: boolean,
    ): MenuItem => {
      const sel = { picked, actions: props.actions, done: () => {} };
      return {
        label,
        icon,
        divider,
        hint: picked.length ? String(picked.length) : undefined,
        disabled: !picked.length,
        ...animateDefault(sel),
        items: picked.length ? animateItems(sel) : [],
      };
    };
    return [
      ...menus().animate(props.m),
      ...(images.length > 1
        ? [
            batch("Animate All", <Icon of={Clapperboard} />, images, true),
            batch("Animate Liked", <Icon of={LIKE} />, liked),
          ]
        : []),
    ];
  };
  const openViewer = useOpenViewer();
  return (
    <div role="toolbar" aria-label="Result Actions" class="-ml-2 flex flex-wrap items-center">
      {/* Animate continues a clip, so a clip's is Extend. */}
      <Show when={props.m.kind !== "audio"}>
        <ActMenu
          label={props.m.kind === "video" ? "Extend" : "Animate"}
          icon={<Icon of={Clapperboard} />}
          items={animate}
          want={want("motion")}
          watch={props.watch}
        />
      </Show>
      <Show when={props.m.kind !== "audio"}>
        <ActMenu
          label="Edit"
          icon={<Icon of={Pencil} />}
          items={() => menus().edit(props.m)}
          want={want("edit")}
          watch={props.watch}
        />
      </Show>
      <ActMenu
        label="Recreate"
        icon={<Icon of={RefreshCw} />}
        items={() => menus().recreate(props.m)}
        want={want("recreate")}
        watch={props.watch}
      />
      <Show when={menus().upscale.available(props.m)}>
        <ActMenu
          label="Upscale"
          icon={<Icon of={Maximize2} />}
          items={() => menus().upscale(props.m)}
          watch={props.watch}
        />
      </Show>
      {/* An edit has earlier versions, which the viewer steps through. */}
      <Show when={props.m.parentId}>
        <Act
          label="Versions"
          icon={<Icon of={GitBranch} />}
          onClick={() => {
            showVersions();
            openViewer(props.m);
          }}
        />
      </Show>
      <Menu
        label="More"
        placement="bottom-start"
        items={() =>
          without(props.actions.all(props.m), (a) => SHOWN.has(a.id)).map((a, i) =>
            i
              ? a
              : Object.defineProperties({} as typeof a, {
                  ...Object.getOwnPropertyDescriptors(a),
                  divider: { value: false, enumerable: true },
                }),
          )
        }
        trigger={(t) => <MoreButton {...props.watch(t)} size="sm" tone="muted" />}
      />
    </div>
  );
}
