import {
  ChevronDown,
  Compass,
  Download,
  Ellipsis,
  Eye,
  EyeOff,
  Flag,
  Info,
  Share,
  Sparkles,
  Star,
} from "lucide";
import { For, Show } from "solid-js";
import { queueStatuses } from "studio-web/core";
import type { StoreMedia } from "studio-web/types";

import { desktop } from "../../lib/viewport";
import { useQueueJobs } from "../../queries/jobs";
import { ActionBar, ActionButton } from "../../ui/action-bar";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import type { useItemActions } from "../gallery/actions";
import { useNextSteps } from "./next-steps";

type Actions = ReturnType<typeof useItemActions>;
const NAMED = [
  ["Animate", "animate"],
  ["Edit", "edit"],
  ["Recreate", "recreate"],
  ["Upscale", "upscale"],
] as const;

/**
 * The viewer's actions: named menus (Animate, Edit, Recreate, Upscale) and the icon actions. On
 * phones the names sit in a row above the 44 px icons; on desktop they share one bar. Each named
 * trigger carries `data-menu`, so keys can open it.
 */
export function ViewerBar(props: {
  item: StoreMedia;
  actions: Actions;
  onStar: () => void;
  onDetails: () => void;
  prompting: boolean;
  onPrompt: () => void;
}) {
  const suggestions = useNextSteps(
    () => props.item,
    () => props.actions,
  );
  const modes = { animate: "motion", edit: "edit", recreate: "recreate" } as const;
  const submenu = (key: (typeof NAMED)[number][1]) => [
    ...props.actions.menus[key](props.item),
    ...(key === "upscale" ? [] : suggestions(modes[key], props.item)),
  ];
  const named = () => (
    <>
      <For each={NAMED}>
        {([label, key]) => (
          <Menu
            label={label}
            placement="top-start"
            items={submenu(key)}
            trigger={(p) => (
              <Button
                {...p}
                data-menu={key}
                variant="ghost"
                size="sm"
                disabled={key === "animate" && props.item.kind !== "image"}
                class="h-10 shrink-0 gap-1 rounded-full px-3 text-white hover:bg-white/10 disabled:opacity-40"
              >
                {label}
                <Icon of={ChevronDown} class="size-3.5 opacity-60" />
              </Button>
            )}
          />
        )}
      </For>
      <Show when={desktop()}>
        <Button
          variant="ghost"
          size="sm"
          aria-pressed={props.prompting}
          disabled={!props.item.prompt}
          onClick={() => props.onPrompt()}
          class="h-10 shrink-0 gap-1 rounded-full px-3 text-white hover:bg-white/10 disabled:opacity-40 aria-pressed:bg-white/15"
        >
          Prompt
        </Button>
      </Show>
    </>
  );
  const more = (): MenuItem[] =>
    props.actions
      .all(props.item)
      .filter((i) =>
        ["Title & Notes…", "Chat About This", "Delete", "Restore", "Delete Permanently"].includes(
          i.label,
        ),
      )
      .map((i, n): MenuItem => ({ ...i, divider: n === 0 ? false : i.divider }))
      .concat(
        desktop()
          ? []
          : [
              {
                divider: true as boolean | undefined,
                label: "Prompt",
                disabled: !props.item.prompt,
                onSelect: props.onPrompt,
              },
              { label: "Details", onSelect: props.onDetails },
              { divider: true, label: "Report…", onSelect: () => props.actions.report(props.item) },
              { label: "Download", onSelect: () => props.actions.download(props.item) },
            ],
      );
  const jobs = useQueueJobs();
  // Verdicts wait while a new version of this result is made.
  const making = () =>
    jobs.isSuccess &&
    jobs.data.some(
      (j) => j.parentId === props.item.id && queueStatuses.slice(0, 3).includes(j.status),
    );
  const starred = () => props.item.verdict === "star",
    hidden = () => props.item.verdict === "hide";
  const rate = () => (
    <>
      <ActionButton
        label={starred() ? "Unstar" : "Star"}
        on={starred()}
        disabled={making()}
        title={making() ? "Waiting for the new version" : undefined}
        onClick={() => props.onStar()}
      >
        <Show when={starred()} fallback={<Icon of={Star} />}>
          <Icon of={Star} class="pop fill-star text-star" />
        </Show>
      </ActionButton>
      <ActionButton
        label={hidden() ? "Unhide" : "Hide"}
        on={hidden()}
        disabled={making()}
        title={making() ? "Waiting for the new version" : undefined}
        onClick={() => props.actions.hide(props.item)}
      >
        <Icon of={hidden() ? Eye : EyeOff} />
      </ActionButton>
    </>
  );
  const icons = () => (
    <>
      {rate()}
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
      <Show when={desktop()}>
        <ActionButton label="Details" onClick={() => props.onDetails()}>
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
  // Phones keep to one row: the generation menus behind Create, then the verdicts, Share and More.
  const create = (): MenuItem[] => [
    ...NAMED.map(([label, key]): MenuItem => ({
      label,
      disabled: key === "animate" && props.item.kind !== "image",
      items: submenu(key),
    })),
    { label: "Discover", items: props.actions.menus.discover(props.item) },
  ];
  return (
    <Show
      when={desktop()}
      fallback={
        <ActionBar>
          <Menu
            label="Create"
            placement="top-start"
            items={create()}
            trigger={(p) => (
              <ActionButton {...p} label="Create">
                <Icon of={Sparkles} />
              </ActionButton>
            )}
          />
          {rate()}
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
            label="More"
            placement="top-end"
            items={more()}
            trigger={(p) => (
              <ActionButton {...p} label="More">
                <Icon of={Ellipsis} />
              </ActionButton>
            )}
          />
        </ActionBar>
      }
    >
      <ActionBar>
        <div class="flex items-center gap-0.5 pr-1">{named()}</div>
        <span class="mx-1 h-6 w-px bg-white/15" />
        {icons()}
      </ActionBar>
    </Show>
  );
}
