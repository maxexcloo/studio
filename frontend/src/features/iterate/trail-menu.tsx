import { useNavigate } from "@solidjs/router";
import { Images, Link, Pencil, Pin, PinOff, Plus, SquareCheck, Trash2 } from "lucide";

import { newTrailPath, trailPath } from "../../app/openers/trails";
import { usePinRun, useRenameRun } from "../../queries/jobs/runs";
import { Button } from "../../ui/buttons/button";
import { askText } from "../../ui/dialogs/dialogs";
import { Icon } from "../../ui/marks/icon";
import { type MenuItem, newTab } from "../../ui/menus/menu";
import { copy } from "../../ui/notices/clipboard";
import { pending } from "../composer/prompt/trail";
import { useDiscard } from "./discard";
import type { Trail } from "./steps";

/** Opens a trail's address; one opened from the list goes back to it. */
export function useOpenTrail() {
  const navigate = useNavigate();
  return (path: string) =>
    navigate(path, {
      scroll: false,
      state: location.pathname === "/chat" ? { fromChats: true } : undefined,
    });
}

/**
 * A trail's menu, shared by its row (whose `select` adds Select at the top and Open in New Tab) and the open trail's
 * header, ordered as Chat's: Select, organising, its link, the gallery, then Delete. All but Select and Delete
 * wait for the trail's first result; Delete waits for a step being written, which can't be stopped
 * before it has a job.
 */
export function useTrailMenu() {
  const navigate = useNavigate();
  const rename = useRenameRun();
  const pin = usePinRun();
  const discard = useDiscard();
  return (t: Trail, select?: () => void): MenuItem[] => [
    ...(select
      ? [
          { label: "Select", icon: <Icon of={SquareCheck} />, onSelect: select },
          ...newTab(trailPath(t.ref)),
        ]
      : []),
    {
      label: t.pinned ? "Unpin" : "Pin",
      slot: "Pin",
      divider: true,
      icon: <Icon of={t.pinned ? PinOff : Pin} />,
      disabled: !t.first,
      onSelect: () => pin.mutate({ id: t.first!, pinned: !t.pinned }),
    },
    {
      label: "Rename…",
      icon: <Icon of={Pencil} />,
      disabled: !t.first,
      onSelect: () =>
        askText({
          title: "Rename Session",
          label: "Title",
          action: "Rename",
          initial: t.name,
          run: (title) => rename.mutate({ id: t.first!, title }),
        }),
    },
    {
      label: "Copy Session Link",
      divider: true,
      icon: <Icon of={Link} />,
      disabled: !t.first,
      onSelect: () => void copy(`${location.origin}${trailPath(t.ref)}`),
    },
    {
      label: "Show in Gallery",
      divider: true,
      icon: <Icon of={Images} />,
      disabled: !t.first,
      onSelect: () => navigate(`/images?origin-ref=${t.ref}&title=${encodeURIComponent(t.name)}`),
    },
    {
      label: "Delete",
      icon: <Icon of={Trash2} />,
      danger: true,
      divider: true,
      disabled: trailWriting(t.ref),
      onSelect: () => discard.trail(t),
    },
  ];
}

/** Whether a trail has a step still being written, which has no job to stop yet. */
export const trailWriting = (ref: string) =>
  pending().some((p) => p.trail === ref && !p.jobs.length);

/** New Session, in an open session's header where the list doesn't show beside it. */
export function NewTrail(props: { class?: string }) {
  const open = useOpenTrail();
  return (
    <Button
      variant="ghost"
      label="New Session"
      class={props.class}
      onClick={() => open(newTrailPath())}
    >
      <Icon of={Plus} />
    </Button>
  );
}
