import { FileDown, Images, Layers, Pencil, Pin, PinOff, SquareCheck, Trash2 } from "lucide";

import type { ChatConversation } from "../../../api/types.gen";
import { ticked } from "../../../lib/lists/ticked";
import { reportError } from "../../../queries/client/client";
import { askText } from "../../../ui/dialogs/dialogs";
import { Icon } from "../../../ui/marks/icon";
import { type MenuItem, newTab } from "../../../ui/menus/menu";
import { group, menuSection } from "../../../ui/menus/menu-items";
import { showResults } from "../../items/send/show-results";
import { setDeleting } from "../conversation/asked";
import { updateChat } from "../conversation/queries";
import { exportChat } from "./export";
import { copyLinks, shareRows } from "./share";

/** The conversations ticked in the list. */
export const {
  selecting,
  setSelecting,
  selected,
  setSelected,
  exitSelecting,
  finished,
  toggleSelected,
} = ticked();

/**
 * A conversation's menu, in the same sections on its list row and in the thread header (which counts
 * the chat's results): opening it, on a row alone; organising it; copying, exporting, sharing and its
 * results; then Revoke Link and Delete. Rename and Delete wait while it replies.
 */
export function chatMenu(
  c: ChatConversation,
  navigate: (to: string) => void,
  projectMenu: (chat: string) => MenuItem[],
  row = false,
  results?: number,
): MenuItem[] {
  const { share, revoke } = shareRows(c);
  const open: MenuItem[] = row
    ? [
        {
          label: "Select",
          icon: <Icon of={SquareCheck} />,
          onSelect: () => {
            setSelected(new Set([c.id]));
            setSelecting(true);
          },
        },
        ...newTab(`/chat/${c.id}`),
      ]
    : [];
  const organise: MenuItem[] = [
    ...projectMenu(c.id),
    {
      label: c.pinned ? "Unpin" : "Pin",
      slot: "Pin",
      icon: <Icon of={c.pinned ? PinOff : Pin} />,
      onSelect: () => void updateChat(c.id, { pinned: !c.pinned }).catch(reportError),
    },
    {
      label: "Rename…",
      icon: <Icon of={Pencil} />,
      disabled: c.status === "running",
      onSelect: () =>
        askText({
          title: "Rename Chat",
          label: "Title",
          action: "Rename",
          initial: c.title,
          run: (title) => void updateChat(c.id, { title }).catch(reportError),
        }),
    },
  ];
  return [
    ...open,
    ...(open.length ? group(organise) : organise),
    ...group(
      menuSection([
        copyLinks(c),
        {
          label: "Export as Markdown",
          icon: <Icon of={FileDown} />,
          onSelect: () => void exportChat(c).catch(reportError),
        },
        ...share,
        {
          label: "Review Chat",
          icon: <Icon of={Layers} />,
          onSelect: () =>
            void showResults(navigate, { origin: "chat", ref: c.id, title: c.title }, true),
        },
        {
          label: "Show in Gallery",
          hint: results ? String(results) : undefined,
          icon: <Icon of={Images} />,
          onSelect: () => void showResults(navigate, { origin: "chat", ref: c.id, title: c.title }),
        },
      ]),
    ),
    ...group([
      ...revoke,
      {
        label: "Delete",
        icon: <Icon of={Trash2} />,
        danger: true,
        disabled: c.status === "running",
        onSelect: () => setDeleting([c]),
      },
    ]),
  ];
}
