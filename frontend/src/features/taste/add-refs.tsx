import { Plus } from "lucide";
import { createSignal, Show } from "solid-js";

import type { TasteRef } from "../../api/types.gen";
import { ROLES } from "../../app/library/library-data";
import { dataOf } from "../../app/library/library-data";
import { sortedBy } from "../../lib/lists/sort";
import { hasPlugin, useMe } from "../../queries/account/settings";
import { useLibraryItems } from "../../queries/library/library";
import {
  localModel,
  pictureModels,
  useDistinctFamilyName,
  useModels,
} from "../../queries/models/models";
import { useTaste } from "../../queries/plugins/taste";
import { Button } from "../../ui/buttons/button";
import { askText } from "../../ui/dialogs/dialogs";
import { Select } from "../../ui/fields/select";
import { Popup } from "../../ui/layers/popup";
import { Icon } from "../../ui/marks/icon";
import { familyOrder } from "../../ui/menus/menu-items";
import { familyGroups, ManyPicker } from "../../ui/pickers/many-picker";
import { Shape } from "../composer/settings/size-chip";
import { KIND, SHAPES, TRAITS, useFamilies } from "./names";

type Props = {
  title: string;
  refs: TasteRef[];
  /** Adds each one that isn't there and takes off each that is. */
  onToggle: (refs: TasteRef[]) => void;
  /** The button's own words, instead of Add. */
  label?: string;
  /** Offers only Add Word. */
  wordsOnly?: boolean;
};
type Value = { id: string; name: string; aspect?: string };
type Groups = (readonly [string, Value[]])[];

/** The kinds that have values to pick from, A–Z. */
const KINDS = ["families", "loras", "models", "resolutions", "roles", "shapes", "traits"] as const;

/**
 * A section's one Add button: the kind to add, then its values in a searchable list, models under
 * Fast and Quality and LoRAs under their families, where a tap ticks or unticks one; Add Word… takes a word or phrase.
 */
export function AddRefs(props: Props) {
  const me = useMe();
  const taste = useTaste();
  const models = useModels();
  const loras = useLibraryItems(() => "loras");
  const families = useFamilies();
  const [kind, setKind] = createSignal<(typeof KINDS)[number]>("models");
  const nameOf = useDistinctFamilyName();
  const familyName = (family?: string) => (family && nameOf(family)) || "Other";
  // Local and Cloud mean something only where the Cloud plugin runs, and Censored and Uncensored
  // only to someone who may use uncensored models.
  const traits = () =>
    TRAITS.filter(
      (t) =>
        (hasPlugin(me, "cloud") || !["local", "cloud"].includes(t.id)) &&
        (me.data?.access.features?.uncensoredModels || !["censored", "uncensored"].includes(t.id)),
    );
  const groups = (q: string): Groups => {
    const found = (values: Value[]): Groups => {
      const list = values.filter((v) => v.name.toLowerCase().includes(q.trim().toLowerCase()));
      return list.length ? [["", list]] : [];
    };
    switch (kind()) {
      case "families":
        return found(families().sort((a, b) => familyOrder(a.name, b.name)));
      case "loras":
        return familyGroups(
          (loras.data ?? []).map((l) => ({
            id: l.id,
            name: l.name || l.id,
            family: familyName(dataOf(l).family),
          })),
          q,
        );
      case "models":
        return familyGroups(pictureModels(models.data ?? [], value()).map(localModel), q);
      case "resolutions":
        return found(taste.data?.resolutions ?? []);
      case "roles":
        return found(ROLES.map((r) => ({ id: r.value, name: r.label })));
      case "shapes":
        return found(sortedBy(SHAPES, (s) => s.name));
      case "traits":
        return found(traits());
    }
  };
  const value = () => props.refs.filter((r) => r.kind === kind()).map((r) => r.id);
  const change = (next: string[]) => {
    const was = value();
    const changed = [
      ...next.filter((id) => !was.includes(id)),
      ...was.filter((id) => !next.includes(id)),
    ];
    props.onToggle(changed.map((id) => ({ kind: kind(), id })));
  };
  const word = () =>
    askText({
      title: `Add Word to ${props.title}`,
      label: "Word or Phrase",
      action: "Add",
      run: (text) =>
        props.refs.some((r) => r.kind === "words" && r.id.toLowerCase() === text.toLowerCase()) ||
        props.onToggle([{ kind: "words", id: text }]),
    });
  const trigger = (label: string) => (p: object) => (
    <Button {...p} size="sm" variant="ghost" class="shrink-0 whitespace-nowrap">
      <Icon of={Plus} />
      {label}
    </Button>
  );
  return (
    <Show when={!props.wordsOnly} fallback={trigger("Add Word")({ onClick: word })}>
      <Popup
        title={`Add to ${props.title}`}
        class="w-96"
        placement="bottom-end"
        tall
        trigger={trigger(props.label ?? "Add")}
        footer={(close) => (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              close();
              word();
            }}
          >
            Add Word…
          </Button>
        )}
      >
        {() => (
          <div class="flex flex-1 flex-col gap-3">
            <Select
              hideLabel
              label="Kind"
              value={KIND[kind()]!}
              options={KINDS.map((k) => KIND[k]!)}
              onChange={(name) => setKind(KINDS.find((k) => KIND[k] === name)!)}
            />
            <ManyPicker<Value>
              label="Search"
              groups={groups}
              id={(v) => v.id}
              value={value()}
              onChange={change}
              empty="No Matches"
            >
              {(v) => (
                <span class="flex items-center gap-2">
                  <Show when={v().aspect}>{(aspect) => <Shape aspect={aspect()} />}</Show>
                  <span class="truncate">{v().name}</span>
                </span>
              )}
            </ManyPicker>
          </div>
        )}
      </Popup>
    </Show>
  );
}
