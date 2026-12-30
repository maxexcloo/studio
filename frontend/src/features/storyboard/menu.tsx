import { Check, Clapperboard, RefreshCw, Trash2, Undo2 } from "lucide";

import type { StoryboardShot, StoryboardStoryboard } from "../../api/types.gen";
import { noop } from "../../queries/client/client";
import { confirmAction } from "../../ui/dialogs/dialogs";
import { Icon } from "../../ui/marks/icon";
import type { MenuItem } from "../../ui/menus/menu";
import { group, menuSection } from "../../ui/menus/menu-items";
import { type MoveActions, moveItems } from "../../ui/rows/reorder";
import {
  useApproveStills,
  useDeleteShot,
  useDeleteStoryboard,
  useMakeStills,
  useMakeVideo,
} from "./queries";
import { filmed, filming, making } from "./stills";

/** What a storyboard is called: its title, else the start of its brief. */
export const nameOf = (b: { title: string; brief: string }) =>
  b.title || b.brief.split("\n")[0] || "Untitled Storyboard";

/** Delete, confirmed, for a storyboard's menus; `done` runs once it has gone. */
export function useDeleteItem() {
  const remove = useDeleteStoryboard();
  return (b: { id: number; title: string; brief: string }, done: () => void = noop): MenuItem => ({
    label: "Delete",
    icon: <Icon of={Trash2} />,
    danger: true,
    divider: true,
    onSelect: () =>
      confirmAction({
        title: "Delete Storyboard",
        action: "Delete",
        body: `${nameOf(b)} and its shots are deleted for good. Stills and videos stay in the gallery.`,
        danger: true,
        run: () => void remove.mutate(b.id).then(done, noop),
      }),
  });
}

/** Deletes a shot, confirmed; `done` runs once it has gone. */
export function useDropShot() {
  const remove = useDeleteShot();
  return (storyboard: number, shot: number, done: () => void = noop) =>
    confirmAction({
      title: "Delete Shot",
      action: "Delete",
      body: "The shot is deleted for good; the others stay as they are, and any still or clip stays in the gallery.",
      danger: true,
      run: () => void remove.mutate({ id: storyboard, shot }).then(done, noop),
    });
}

/** A shot's menu: its still and its clip, A–Z, its moves where the row has no room for their arrows, then Delete. */
export function useShotItems() {
  const approve = useApproveStills(),
    make = useMakeStills(),
    film = useMakeVideo(),
    drop = useDropShot();
  return (b: StoryboardStoryboard, s: StoryboardShot, move?: MoveActions): MenuItem[] => {
    const judge = (withdraw: boolean) =>
      void approve.mutate({ id: b.id, stills: [s.still!.id], withdraw }).catch(noop);
    return [
      ...menuSection([
        s.approved
          ? {
              label: "Withdraw Approval",
              slot: "Approve Still",
              icon: <Icon of={Undo2} />,
              onSelect: () => judge(true),
            }
          : {
              label: "Approve Still",
              icon: <Icon of={Check} />,
              disabled: !s.still || making(s),
              onSelect: () => judge(false),
            },
        {
          label: s.still ? "Redo Still" : "Make Still",
          slot: "Make Still",
          icon: <Icon of={RefreshCw} />,
          disabled: making(s) || filming(s),
          onSelect: () => void make.mutate({ id: b.id, shots: [s.id] }).catch(noop),
        },
        // Studio makes no clip until every still is approved.
        ...(filmed(s)
          ? [
              {
                label: s.clip ? "Redo Clip" : "Make Clip",
                slot: "Make Clip",
                icon: <Icon of={Clapperboard} />,
                disabled: filming(s) || !b.shots?.every((each) => each.approved),
                onSelect: () => void film.mutate({ id: b.id, shots: [s.id] }).catch(noop),
              },
            ]
          : []),
      ]),
      ...group(moveItems(move)),
      {
        label: "Delete",
        icon: <Icon of={Trash2} />,
        danger: true,
        divider: true,
        onSelect: () => drop(b.id, s.id),
      },
    ];
  };
}
