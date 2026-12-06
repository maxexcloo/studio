import { titleCase } from "../../../shared/titles";
import { compareNames } from "../../ui/compareNames";
import { ChipOption, ChipSelect } from "./ChipSelect";

const brands: Record<string, string> = { deepseek: "DeepSeek", glm: "GLM", mimo: "MiMo" };
const titled = (word: string) => {
  const qwen = /^qwen(\d+(?:\.\d+)*)?$/i.exec(word);
  if (qwen) return qwen[1] ? `Qwen ${qwen[1]}` : "Qwen";
  if (/^i(?:q)?\d+[a-z]+$/i.test(word)) return `(${word.toUpperCase()})`;
  if (/^\d+(\.\d+)?[bm]$/i.test(word)) return word.toUpperCase();
  return brands[word] ?? titleCase(word);
};
/** A model ID's last part as people read it: "gemma-4-31b-heretic" reads "Gemma 4 31B Heretic". */
export const modelTitle = (id: string) => id.split("/").at(-1)!.split("-").map(titled).join(" ");
/** A gateway alias by its side and readable model name. */
export const textModelName = (id: string) => `${titled(id.split("/")[0])} · ${modelTitle(id)}`;

export function TextModelSelect({
  name,
  models,
  value,
  unset,
  clearable,
  onChange,
  disabled,
}: {
  name: string;
  models: string[];
  value: string | null;
  unset: string;
  clearable?: boolean;
  onChange: (value: string | null) => void;
  disabled?: boolean;
}) {
  const groups = ["cloud", "local"].flatMap((side) => {
    const items = models
      .filter((model) => model.startsWith(`${side}/`))
      .map((model) => ({ value: model, label: modelTitle(model) }))
      .sort((a, b) => compareNames(a.label, b.label));
    return items.length ? [{ group: titled(side), items }] : [];
  });
  return (
    <ChipSelect
      field
      name={name}
      searchable
      clearable={clearable}
      nothingFoundMessage="No matches."
      data={[...(clearable ? [] : [{ value: "", label: unset }]), ...groups]}
      value={value ?? (clearable ? null : "")}
      renderOption={({ option, checked }) => <ChipOption label={option.label} checked={checked} />}
      onChange={onChange}
      label={value ? textModelName(value) : unset}
      disabled={disabled}
    />
  );
}
