import { useNavigate } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import {
  Clapperboard,
  Ellipsis,
  GitBranch,
  IterationCw,
  Maximize2,
  Shuffle,
  Sparkles,
  Pencil,
} from "lucide";
import { Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { desktop } from "../../lib/viewport";
import { cachedMedia, useShownItem } from "../../queries/media";
import { Button } from "../../ui/button";
import { ContextMenu } from "../../ui/context-menu";
import { Icon, LIKE } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { ABOUT } from "../gallery/about";
import type { useItemActions } from "../gallery/actions";
import { animateItems } from "../gallery/selection-menus";
import type { Mode } from "../gallery/suggestions";
import { newTrail } from "../iterate/trail";
import { useOpenViewer } from "../viewer/link";
import { showVersions } from "../viewer/strip";

type Actions = ReturnType<typeof useItemActions>;
/** The actions the row shows; the rest, but Chat About This, are under More. */
const SHOWN = new Set(["animate", "edit", "upscale", "chat"]);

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
      class="text-muted"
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
}) {
  const want = () => props.want?.();
  return (
    <span class="contents" onPointerOver={want} onFocusIn={want} onClick={want}>
      <Menu
        label={props.label}
        placement="bottom-start"
        items={props.items}
        trigger={(t) => <Act trigger={t} label={props.label} icon={props.icon} menu />}
      />
    </span>
  );
}

/**
 * A result card's visible actions for one of its results: More Like This and Run Again (the run as
 * it was with a new seed: its prompt, settings, model and count), then the gallery's Edit, Animate
 * and Upscale menus, Versions for an edit, then everything else under More.
 */
export function CardActions(props: {
  id: number;
  actions: Actions;
  ready?: boolean;
  /** Every result on the card, which Animate All and Animate Liked run on together. */
  all: () => number[];
  /** What follows More on the same row, such as a call's Details. */
  end?: JSX.Element;
}) {
  const item = useShownItem(
    () => props.id,
    () => !!cachedMedia(props.id) || props.ready !== false,
  );
  return (
    <Show when={item.isSuccess && item.data}>
      {(m) => <Row m={m()} actions={props.actions} all={props.all} end={props.end} />}
    </Show>
  );
}

/**
 * An action that runs at once, or a menu of models when the item's own model is gone. One that both
 * runs and has choices runs on a tap, and offers them on a hold or right-click, as Dream's Upscale.
 */
function Rerun(props: { row: MenuItem }) {
  return (
    <Show
      when={!props.row.disabled && props.row.items}
      fallback={
        <Act
          label={props.row.label}
          icon={props.row.icon}
          disabled={props.row.disabled}
          onClick={() => props.row.onSelect?.()}
        />
      }
    >
      {(items) => (
        <Show
          when={props.row.onSelect}
          fallback={<ActMenu label={props.row.label} icon={props.row.icon} items={items} />}
        >
          <ContextMenu items={items} class="contents">
            <Act
              label={props.row.label}
              icon={props.row.icon}
              onClick={() => props.row.onSelect?.()}
            />
          </ContextMenu>
        </Show>
      )}
    </Show>
  );
}

function Row(props: { m: StoreMedia; actions: Actions; all: () => number[]; end?: JSX.Element }) {
  const menus = () => props.actions.menus;
  const pick = (items: MenuItem[], label: string) => items.find((i) => i.label === label);
  const more = () => pick(menus().discover(props.m), "More Like This");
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
    ): MenuItem => ({
      label,
      icon,
      divider,
      hint: picked.length ? String(picked.length) : undefined,
      disabled: !picked.length,
      items: picked.length ? animateItems({ picked, actions: props.actions, keep: () => {} }) : [],
    });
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
  const navigate = useNavigate();
  // A picture starts a new Iterate trail, so the next typed change builds on it.
  const iterate = (): MenuItem[] =>
    props.m.kind === "image"
      ? [
          {
            label: "Continue in Iterate",
            description: ABOUT.iterate,
            icon: <Icon of={IterationCw} />,
            onSelect: () => {
              newTrail(props.m.id);
              navigate("/iterate");
            },
          },
        ]
      : [];
  return (
    <div role="toolbar" aria-label="Result Actions" class="-ml-2 flex flex-wrap items-center">
      <Rerun
        row={more() ?? { label: "More Like This", icon: <Icon of={Sparkles} />, disabled: true }}
      />
      <Rerun
        row={props.actions.rerun(
          props.m,
          { label: "Run Again", icon: <Icon of={Shuffle} />, disabled: !props.m.prompt },
          (model) => props.actions.again(props.m, { count: props.m.settings.count ?? 1 }, model),
        )}
      />
      <Show when={props.m.kind === "image"}>
        <ActMenu
          label="Animate"
          icon={<Icon of={Clapperboard} />}
          items={animate}
          want={want("motion")}
        />
      </Show>
      <ActMenu
        label="Edit"
        icon={<Icon of={Pencil} />}
        items={() => menus().edit(props.m)}
        want={want("edit")}
      />
      <ActMenu
        label="Upscale"
        icon={<Icon of={Maximize2} />}
        items={() => menus().upscale(props.m)}
      />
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
        items={() => [
          ...iterate(),
          ...without(props.actions.all(props.m), (a) => SHOWN.has(a.id)).map((a, i) =>
            i || iterate().length
              ? a
              : Object.defineProperties({} as typeof a, {
                  ...Object.getOwnPropertyDescriptors(a),
                  divider: { value: false, enumerable: true },
                }),
          ),
        ]}
        trigger={(t) => (
          <Button {...t} variant="ghost" size="sm" label="More" class="text-muted">
            <Icon of={Ellipsis} />
          </Button>
        )}
      />
      {props.end}
    </div>
  );
}
