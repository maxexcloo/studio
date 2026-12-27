import { Bookmark, BookmarkPlus, Save, Trash2 } from "lucide";

import type { StoreLoRA, StoreLoRAStack } from "../../api/types.gen";
import { count } from "../../lib/format";
import { sortedBy } from "../../lib/sort";
import { undoable } from "../../lib/undo";
import { ready } from "../../queries/client";
import { useLikedStacks } from "../../queries/library";
import { usePreferences, useSavePreferences } from "../../queries/settings";
import { Button } from "../../ui/button";
import { askText, taken } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { draft, updateDraft } from "./draft";

const key = (loras: { name: string }[] | null) =>
  (loras ?? [])
    .map((l) => l.name)
    .toSorted()
    .join("\n");

/**
 * The picker's Stacks menu: saves the LoRAs that are on under a name, and puts a saved stack or a
 * combination the person often likes in place of the draft's.
 */
export function LoraStacks(props: {
  usable: (name: string) => boolean;
  titleOf: (name: string) => string;
  /** Runs once a stack is in the draft. */
  onApplied: () => void;
  /** Closes the picker, which would sit over the name's dialog. */
  onNaming: () => void;
}) {
  const prefs = usePreferences(),
    save = useSavePreferences(),
    liked = useLikedStacks();
  const saved = () => ready(prefs)?.loraStacks ?? [];
  const store = (loraStacks: StoreLoRAStack[]) => void save.mutate({ loraStacks });
  const on = () =>
    draft()
      .loras.filter((l) => l.enabled && props.usable(l.name))
      .map(({ name, strength, triggers }): StoreLoRA => ({ name, strength, triggers }));
  const apply = (loras: StoreLoRA[]) => {
    const before = draft().loras;
    updateDraft({ loras: loras.map((l) => ({ ...l, enabled: true })) });
    props.onApplied();
    undoable("LoRAs replaced", () => updateDraft({ loras: before }));
  };
  /** A stack's row, off when the model takes none of its LoRAs. */
  const row = (label: string, loras: StoreLoRA[], about: string): MenuItem => {
    const fits = loras.filter((l) => props.usable(l.name)).length;
    return {
      label,
      description: fits < loras.length ? `${fits} of ${loras.length} fit this model.` : about,
      disabled: !fits,
      onSelect: () => apply(loras),
    };
  };
  const items = (): MenuItem[] => {
    const known = new Set(saved().map((s) => key(s.loras)));
    return [
      {
        label: "Save Stack…",
        description: "Keeps the LoRAs that are on.",
        icon: <Icon of={BookmarkPlus} />,
        disabled: !on().length,
        onSelect: () => {
          const loras = on();
          props.onNaming();
          askText({
            title: "Save Stack",
            label: "Name",
            action: "Save",
            maxLength: 60,
            initial: loras
              .map((l) => props.titleOf(l.name))
              .join(" + ")
              .slice(0, 60)
              .trim(),
            refuse: taken(saved()),
            run: (name) => store([...saved(), { name, loras }]),
          });
        },
      },
      ...sortedBy(saved(), (s) => s.name).map((s, i): MenuItem => {
        const loras = s.loras ?? [];
        return {
          ...row(s.name, loras, count(loras.length, "LoRA")),
          section: i ? undefined : "Saved",
          split: true,
          items: [
            {
              label: "Update Stack",
              description: "Takes the LoRAs that are on.",
              icon: <Icon of={Save} />,
              disabled: !on().length,
              onSelect: () =>
                store(saved().map((x) => (x.name === s.name ? { ...x, loras: on() } : x))),
            },
            {
              label: "Delete",
              icon: <Icon of={Trash2} />,
              danger: true,
              onSelect: () => {
                const before = saved();
                store(before.filter((x) => x.name !== s.name));
                undoable("Stack deleted", () => store(before));
              },
            },
          ],
        };
      }),
      ...(ready(liked) ?? [])
        .filter((s) => !known.has(key(s.loras)))
        .map((s, i) => ({
          ...row(
            (s.loras ?? []).map((l) => props.titleOf(l.name)).join(" + "),
            s.loras ?? [],
            `Liked ${s.liked} times.`,
          ),
          section: i ? undefined : "Often Liked",
        })),
    ];
  };
  return (
    <Menu
      label="Stacks"
      placement="bottom-end"
      wide
      items={items}
      trigger={(p) => (
        <Button variant="ghost" {...p} label="Stacks">
          <Icon of={Bookmark} />
        </Button>
      )}
    />
  );
}
