import type { JSX } from "@solidjs/web";
import { Plus } from "lucide";
import { For, Show } from "solid-js";

import type { DreamConstraints, DreamSpan } from "../../../api/types.gen";
import { useMe } from "../../../queries/account/settings";
import { useLibraryItems, useRecipes } from "../../../queries/library/library";
import { useCharacters } from "../../../queries/media/characters";
import {
  localModel,
  pictureModels,
  useDistinctFamilyName,
  useModelNameOrId,
  useModels,
} from "../../../queries/models/models";
import { Button } from "../../../ui/buttons/button";
import { Chip, Chips } from "../../../ui/buttons/chips";
import { Segmented } from "../../../ui/buttons/segmented";
import { SwitchRow } from "../../../ui/fields/switch";
import { TextField } from "../../../ui/fields/text-field";
import { Icon } from "../../../ui/marks/icon";
import { Menu, type MenuItem } from "../../../ui/menus/menu";
import { type FamilyItem, familyGroups, ManyPicker } from "../../../ui/pickers/many-picker";
import { PickerChip } from "../../../ui/pickers/picker-chip";
import { Labelled, Reveal } from "../../../ui/rows/group";
import { askedSize, dimensions, ASPECTS as SHAPES, tiers } from "../../models/profile";
import { ASPECTS } from "../cards/shapes";
import { RANGES, type LimitNames } from "./limits";

const KINDS = ["image", "video"] as const;
type Kind = (typeof KINDS)[number];

/** Names models, LoRAs and characters by their records, as a project shows them. */
export function useLimitNames(): LimitNames {
  const model = useModelNameOrId(),
    models = useLibraryItems(() => "models"),
    loras = useLibraryItems(() => "loras"),
    characters = useCharacters();
  return {
    character: (id) => characters.data?.find((c) => c.id === id)?.name,
    model: (id) => models.data?.find((m) => m.id === id)?.name || model(id),
    lora: (id) => loras.data?.find((l) => l.id === id)?.name ?? id,
  };
}

const pick = (all: Record<string, string>, labels: string[]) =>
  Object.keys(all).filter((k) => labels.includes(all[k]));

/** Chosen names as removable chips, then what adds more. */
function NameChips(props: {
  label: string;
  value: string[];
  name: (v: string) => string;
  onChange: (v: string[]) => void;
  children: JSX.Element;
}) {
  return (
    <Labelled label={props.label}>
      <div class="flex flex-wrap items-center gap-2">
        <For each={props.value}>
          {(v) => (
            <Chip
              removeLabel={`Remove ${props.name(v)}`}
              onRemove={() => props.onChange(props.value.filter((x) => x !== v))}
            >
              {props.name(v)}
            </Chip>
          )}
        </For>
        {props.children}
      </div>
    </Labelled>
  );
}

/** Models, LoRAs or characters a project names: those chosen, and a searchable list that ticks them. */
export const NamePicker = (props: {
  label: string;
  value: string[];
  name: (v: string) => string;
  groups: (q: string) => (readonly [string, FamilyItem[]])[];
  onChange: (v: string[]) => void;
}) => (
  <NameChips label={props.label} value={props.value} name={props.name} onChange={props.onChange}>
    <PickerChip label={props.label} tall text={props.value.length ? "Choose" : "Any"}>
      {() => (
        <ManyPicker
          label={`Search ${props.label}`}
          groups={props.groups}
          id={(x) => x.id}
          value={props.value}
          onChange={props.onChange}
          empty="No Matches"
        >
          {(x) => <span class="block truncate">{x().name}</span>}
        </ManyPicker>
      )}
    </PickerChip>
  </NameChips>
);

