import { Plus } from "lucide";
import { createSignal } from "solid-js";

import type { TasteRef } from "../../api/types.gen";
import { useLibraryItems } from "../../queries/library";
import { useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { GroupedPicker } from "../../ui/grouped-picker";
import { Icon } from "../../ui/icon";
import { familyOrder } from "../../ui/menu-items";
import { Choice } from "../../ui/picker-chip";
import { Popup } from "../../ui/popup";
import { Segmented } from "../../ui/segmented";
import { dataOf } from "../library/parts";
import { Shape } from "../composer/size-chip";
import { refName, sameRef, SHAPES } from "./names";

type Kind = "loras" | "models" | "shapes";
type Row = { ref: TasteRef; label: string; group: string; aspect?: string };

/** Add to Likes or Dislikes: LoRAs, models or shapes by family, searchable, each tap adding or removing one. */
export function AddRefs(props: {
  title: string;
  refs: TasteRef[];
  onToggle: (ref: TasteRef) => void;
}) {
  const models = useModels();
  const loras = useLibraryItems(() => "loras");
  const [kind, setKind] = createSignal<Kind>("models");
  const familyName = (family?: string) =>
    (family && (models.data?.find((m) => m.family === family)?.familyName ?? family)) || "Other";
  const rows = (): Row[] =>
    kind() === "models"
      ? (models.data ?? []).map((m) => ({
          ref: { kind: "models", id: m.id },
          label: refName("models", m.id, models.data),
          group: m.familyName || "Other",
        }))
      : kind() === "loras"
        ? (loras.data ?? []).map((l) => ({
            ref: { kind: "loras", id: l.id },
            label: l.name || l.id,
            group: familyName(dataOf(l).family),
          }))
        : SHAPES.map((s) => ({
            ref: { kind: "shapes", id: s.id },
            label: s.name,
            group: "",
            aspect: s.aspect,
          }));
  // Families A–Z with Other last, as model menus list them; shapes keep their own order.
  const groups = (q: string) => {
    const find = q.trim().toLowerCase();
    const out = new Map<string, Row[]>();
    for (const r of rows())
      if (`${r.label} ${r.group}`.toLowerCase().includes(find))
        out.set(r.group, [...(out.get(r.group) ?? []), r]);
    if (kind() === "shapes") return [...out];
    return [...out]
      .sort(([a], [b]) => familyOrder(a, b))
      .map(([g, items]) => [g, items.sort((a, b) => a.label.localeCompare(b.label))] as const);
  };
  const loading = () =>
    kind() === "models" ? models.isPending : kind() === "loras" && loras.isPending;
  return (
    <Popup
      title={`Add to ${props.title}`}
      class="w-96"
      placement="bottom-start"
      tall
      trigger={(p) => (
        <Button {...p} size="sm" variant="ghost">
          <Icon of={Plus} />
          Add
        </Button>
      )}
    >
      {() => (
        <div class="space-y-3">
          <Segmented<Kind>
            label="Type"
            class="w-full"
            value={kind()}
            onChange={setKind}
            options={[
              { value: "loras", label: "LoRAs" },
              { value: "models", label: "Models" },
              { value: "shapes", label: "Shapes" },
            ]}
          />
          <GroupedPicker
            label={`Search ${kind() === "loras" ? "LoRAs" : kind() === "models" ? "Models" : "Shapes"}`}
            groups={groups}
            id={(r) => `${r.ref.kind}:${r.ref.id}`}
            loading={loading()}
            empty={rows().length ? "Nothing matches." : "Nothing to add yet."}
          >
            {(r) => (
              <Choice
                lead={r().aspect && <Shape aspect={r().aspect!} />}
                on={props.refs.some((x) => sameRef(x, r().ref))}
                onClick={() => props.onToggle(r().ref)}
              >
                {r().label}
              </Choice>
            )}
          </GroupedPicker>
        </div>
      )}
    </Popup>
  );
}
