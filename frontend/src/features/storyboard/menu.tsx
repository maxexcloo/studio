import { Trash2 } from "lucide";

import { noop } from "../../queries/client";
import { useDeleteStoryboard } from "../../queries/storyboard";
import { confirmAction } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";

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
        body: `${nameOf(b)} and its shots are deleted for good.`,
        danger: true,
        run: () => void remove.mutate(b.id).then(done, noop),
      }),
  });
}
