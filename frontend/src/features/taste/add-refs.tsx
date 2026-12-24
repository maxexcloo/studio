import { Plus } from "lucide";
import { Show } from "solid-js";

import type { TasteRef } from "../../api/types.gen";
import { useLibraryItems } from "../../queries/library";
import { useModels } from "../../queries/models";
import { hasPlugin, useMe } from "../../queries/settings";
import { useTaste } from "../../queries/taste";
import { Button } from "../../ui/button";
import { askText } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { byFamily, familyOrder } from "../../ui/menu-items";
import { Shape } from "../composer/size-chip";
import { ROLES } from "../library/fields";
import { dataOf } from "../library/parts";
import { sameRef, SHAPES, TRAITS, useFamilies } from "./names";

type Props = {
  title: string;
  refs: TasteRef[];
  onToggle: (ref: TasteRef) => void;
  /** Offers only Add Word. */
  wordsOnly?: boolean;
};

/**
 * A section's one Add button: a menu of the kinds A–Z, each opening its values, where a tap adds
 * or removes one, then Word… for a word or phrase.
 */
export function AddRefs(props: Props) {
  const me = useMe();
  const taste = useTaste();
  const models = useModels();
  const loras = useLibraryItems(() => "loras");
  // Local and Cloud mean something only where the Cloud plugin runs, and Censored and Uncensored
  // only to someone who may use uncensored models.
  const traits = () =>
    TRAITS.filter(
      (t) =>
        (hasPlugin(me, "cloud") || !["local", "cloud"].includes(t.id)) &&
        (me.data?.access.features?.uncensoredModels || !["censored", "uncensored"].includes(t.id)),
    );
  const families = useFamilies();
  const familyName = (family?: string) =>
    (family && (models.data?.find((m) => m.family === family)?.familyName ?? family)) || "Other";
  const on = (ref: TasteRef) => props.refs.some((x) => sameRef(x, ref));
  const pick = (ref: TasteRef, item: Omit<MenuItem, "toggle" | "checked" | "onSelect">) => ({
    ...item,
    toggle: true,
    checked: on(ref),
    onSelect: () => props.onToggle(ref),
  });
  const kind = (label: string, items: MenuItem[]): MenuItem => ({
    label,
    items: items.length ? items : [{ label: "Nothing to Add", disabled: true }],
  });
  const word = () =>
    askText({
      title: `Add Word to ${props.title}`,
      label: "Word or Phrase",
      action: "Add",
      run: (text) => on({ kind: "words", id: text }) || props.onToggle({ kind: "words", id: text }),
    });
  const items = (): MenuItem[] => [
    kind(
      "Family",
      families()
        .sort((a, b) => familyOrder(a.name, b.name))
        .map((f) => pick({ kind: "families", id: f.id }, { label: f.name })),
    ),
    kind(
      "LoRA",
      byFamily(
        (loras.data ?? []).map((l) => ({
          id: l.id,
          name: l.name || l.id,
          family: familyName(dataOf(l).family),
        })),
        (l) => ({ id: l.id, label: l.name }),
      ).map(({ id, ...item }) => pick({ kind: "loras", id }, item)),
    ),
    kind(
      "Model",
      byFamily(
        (models.data ?? []).map((m) => ({
          id: m.id,
          name: m.name,
          family: m.familyName || "Other",
        })),
        (m) => ({ id: m.id, label: m.name }),
      ).map(({ id, ...item }) => pick({ kind: "models", id }, item)),
    ),
    kind(
      "Resolution",
      (taste.data?.resolutions ?? []).map((r) =>
        pick({ kind: "resolutions", id: r.id }, { label: r.name }),
      ),
    ),
    kind(
      "Role",
      ROLES.map((r) => pick({ kind: "roles", id: r.value }, { label: r.label })),
    ),
    kind(
      "Shape",
      SHAPES.map((s) =>
        pick({ kind: "shapes", id: s.id }, { label: s.name, icon: <Shape aspect={s.aspect} /> }),
      ),
    ),
    kind(
      "Trait",
      traits().map((t, i) =>
        pick({ kind: "traits", id: t.id }, { label: t.name, divider: i > 0 && i % 2 === 0 }),
      ),
    ),
    { label: "Word…", divider: true, onSelect: word },
  ];
  const trigger = (label: string) => (p: object) => (
    <Button {...p} size="sm" variant="ghost" class="shrink-0 self-start whitespace-nowrap">
      <Icon of={Plus} />
      {label}
    </Button>
  );
  return (
    <Show when={!props.wordsOnly} fallback={trigger("Add Word")({ onClick: word })}>
      <Menu
        label={`Add to ${props.title}`}
        placement="bottom-start"
        trigger={trigger("Add")}
        items={items}
      />
    </Show>
  );
}
