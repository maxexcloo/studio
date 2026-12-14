import { Clapperboard, Ellipsis, FileText, Maximize2, RefreshCw, WandSparkles } from "lucide";
import { createMemo, For, onCleanup, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { queueStatuses } from "../../data/core";
import { desktop } from "../../lib/viewport";
import { useQueueJobs } from "../../queries/jobs";
import { ActionBar, ActionButton, NamedAction } from "../../ui/action-bar";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { pickActions, type useItemActions } from "../gallery/actions";
import { setRaise } from "./layout";

type Actions = ReturnType<typeof useItemActions>;
const NAMED = [
  ["Animate", "animate", Clapperboard],
  ["Edit", "edit", WandSparkles],
  ["Recreate", "recreate", RefreshCw],
  ["Upscale", "upscale", Maximize2],
] as const;
// Phones keep these beside the create menus; desktop shows every action but Title & Notes, which
// Details edits.
const PHONE_BAR = ["dislike", "like"];
const RECORD = ["chat", "rename", "delete"];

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
  prompting: boolean;
  onPrompt: () => void;
}) {
  const modes = {
    animate: "motion",
    edit: "edit",
    recreate: "recreate",
  } as const;
  // A menu's suggestions are asked for as it is about to open.
  const want = (key: (typeof NAMED)[number][1]) =>
    key !== "upscale" && props.actions.want(modes[key], props.item);
  const named = () => (
    <>
      <For each={desktop() ? NAMED : NAMED.slice(0, 3)}>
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
      <Show when={desktop()}>
        <NamedAction
          label="Prompt"
          icon={<Icon of={FileText} />}
          on={props.prompting}
          disabled={!props.item.prompt}
          onClick={() => props.onPrompt()}
          class="aria-pressed:bg-white/15"
        />
      </Show>
    </>
  );
  const all = () => props.actions.all(props.item);
  const shown = createMemo(() =>
    all()
      .filter((a) =>
        desktop() ? a.group !== "create" && a.id !== "rename" : PHONE_BAR.includes(a.id),
      )
      .map((a) => a.id),
  );
  // A phone's ⋯: what its bar leaves out, the prompt, then the item's record and Delete.
  const more = (): MenuItem[] => {
    const kept = ["animate", "edit", "recreate", ...PHONE_BAR];
    const rest = all().filter((a) => !kept.includes(a.id));
    return [
      ...pickActions(
        rest,
        rest.filter((a) => !RECORD.includes(a.id)).map((a) => a.id),
      ),
      {
        divider: true,
        label: "Prompt",
        icon: <Icon of={FileText} />,
        disabled: !props.item.prompt,
        onSelect: props.onPrompt,
      },
      ...pickActions(rest, RECORD).map((i, n) => (n ? i : { ...i, divider: true })),
    ];
  };
  const jobs = useQueueJobs();
  // Verdicts wait while a new version of this result is made.
  const making = () =>
    jobs.isSuccess &&
    jobs.data.some(
      (j) => j.parentId === props.item.id && queueStatuses.slice(0, 3).includes(j.status),
    );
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
        when={a().items}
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
        {(items) => (
          <Menu
            label={label()}
            placement="top-end"
            items={items()}
            trigger={(p) => (
              <ActionButton {...p} label={label()}>
                {a().icon}
              </ActionButton>
            )}
          />
        )}
      </Show>
    );
  };
  // A desktop bar wrapped onto more rows tells the viewer how far it rises past its 56 px row.
  let rows: ResizeObserver | undefined;
  const measure = (el: HTMLDivElement) => {
    rows = new ResizeObserver(([e]) =>
      setRaise(desktop() ? Math.max(0, Math.round(e!.borderBoxSize[0]!.blockSize) - 56) : 0),
    );
    rows.observe(el);
  };
  onCleanup(() => (rows?.disconnect(), setRaise(0)));
  return (
    <div ref={measure} class="max-md:w-full max-md:[&>*]:w-full max-md:[&>*]:justify-between">
      <ActionBar>
        {named()}
        <span class="mx-1 h-6 w-px bg-white/15" />
        <For each={shown()}>{(id) => action(id)}</For>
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
      </ActionBar>
    </div>
  );
}
