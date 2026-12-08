import { Button, MultiSelect, Select, Switch, Text } from "@mantine/core";
import type { HttpapiAppSetting as Setting } from "studio-web/types";

import { NumberSetting } from "../../ui/NumberSetting";
import { ModelSelect } from "../generation/composer/ModelPicker";
import { modelName, type Profile } from "../generation/composer/models";
import type { Choice } from "./settingChoices";

type Value = Setting["value"];

/** A value as text, for settings without a control of their own. */
export function shown(setting: Setting) {
  const value = setting.value ?? setting.default;
  if (value === undefined || value === null) return "Not set";
  if (Array.isArray(value)) return value.length ? value.join(", ") : "None";
  if (typeof value === "boolean") return value ? "On" : "Off";
  return String(value);
}

const grouped = (choices: Choice[]) =>
  [...Map.groupBy(choices, (choice) => choice.group)].map(([group, items]) => ({
    group,
    items: items.map(({ value, label }) => ({ value, label })),
  }));

/**
 * A setting's control by its kind and the choices its source offers: a Switch, a number field, a
 * Select or MultiSelect of choices, or the value with Edit for free text and lists. A value set in
 * studio.yaml shows the same control, disabled.
 */
export function SettingControl({
  setting: s,
  label,
  choices,
  profiles,
  onSave,
  onEdit,
}: {
  setting: Setting;
  label: string;
  choices?: Choice[];
  /** The image or video models a single model setting picks from, as the composer shows them. */
  profiles?: Profile[];
  onSave: (value: Value) => void;
  onEdit: () => void;
}) {
  const locked = s.source === "file";
  if (profiles && s.kind === "text") {
    const value = typeof s.value === "string" ? s.value : null;
    return (
      <ModelSelect
        field
        name={label}
        profiles={profiles}
        value={value}
        disabled={locked}
        onChange={(profile) => onSave(profile.id)}
        onClear={locked ? undefined : () => onSave(null)}
        {...(!profiles.some((profile) => profile.id === value) && {
          label: value ? modelName(value) : "Not set",
        })}
      />
    );
  }
  if (s.kind === "switch")
    return (
      <Switch
        aria-label={label}
        checked={(s.value ?? s.default) === true}
        disabled={locked}
        onChange={(event) => onSave(event.currentTarget.checked)}
      />
    );
  if (s.kind === "number")
    return (
      <NumberSetting
        key={String(s.value)}
        label={label}
        value={Number(s.value ?? s.default ?? 0)}
        min={s.min ?? 0}
        max={s.max ?? Number.MAX_SAFE_INTEGER}
        disabled={locked}
        onSave={onSave}
      />
    );
  if (choices && s.kind === "list")
    return (
      <MultiSelect
        aria-label={label}
        data={grouped(choices)}
        value={Array.isArray(s.value) ? s.value.map(String) : []}
        placeholder={Array.isArray(s.value) && s.value.length ? undefined : "Not set"}
        searchable
        clearable={!locked}
        clearButtonProps={{ "aria-label": `Clear ${label}` }}
        disabled={locked}
        nothingFoundMessage="Nothing matches"
        onChange={(values) => onSave(values.length ? values : null)}
      />
    );
  if (choices)
    return (
      <Select
        aria-label={label}
        data={grouped(choices)}
        value={typeof s.value === "string" ? s.value : null}
        placeholder="Not set"
        searchable
        clearable={!locked}
        clearButtonProps={{ "aria-label": `Clear ${label}` }}
        disabled={locked}
        nothingFoundMessage="Nothing matches"
        onChange={(value) => onSave(value)}
      />
    );
  return (
    <>
      <Text
        size="sm"
        c={s.value === undefined ? "dimmed" : undefined}
        style={{ wordBreak: "break-all" }}
      >
        {shown(s)}
      </Text>
      <Button
        variant="default"
        size="compact-sm"
        aria-label={`Edit ${label}`}
        disabled={locked}
        onClick={onEdit}
      >
        Edit
      </Button>
    </>
  );
}