/** The request settings a project's cards keep to; nothing chosen allows any value. */
export function ProjectLimits(props: {
  value: DreamConstraints;
  favourites: string[];
  onChange: (c: DreamConstraints) => void;
  onFavourites: (loras: string[]) => void;
}) {
  const me = useMe();
  const models = useModels();
  const recipes = useRecipes();
  const loras = useLibraryItems(() => "loras");
  const allowLoras = () => me.data?.access.features?.loras !== false;
  const limitNames = useLimitNames();
  const familyName = useDistinctFamilyName();
  const chosen = (kind: Kind) => c().resolutions?.[kind] ?? [];
  const setSizes = (kind: Kind, sizes: string[]) =>
    set({ resolutions: { ...c().resolutions, [kind]: sizes } });
  const sizes = (kind: Kind): MenuItem[] =>
    tiers(kind).map((t) => {
      const items = SHAPES[kind]
        .map((a) => ({ ...dimensions(a, t.pixels), aspect: a }))
        .filter((d) => !chosen(kind).includes(`${d.w}x${d.h}`))
        .map((d) => ({
          label: kind === "video" ? d.aspect : d.label,
          onSelect: () => setSizes(kind, [...chosen(kind), `${d.w}x${d.h}`]),
        }));
      return { label: t.name, items, disabled: !items.length };
    });
  const c = () => props.value;
  const set = (patch: Partial<DreamConstraints>) => props.onChange({ ...c(), ...patch });
  // The limit covers a project's clips too, so video models are offered beside image ones.
  const offered = () => pictureModels(models.data ?? [], c().models);
  /** Models A–Z under Fast and Quality, as every model picker lists them. */
  const modelGroups = (q: string) => familyGroups(offered().map(localModel), q);
  /** LoRAs A–Z under their base models' families; an unreviewed one only while it is chosen. */
  const loraGroups = (chosen: string[]) => (q: string) =>
    familyGroups(
      (loras.data ?? [])
        .filter((l) => chosen.includes(l.id) || !!l.reviewed)
        .map((l) => {
          const family = (l.data as { family?: string } | undefined)?.family;
          return { id: l.id, name: l.name, family: (family && familyName(family)) || "Other" };
        }),
      q,
    );
  /** Recipes A–Z by what they make, one that has lost its model or a LoRA saying it is unavailable. */
  const recipeGroups = (q: string) =>
    familyGroups(
      (recipes.data?.items ?? [])
        .filter((r) => r.kind === "image" || r.kind === "video")
        .map((r) => ({
          id: r.name,
          name: r.gone ? `${r.name} (Unavailable)` : r.name,
          family: r.kind === "video" ? "Video" : "Image",
        })),
      q,
    );
  const range = (key: string, bound: keyof DreamSpan, text: string) => {
    const next: DreamSpan = { ...c().ranges?.[key] };
    if (text.trim() === "" || Number.isNaN(Number(text))) delete next[bound];
    else next[bound] = Number(text);
    const ranges = { ...c().ranges, [key]: next };
    if (next.min === undefined && next.max === undefined) delete ranges[key];
    set({ ranges });
  };
  const transparent = () =>
    c().transparent === undefined ? "any" : c().transparent ? "on" : "off";
  return (
    <div class="space-y-4">
      <Labelled label="Aspects">
        <Chips
          label="Aspects"
          options={Object.values(ASPECTS)}
          value={(c().aspects ?? []).map((a) => ASPECTS[a]!)}
          onChange={(labels) => set({ aspects: pick(ASPECTS, labels) })}
        />
      </Labelled>
      <Show when={recipes.data?.items?.length || c().recipes?.length}>
        <NamePicker
          label="Recipes"
          value={c().recipes ?? []}
          name={(name) => name}
          groups={recipeGroups}
          onChange={(recipes) => set({ recipes })}
        />
      </Show>
      <Show when={offered().length}>
        <NamePicker
          label="Models"
          value={c().models ?? []}
          name={limitNames.model}
          groups={modelGroups}
          onChange={(models) => set({ models })}
        />
      </Show>
      <For each={KINDS}>
        {(kind) => (
          <NameChips
            label={kind === "image" ? "Image Resolutions" : "Video Resolutions"}
            value={chosen(kind)}
            name={(s) => askedSize(kind, s)}
            onChange={(v) => setSizes(kind, v)}
          >
            <Menu
              label={`Add ${kind === "image" ? "Image Resolutions" : "Video Resolutions"}`}
              placement="bottom-start"
              trigger={(p) => (
                <Button {...p} size="sm" variant="ghost" disabled={!sizes(kind).length}>
                  <Icon of={Plus} />
                  {chosen(kind).length ? "Add" : "Any"}
                </Button>
              )}
              items={sizes(kind)}
            />
          </NameChips>
        )}
      </For>
      <Show when={allowLoras()}>
        <NamePicker
          label="Preferred LoRAs"
          value={props.favourites}
          name={limitNames.lora}
          groups={loraGroups(props.favourites)}
          onChange={props.onFavourites}
        />
        <SwitchRow
          label="Use LoRAs"
          hint="Turn off to use none."
          checked={!c().noLoras}
          onChange={(on) => set({ noLoras: !on, loras: [] })}
        />
        <Reveal when={!c().noLoras}>
          <NamePicker
            label="Allowed LoRAs"
            value={c().loras ?? []}
            name={limitNames.lora}
            groups={loraGroups(c().loras ?? [])}
            onChange={(v) => set({ loras: v })}
          />
        </Reveal>
      </Show>
      <Labelled label="Transparency">
        <Segmented
          label="Transparency"
          value={transparent()}
          onChange={(v) => set({ transparent: v === "any" ? undefined : v === "on" })}
          options={[
            { value: "any", label: "Any" },
            { value: "off", label: "Off" },
            { value: "on", label: "On" },
          ]}
        />
      </Labelled>
      <div class="grid grid-cols-[1fr_5rem_5rem] items-center gap-2">
        <For each={RANGES}>
          {([key, label]) => (
            <>
              <span class="text-sm">{label}</span>
              <TextField
                label={`${label} Minimum`}
                hideLabel
                placeholder="Min"
                value={String(c().ranges?.[key]?.min ?? "")}
                onChange={(v) => range(key, "min", v)}
              />
              <TextField
                label={`${label} Maximum`}
                hideLabel
                placeholder="Max"
                value={String(c().ranges?.[key]?.max ?? "")}
                onChange={(v) => range(key, "max", v)}
              />
            </>
          )}
        </For>
      </div>
    </div>
  );
}
