import { MultiSelect, NumberInput, SegmentedControl, Switch } from "@mantine/core";
import type { DreamConstraints, DreamSpan } from "studio-web/types";

import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { useLoraCatalogue } from "../generation/composer/loraData";
import { modelGroups, useProfiles } from "../generation/composer/models";
import { aspects, resolutions, sizeLabel, sizeOf } from "../generation/composer/size";
import { aspectLabels, maxNames, rangeFields, resolutionLabel } from "./ProjectFields";

type Choice = { value: string; label: string };
type Data = (Choice | { group: string; items: Choice[] })[];

const sizes: Data = (["image", "video"] as const).map((kind) => ({
  group: kind === "image" ? "Images" : "Videos",
  items: resolutions[kind].flatMap((resolution) =>
    aspects[kind].map((aspect) => {
      const size = sizeOf(aspect, resolution);
      return { value: size, label: sizeLabel(size, kind) };
    }),
  ),
}));

function Pick({
  label,
  value = [],
  data,
  labelOf = (each: string) => each,
  onChange,
}: {
  label: string;
  value?: string[];
  data: Data;
  labelOf?: (value: string) => string;
  onChange: (value: string[]) => void;
}) {
  // A saved value no list offers any longer stays choosable, so it can be removed.
  const offered = new Set(
    data.flatMap((entry) => ("group" in entry ? entry.items : [entry])).map((each) => each.value),
  );
  const missing = value
    .filter((each) => !offered.has(each))
    .map((each) => ({ value: each, label: labelOf(each) }));
  return (
    <SettingRow label={label} wide>
      <MultiSelect
        aria-label={label}
        placeholder={value.length ? undefined : "Any"}
        searchable
        nothingFoundMessage="No matches."
        maxValues={maxNames}
        comboboxProps={{ withinPortal: false }}
        data={[...data, ...missing]}
        value={value}
        onChange={onChange}
        flex={1}
      />
    </SettingRow>
  );
}

function RangeRow({
  label,
  range = {},
  onChange,
}: {
  label: string;
  range?: DreamSpan;
  onChange: (range: DreamSpan) => void;
}) {
  const bound = (key: keyof DreamSpan) => (
    <NumberInput
      aria-label={`${label} ${key === "min" ? "Minimum" : "Maximum"}`}
      placeholder={key === "min" ? "Min" : "Max"}
      w={88}
      size="xs"
      min={0}
      max={10000}
      decimalScale={2}
      value={range[key] ?? ""}
      onChange={(value) => {
        const next = { ...range };
        if (typeof value === "number") next[key] = value;
        else delete next[key];
        onChange(next);
      }}
    />
  );
  return (
    <SettingRow label={label}>
      {bound("min")}
      {bound("max")}
    </SettingRow>
  );
}

/** The request settings a project's cards keep to; an empty list allows any value. */
export function ProjectLimits({
  constraints: c,
  favourites = [],
  onChange,
  onFavourites,
}: {
  constraints: DreamConstraints;
  favourites?: string[];
  onChange: (constraints: DreamConstraints) => void;
  onFavourites: (loras: string[]) => void;
}) {
  const { profiles } = useProfiles();
  const catalogue = useLoraCatalogue();
  const set = (patch: Partial<DreamConstraints>) => onChange({ ...c, ...patch });
  const loras = [...catalogue].map(([id, info]) => ({ value: id, label: info.name || id }));
  const models = modelGroups.flatMap((group) => {
    const items = profiles
      .filter((profile) => profile.group === group)
      .map((profile) => ({ value: profile.id, label: profile.name }));
    return items.length ? [{ group, items }] : [];
  });
  const transparent = c.transparent === undefined ? "any" : c.transparent ? "on" : "off";
  return (
    <SettingGroup title="Generation Limits">
      <Pick
        label="Aspects"
        value={c.aspects}
        data={Object.entries(aspectLabels).map(([value, label]) => ({ value, label }))}
        onChange={(aspects) => set({ aspects })}
      />
      <Pick label="Favourite LoRAs" value={favourites} data={loras} onChange={onFavourites} />
      <SettingRow label="LoRAs" description="Off runs none.">
        <Switch
          aria-label="Use LoRAs"
          checked={!c.noLoras}
          onChange={(event) => set({ noLoras: !event.currentTarget.checked, loras: [] })}
        />
      </SettingRow>
      {!c.noLoras && (
        <Pick
          label="Allowed LoRAs"
          value={c.loras}
          data={loras}
          onChange={(names) => set({ loras: names })}
        />
      )}
      <Pick
        label="Models"
        value={c.models}
        data={models}
        onChange={(ids) => set({ models: ids })}
      />
      <Pick
        label="Resolutions"
        value={c.resolutions}
        data={sizes}
        labelOf={resolutionLabel}
        onChange={(values) => set({ resolutions: values })}
      />
      {(c.transparent !== undefined || profiles.some((profile) => profile.transparent)) && (
        <SettingRow label="Transparency" wide>
          <SegmentedControl
            aria-label="Transparency"
            fullWidth
            data={[
              { value: "any", label: "Any" },
              { value: "off", label: "Off" },
              { value: "on", label: "On" },
            ]}
            value={transparent}
            onChange={(value) => set({ transparent: value === "any" ? undefined : value === "on" })}
          />
        </SettingRow>
      )}
      {rangeFields.map(([key, label]) => (
        <RangeRow
          key={key}
          label={label}
          range={c.ranges?.[key]}
          onChange={(range) => {
            const ranges = { ...c.ranges, [key]: range };
            if (range.min === undefined && range.max === undefined) delete ranges[key];
            set({ ranges });
          }}
        />
      ))}
    </SettingGroup>
  );
}
