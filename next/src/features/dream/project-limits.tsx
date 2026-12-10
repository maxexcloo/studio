import { Plus, X } from "lucide";
import { For, Show } from "solid-js";
import type { DreamConstraints, DreamSpan } from "studio-web/types";

import { useLibraryItems } from "../../queries/library";
import { useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Chips } from "../../ui/chips";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { Segmented } from "../../ui/segmented";
import { SwitchRow } from "../../ui/switch";
import { TextField } from "../../ui/text-field";
import { ASPECTS as SHAPES, dimensions, tiers } from "../composer/profile";
import { ASPECTS, RANGES } from "./limits";

const KINDS = ["image", "video"] as const;
type Kind = (typeof KINDS)[number];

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
    <div class="space-y-1.5">
      <span class="label">{props.label}</span>
      <div class="flex flex-wrap items-center gap-2">
        <For each={props.value}>
          {(v) => (
            <span class="chip chip--md chip--default gap-1">
              {props.name?.(v) ?? v}
              <button
                type="button"
                class="-mr-1 grid size-6 place-items-center rounded-full hover:bg-default"
                aria-label={`Remove ${props.name?.(v) ?? v}`}
                onClick={() => props.onChange(props.value.filter((x) => x !== v))}
              >
                <Icon of={X} class="size-3" />
              </button>
            </span>
          )}
        </For>
        <Menu
          label={`Add ${props.label}`}
          placement="bottom-start"
          trigger={(p) => (
            <Button {...p} size="sm" variant="ghost">
              <Icon of={Plus} class="size-4" />
              {props.value.length ? "Add" : "Any"}
            </Button>
          )}
          items={props.items}
        />
      </div>
    </div>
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
  const loraItems = (have: string[], add: (v: string[]) => void): MenuItem[] =>
    (loras.data ?? [])
      .filter((l) => !have.includes(l.id))
      .map((l) => ({ label: l.name, onSelect: () => add([...have, l.id]) }));
  const chosen = (kind: Kind) => c().resolutions?.[kind] ?? [];
  const setSizes = (kind: Kind, sizes: string[]) =>
    set({ resolutions: { ...c().resolutions, [kind]: sizes } });
  const sizes = (kind: Kind): MenuItem[] =>
    tiers(kind).map((t) => ({
      label: t.name,
      items: SHAPES[kind]
        .map((a) => dimensions(a, t.pixels))
        .filter((d) => !chosen(kind).includes(`${d.w}x${d.h}`))
        .map((d) => ({
          label: d.label,
          onSelect: () => setSizes(kind, [...chosen(kind), `${d.w}x${d.h}`]),
        })),
    }));
  const c = () => props.value;
  const set = (patch: Partial<DreamConstraints>) => props.onChange({ ...c(), ...patch });
  const names = () =>
    Object.fromEntries(
      (models.data ?? []).filter((m) => m.capabilities.kind === "image").map((m) => [m.id, m.name]),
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
      <h3 class="text-xs text-muted">Generation Limits</h3>
      <div class="space-y-1.5">
        <span class="label">Aspects</span>
        <Chips
          label="Aspects"
          options={Object.values(ASPECTS)}
          value={(c().aspects ?? []).map((a) => ASPECTS[a] ?? a)}
          onChange={(labels) => set({ aspects: pick(ASPECTS, labels) })}
        />
      </div>
      <Show when={Object.keys(names()).length}>
        <div class="space-y-1.5">
          <span class="label">Models</span>
          <Chips
            label="Models"
            options={Object.values(names())}
            value={(c().models ?? []).map((id) => names()[id] ?? id)}
            onChange={(labels) => set({ models: pick(names(), labels) })}
          />
        </div>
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
        label="Favourite LoRAs"
        value={props.favourites}
        items={loraItems(props.favourites, props.onFavourites)}
        onChange={props.onFavourites}
      />
      <SwitchRow
        label="Use LoRAs"
        hint="Off runs none."
        checked={!c().noLoras}
        onChange={(on) => set({ noLoras: !on, loras: [] })}
      />
      <Show when={!c().noLoras}>
        <NameChips
          label="Allowed LoRAs"
          value={c().loras ?? []}
          items={loraItems(c().loras ?? [], (v) => set({ loras: v }))}
          onChange={(v) => set({ loras: v })}
        />
      </Show>
      <div class="space-y-1.5">
        <span class="label">Transparency</span>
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
      </div>
      <div class="grid grid-cols-[1fr_5rem_5rem] items-end gap-2">
        <For each={RANGES}>
          {([key, label]) => (
            <>
              <span class="pb-2.5 text-sm">{label}</span>
              <TextField
                label={`${label} Minimum`}
                placeholder="Min"
                value={String(c().ranges?.[key]?.min ?? "")}
                onChange={(v) => range(key, "min", v)}
              />
              <TextField
                label={`${label} Maximum`}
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
