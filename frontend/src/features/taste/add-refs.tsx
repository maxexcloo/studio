import { Plus } from "lucide";
import { Show } from "solid-js";

import type { TasteRef } from "../../api/types.gen";
import { useLibraryItems } from "../../queries/library";
import { makes, useModels } from "../../queries/models";
import { hasPlugin, useMe } from "../../queries/settings";
import { useTaste } from "../../queries/taste";
import { Button } from "../../ui/button";
import { askText } from "../../ui/dialogs";
import { GroupedPicker } from "../../ui/grouped-picker";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { familyOrder } from "../../ui/menu-items";
import { Choice } from "../../ui/picker-chip";
import { Popup } from "../../ui/popup";
import { Shape } from "../composer/size-chip";
import { ROLES } from "../library/fields";
import { dataOf } from "../library/parts";
import { sameRef, SHAPES, TRAITS } from "./names";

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
 * A side's add buttons, one per kind A–Z, each tap of a listed value adding or removing it; on a
 * narrow screen the row wraps.
 */
export function AddRefs(props: Props) {
  const me = useMe();
  const models = useModels();
  const taste = useTaste();
  // Local and Cloud mean something only where the Cloud plugin runs, and Censored and Uncensored
  // only to someone who may use uncensored models.
  const traits = () =>
    TRAITS.filter(
      (t) =>
        (hasPlugin(me, "cloud") || !["local", "cloud"].includes(t.id)) &&
        (me.data?.access.features?.uncensoredModels || !["censored", "uncensored"].includes(t.id)),
    );
  // The families of the models that make images or videos, A–Z by name.
  const families = () =>
    [
      ...new Map(
        (models.data ?? [])
          .filter((m) => m.family && (makes(m, "image") || makes(m, "video")))
          .map((m) => [m.family!, m.familyName ?? m.family!]),
      ),
    ].sort(([, a], [, b]) => familyOrder(a, b));
  const on = (ref: TasteRef) => props.refs.some((x) => sameRef(x, ref));
  const menu = (
    items: {
      ref: TasteRef;
      label: string;
      icon?: MenuItem["icon"];
      divider?: boolean;
    }[],
  ) =>
    items.map((i): MenuItem => ({
      label: i.label,
      icon: i.icon,
      divider: i.divider,
      toggle: true,
      checked: on(i.ref),
      onSelect: () => props.onToggle(i.ref),
    }));
  const add = (name: string, items: () => Parameters<typeof menu>[0]) => (
    <Menu
      label={`Add ${name} to ${props.title}`}
      placement="bottom-start"
      trigger={AddButton({ name })}
      items={() => menu(items())}
    />
  );
  return (
    <div class="flex flex-wrap gap-1 pointer-coarse:gap-2">
      <Show when={families().length}>
        {add("Family", () =>
          families().map(([id, label]) => ({ ref: { kind: "families", id }, label })),
        )}
      </Show>
      <PickRefs {...props} kind="loras" name="LoRA" />
      <PickRefs {...props} kind="models" name="Model" />
      {add("Resolution", () =>
        (taste.data?.resolutions ?? []).map((r) => ({
          ref: { kind: "resolutions", id: r.id },
          label: r.name,
        })),
      )}
      {add("Role", () =>
        ROLES.map((r) => ({
          ref: { kind: "roles", id: r.value },
          label: r.label,
        })),
      )}
      {add("Shape", () =>
        SHAPES.map((s) => ({
          ref: { kind: "shapes", id: s.id },
          label: s.name,
          icon: <Shape aspect={s.aspect} />,
        })),
      )}
      {add("Trait", () =>
        traits().map((t, i) => ({
          ref: { kind: "traits", id: t.id },
          label: t.name,
          divider: i > 0 && i % 2 === 0,
        })),
      )}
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
          label: m.name,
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
