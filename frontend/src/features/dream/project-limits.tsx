import { Plus } from "lucide";
import { For, Show } from "solid-js";

import type { DreamConstraints, DreamSpan } from "../../api/types.gen";
import { collate } from "../../lib/sort";
import { useLibraryItems } from "../../queries/library";
import { useModelNameOrId, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Chip, Chips } from "../../ui/chips";
import { Labelled } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { byFamily } from "../../ui/menu-items";
import { Reveal } from "../../ui/reveal";
import { Segmented } from "../../ui/segmented";
import { SwitchRow } from "../../ui/switch";
import { TextField } from "../../ui/text-field";
import { ASPECTS as SHAPES, dimensions, tiers } from "../composer/profile";
import { ASPECTS, RANGES, type LimitNames } from "./limits";

const KINDS = ["image", "video"] as const;
type Kind = (typeof KINDS)[number];

/** Names models and LoRAs by their records, as limits show them. */
export function useLimitNames(): LimitNames {
  const model = useModelNameOrId(),
    loras = useLibraryItems(() => "loras");
  return {
    model,
    lora: (id) => loras.data?.find((l) => l.id === id)?.name ?? id,
  };
}

const pick = (all: Record<string, string>, labels: string[]) =>
  Object.keys(all).filter((k) => labels.includes(all[k]));

/** Chosen names as removable chips, with an Add menu for more. */
function NameChips(props: {
  label: string;
  value: string[];
  items: MenuItem[];
  name?: (v: string) => string;
  onChange: (v: string[]) => void;
}) {
  return (
    <Labelled label={props.label}>
      <div class="flex flex-wrap items-center gap-2">
        <For each={props.value}>
          {(v) => (
            <Chip
              removeLabel={`Remove ${props.name?.(v) ?? v}`}
              onRemove={() => props.onChange(props.value.filter((x) => x !== v))}
            >
              {props.name?.(v) ?? v}
            </Chip>
          )}
        </For>
        <Menu
          label={`Add ${props.label}`}
          placement="bottom-start"
          trigger={(p) => (
            <Button {...p} size="sm" variant="ghost" disabled={!props.items.length}>
              <Icon of={Plus} />
              {props.value.length ? "Add" : "Any"}
            </Button>
          )}
          items={props.items}
        />
      </div>
    </Labelled>
  );
}

/** The request settings a project's cards keep to; nothing chosen allows any value. */
export function ProjectLimits(props: {
  value: DreamConstraints;
  favourites: string[];
  onChange: (c: DreamConstraints) => void;
  onFavourites: (loras: string[]) => void;
}) {
  const models = useModels();
  const loras = useLibraryItems(() => "loras");
  const limitNames = useLimitNames();
  const loraItems = (have: string[], add: (v: string[]) => void): MenuItem[] =>
    (loras.data ?? [])
      .filter((l) => !have.includes(l.id) && (!l.version || !!l.reviewed))
      .map((l) => ({ label: l.name, onSelect: () => add([...have, l.id]) }))
      .sort((a, b) => collate(a.label, b.label));
  const chosen = (kind: Kind) => c().resolutions?.[kind] ?? [];
  const setSizes = (kind: Kind, sizes: string[]) =>
    set({ resolutions: { ...c().resolutions, [kind]: sizes } });
  const sizes = (kind: Kind): MenuItem[] =>
    tiers(kind).map((t) => {
      const items = SHAPES[kind]
        .map((a) => dimensions(a, t.pixels))
        .filter((d) => !chosen(kind).includes(`${d.w}x${d.h}`))
        .map((d) => ({
          label: d.label,
          onSelect: () => setSizes(kind, [...chosen(kind), `${d.w}x${d.h}`]),
        }));
      return { label: t.name, items, disabled: !items.length };
    });
  const c = () => props.value;
  const set = (patch: Partial<DreamConstraints>) => props.onChange({ ...c(), ...patch });
  // The limit covers a project's clips too, so video models are offered beside image ones.
  const offered = () =>
    (models.data ?? []).filter(
      (m) =>
        KINDS.includes(m.capabilities.kind as Kind) &&
        (!m.unreviewed || !!c().models?.includes(m.id)),
    );
  const names = () => Object.fromEntries(offered().map((m) => [m.id, m.name]));
  // The models' IDs under their families, as model menus list them.
  const families = () => {
    const out: [string, string[]][] = [];
    for (const m of byFamily(
      offered().map((m) => ({ ...m, family: m.familyName ?? "Other" })),
      (m) => m,
    ))
      if (m.section) out.push([m.section, [m.id]]);
      else out.at(-1)![1].push(m.id);
    return out;
  };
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
      <h3 class="text-xs text-muted">Generation Limits</h3>
      <Labelled label="Aspects">
        <Chips
          label="Aspects"
          options={Object.values(ASPECTS)}
          value={(c().aspects ?? []).map((a) => ASPECTS[a] ?? a)}
          onChange={(labels) => set({ aspects: pick(ASPECTS, labels) })}
        />
      </Labelled>
      <Show when={Object.keys(names()).length}>
        <Labelled label="Models">
          <For each={families()}>
            {([family, ids]) => (
              <>
                <p class="text-xs text-muted">{family}</p>
                <Chips
                  label={family}
                  options={ids.map((id) => names()[id]!)}
                  value={(c().models ?? [])
                    .filter((id) => ids.includes(id))
                    .map((id) => names()[id]!)}
                  onChange={(labels) =>
                    set({
                      models: [
                        ...(c().models ?? []).filter((id) => !ids.includes(id)),
                        ...ids.filter((id) => labels.includes(names()[id]!)),
                      ],
                    })
                  }
                />
              </>
            )}
          </For>
        </Labelled>
      </Show>
      <For each={KINDS}>
        {(kind) => (
          <NameChips
            label={kind === "image" ? "Image Resolutions" : "Video Resolutions"}
            value={chosen(kind)}
            name={(s) => s.replace("x", " × ")}
            items={sizes(kind)}
            onChange={(v) => setSizes(kind, v)}
          />
        )}
      </For>
      <NameChips
        label="Preferred LoRAs"
        value={props.favourites}
        name={limitNames.lora}
        items={loraItems(props.favourites, props.onFavourites)}
        onChange={props.onFavourites}
      />
      <SwitchRow
        label="Use LoRAs"
        hint="Turn off to use none."
        checked={!c().noLoras}
        onChange={(on) => set({ noLoras: !on, loras: [] })}
      />
      <Reveal when={!c().noLoras}>
        <NameChips
          label="Allowed LoRAs"
          value={c().loras ?? []}
          name={limitNames.lora}
          items={loraItems(c().loras ?? [], (v) => set({ loras: v }))}
          onChange={(v) => set({ loras: v })}
        />
      </Reveal>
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
      <div class="grid grid-cols-[1fr_5rem_5rem] items-end gap-2">
        <For each={RANGES}>
          {([key, label]) => (
            <>
              <span class="pb-2.5 text-sm">{label}</span>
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
