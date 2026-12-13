import {
  Clapperboard,
  Compass,
  Download,
  Ellipsis,
  FileText,
  Flag,
  Info,
  Maximize2,
  RefreshCw,
  Share,
  WandSparkles,
} from "lucide";
import { For, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { queueStatuses } from "../../data/core";
import { desktop } from "../../lib/viewport";
import { useQueueJobs } from "../../queries/jobs";
import { ActionBar, ActionButton, NamedAction } from "../../ui/action-bar";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import type { useItemActions } from "../gallery/actions";
import { useNextSteps } from "./next-steps";

type Actions = ReturnType<typeof useItemActions>;
const NAMED = [
  ["Animate", "animate", Clapperboard],
  ["Edit", "edit", WandSparkles],
  ["Recreate", "recreate", RefreshCw],
  ["Upscale", "upscale", Maximize2],
] as const;

/**
 * The viewer's one bar: the create menus (Animate, Edit, Recreate, Upscale), named where the bar has
 * room, then the icon actions and ⋯. Phones keep Animate, Edit, Recreate, Like and Dislike and fold
 * the rest into ⋯. Each create menu's trigger carries `data-menu`, so keys can open it.
 */
export function ViewerBar(props: {
  item: StoreMedia;
  actions: Actions;
  onStar: () => void;
  onDetails: () => void;
  /** The desktop Details panel is open. */
  details: boolean;
  prompting: boolean;
  onPrompt: () => void;
}) {
  const suggestions = useNextSteps(
    () => props.item,
    () => props.actions,
  );
  const modes = { animate: "motion", edit: "edit", recreate: "recreate" } as const;
  const named = () => (
    <>
      <For each={desktop() ? NAMED : NAMED.slice(0, 3)}>
        {([label, key, icon]) => (
          <span
            class="contents"
            onPointerOver={() => key !== "upscale" && suggestions.want(modes[key])}
            onFocusIn={() => key !== "upscale" && suggestions.want(modes[key])}
            onClick={() => key !== "upscale" && suggestions.want(modes[key])}
          >
            <Menu
              label={label}
              placement="top-start"
              items={[
                ...props.actions.menus[key](props.item),
                ...(key === "upscale" ? [] : suggestions.items(modes[key], props.item)),
              ]}
              trigger={(p) => (
                <NamedAction
                  {...p}
                  data-menu={key}
                  label={label}
                  icon={<Icon of={icon} />}
                  menu
                  disabled={key === "animate" && props.item.kind !== "image"}
                />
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
  const more = (): MenuItem[] => {
    const all = props.actions.all(props.item);
    const fold = (labels: string[]) => all.filter((i) => labels.includes(i.label));
    const phone: MenuItem[] = desktop()
      ? []
      : [
          ...fold(["Upscale", "Discover", "Share"]),
          {
            label: "Download",
            icon: <Icon of={Download} />,
            onSelect: () => props.actions.download(props.item),
          },
          ...fold(["Report…"]),
          {
            divider: true,
            label: "Prompt",
            icon: <Icon of={FileText} />,
            disabled: !props.item.prompt,
            onSelect: props.onPrompt,
          },
          { label: "Details", icon: <Icon of={Info} />, onSelect: props.onDetails },
        ];
    const rest = all
      .filter((i) =>
        [
          "Title & Notes…",
          "Chat About This",
          "Move to Trash",
          "Restore",
          "Delete Permanently",
        ].includes(i.label),
      )
      .map((i, n): MenuItem => ({ ...i, divider: n === 0 ? phone.length > 0 : i.divider }));
    return [...phone, ...rest];
  };
  const jobs = useQueueJobs();
  // Verdicts wait while a new version of this result is made.
  const making = () =>
    jobs.isSuccess &&
    jobs.data.some(
      (j) => j.parentId === props.item.id && queueStatuses.slice(0, 3).includes(j.status),
    );
  const starred = () => props.item.verdict === "star",
    hidden = () => props.item.verdict === "hide";
  const icons = () => (
    <>
      <ActionButton
        label={starred() ? "Unlike" : "Like"}
        on={starred()}
        disabled={making()}
        title={making() ? "Waiting for the new version" : undefined}
        onClick={() => props.onStar()}
      >
        <Show when={starred()} fallback={<Icon of={LIKE} />}>
          <Icon of={LIKE} class="pop fill-star text-star" />
        </Show>
      </ActionButton>
      <ActionButton
        label={hidden() ? "Undo Dislike" : "Dislike"}
        on={hidden()}
        disabled={making()}
        title={making() ? "Waiting for the new version" : undefined}
        onClick={() => props.actions.hide(props.item)}
      >
        <Icon of={DISLIKE} />
      </ActionButton>
      {/* Phones keep these in ⋯ so the bar fits one row at 320 px. */}
      <Show when={desktop()}>
        <ActionButton label="Report" onClick={() => props.actions.report(props.item)}>
          <Icon of={Flag} />
        </ActionButton>
        <Menu
          label="Share"
          placement="top-end"
          items={props.actions.menus.share(props.item)}
          trigger={(p) => (
            <ActionButton {...p} label="Share">
              <Icon of={Share} />
            </ActionButton>
          )}
        />
        <Menu
          label="Discover"
          placement="top-end"
          items={props.actions.menus.discover(props.item)}
          trigger={(p) => (
            <ActionButton {...p} label="Discover">
              <Icon of={Compass} />
            </ActionButton>
          )}
        />
        <ActionButton label="Download" onClick={() => props.actions.download(props.item)}>
          <Icon of={Download} />
        </ActionButton>
        <ActionButton
          label="Details"
          on={props.details}
          class="aria-pressed:bg-white/15"
          onClick={() => props.onDetails()}
        >
          <Icon of={Info} />
        </ActionButton>
      </Show>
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
    </>
  );
  return (
    <div class="max-md:w-full max-md:[&>*]:w-full max-md:[&>*]:justify-between">
      <ActionBar>
        {named()}
        <span class="mx-1 h-6 w-px bg-white/15" />
        {icons()}
      </ActionBar>
    </div>
  );
}
