import { Plus } from "lucide";

import type { TasteRef } from "../../api/types.gen";
import { useLibraryItems } from "../../queries/library";
import { useModels } from "../../queries/models";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { askText } from "../../ui/dialogs";
import { GroupedPicker } from "../../ui/grouped-picker";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { familyOrder } from "../../ui/menu-items";
import { Choice } from "../../ui/picker-chip";
import { Popup } from "../../ui/popup";
import { Shape } from "../composer/size-chip";
import { dataOf } from "../library/parts";
import { refName, RESOLUTIONS, sameRef, SHAPES, TRAITS } from "./names";

type Props = {
  title: string;
  refs: TasteRef[];
  onToggle: (ref: TasteRef) => void;
};
type Row = { ref: TasteRef; label: string; group: string; description: string };

/** A row's muted line, each part title-cased, such as "Image · Edit". */
const line = (...parts: (string | false | undefined)[]) =>
  parts
    .filter(Boolean)
    .map((p) => (p as string).replace(/^[a-z]/, (c) => c.toUpperCase()))
    .join(" · ");

const AddButton = (props: { name: string }) => (p: object) => (
  <Button {...p} size="sm" variant="ghost" class="shrink-0 whitespace-nowrap">
    <Icon of={Plus} />
    Add {props.name}
  </Button>
);

/**
 * A side's add buttons, one per kind, each tap of a listed value adding or removing it; on a narrow
 * screen the row scrolls rather than wraps.
 */
export function AddRefs(props: Props) {
  const me = useMe();
  // Local and Cloud mean something only where the Cloud plugin runs.
  const traits = () =>
    TRAITS.filter((t) => hasPlugin(me, "cloud") || !["local", "cloud"].includes(t.id));
  const on = (ref: TasteRef) => props.refs.some((x) => sameRef(x, ref));
  const menu = (items: { ref: TasteRef; label: string; icon?: MenuItem["icon"] }[]) =>
    items.map((i): MenuItem => ({
      label: i.label,
      icon: i.icon,
      toggle: true,
      checked: on(i.ref),
      onSelect: () => props.onToggle(i.ref),
    }));
  return (
    <div class="flex flex-wrap gap-1 pointer-coarse:gap-2">
      <PickRefs {...props} kind="loras" name="LoRA" />
      <PickRefs {...props} kind="models" name="Model" />
      <Menu
        label={`Add Shape to ${props.title}`}
        placement="bottom-start"
        trigger={AddButton({ name: "Shape" })}
        items={() =>
          menu(
            SHAPES.map((s) => ({
              ref: { kind: "shapes", id: s.id },
              label: s.name,
              icon: <Shape aspect={s.aspect} />,
            })),
          )
        }
      />
      <Menu
        label={`Add Resolution to ${props.title}`}
        placement="bottom-start"
        trigger={AddButton({ name: "Resolution" })}
        items={() =>
          menu(
            RESOLUTIONS.map((r, i, all) => ({
              ref: { kind: "resolutions", id: r.id },
              label: r.name,
              section:
                all[i - 1]?.kind === r.kind ? undefined : r.kind === "image" ? "Images" : "Videos",
            })),
          )
        }
      />
      <Menu
        label={`Add Trait to ${props.title}`}
        placement="bottom-start"
        trigger={AddButton({ name: "Trait" })}
        items={() =>
          menu(
            traits().map((t, i) => ({
              ref: { kind: "traits", id: t.id },
              label: t.name,
              divider: i > 0 && i % 2 === 0,
            })),
          )
        }
      />
      <Button
        size="sm"
        variant="ghost"
        class="shrink-0 whitespace-nowrap"
        onClick={() =>
          askText({
            title: `Add Word to ${props.title}`,
            label: "Word or Phrase",
            action: "Add",
            run: (text) =>
              on({ kind: "words", id: text }) || props.onToggle({ kind: "words", id: text }),
          })
        }
      >
        <Icon of={Plus} />
        Add Word
      </Button>
    </div>
  );
}

/** LoRAs or models by family, searchable, as the composer's pickers list them. */
function PickRefs(props: Props & { kind: "loras" | "models"; name: string }) {
  const models = useModels();
  const loras = useLibraryItems(() => "loras");
  const familyName = (family?: string) =>
    (family && (models.data?.find((m) => m.family === family)?.familyName ?? family)) || "Other";
  const rows = (): Row[] =>
    props.kind === "models"
      ? (models.data ?? []).map((m) => ({
          ref: { kind: "models", id: m.id },
          label: refName("models", m.id, models.data),
          group: m.familyName || "Other",
          description: line(
            m.capabilities.kind,
            m.capabilities.edit && "Edit",
            m.capabilities.loras && "LoRAs",
          ),
        }))
      : (loras.data ?? []).map((l) => ({
          ref: { kind: "loras", id: l.id },
          label: l.name || l.id,
          group: familyName(dataOf(l).family),
          description: line(dataOf(l).role, dataOf(l).base),
        }));
  // Families A–Z with Other last, as model menus list them.
  const groups = (q: string) => {
    const find = q.trim().toLowerCase();
    const out = new Map<string, Row[]>();
    for (const r of rows())
      if (`${r.label} ${r.group}`.toLowerCase().includes(find))
        out.set(r.group, [...(out.get(r.group) ?? []), r]);
    return [...out]
      .sort(([a], [b]) => familyOrder(a, b))
      .map(([g, items]) => [g, items.sort((a, b) => a.label.localeCompare(b.label))] as const);
  };
  return (
    <Popup
      title={`Add ${props.name} to ${props.title}`}
      class="w-96"
      placement="bottom-start"
      tall
      trigger={AddButton({ name: props.name })}
    >
      {() => (
        <GroupedPicker
          label={`Search ${props.name}s`}
          groups={groups}
          id={(r) => `${r.ref.kind}:${r.ref.id}`}
          loading={props.kind === "models" ? models.isPending : loras.isPending}
          empty={rows().length ? "Nothing matches." : "Nothing to add yet."}
        >
          {(r) => (
            <Choice
              description={r().description}
              on={props.refs.some((x) => sameRef(x, r().ref))}
              onClick={() => props.onToggle(r().ref)}
            >
              {r().label}
            </Choice>
          )}
        </GroupedPicker>
      )}
    </Popup>
  );
}
