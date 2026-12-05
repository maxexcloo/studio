// The composer's Recent menu: prompts this account wrote, pinned first, searchable, each with Use,
// Pin and Forget; Clear Recent last. Studio keeps the last hundred.
import type { usePrompts } from "@/data/compose";
import { setPrompt } from "@/state/compose";
import type { Action, MenuProps } from "@/ui/types";

const short = (prompt: string) => (prompt.length > 80 ? `${prompt.slice(0, 79)}…` : prompt);

export function recentMenu(history: ReturnType<typeof usePrompts>): MenuProps | undefined {
  const { clear, forget, list, pin } = history;
  if (list.length === 0) return undefined;
  const actions: Action[] = list.map((record) => ({
    key: `recent-${record.id}`,
    menu: [
      { icon: "send", key: "use", onPress: () => setPrompt(record.prompt), title: "Use Prompt" },
      {
        icon: "bookmark",
        key: "pin",
        onPress: () => pin.mutate({ id: record.id, pinned: !record.pinned }),
        title: record.pinned ? "Unpin" : "Pin",
      },
      {
        destructive: true,
        icon: "trash",
        key: "forget",
        onPress: () => forget.mutate(record.id),
        title: "Forget",
      },
    ],
    onPress: () => setPrompt(record.prompt),
    section: record.pinned ? "Pinned" : "Recent",
    title: short(record.prompt),
  }));
  actions.push({
    destructive: true,
    icon: "trash",
    key: "clear",
    onPress: () => clear.mutate(),
    title: "Clear Recent",
  });
  return { actions, icon: "history", label: "Recent", searchable: true };
}
