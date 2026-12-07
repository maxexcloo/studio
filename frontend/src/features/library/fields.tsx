// Form fields over a record's data. Each edits its own keys and keeps every other key as it was;
// clearing a field removes its key, so the default it stands for applies.
import { NumberInput, TagsInput, TextInput } from "@mantine/core";
import { useState } from "react";
import type { JSONValue } from "studio-web/types";

import { TextBox } from "../../ui/TextBox";
import { type Data, textOf, wordsOf } from "./entries";
import type { FieldsProps } from "./RecordEditor";

/** The data with `key` set, or removed when `value` is empty. */
export function withValue(data: Data, key: string, value: JSONValue | undefined): Data {
  const next = { ...data };
  if (value === undefined || value === "" || (Array.isArray(value) && !value.length))
    delete next[key];
  else next[key] = value;
  return next;
}

type Field = { data: Data; onChange: (data: Data) => void; field: string; label: string };

export function TextField({
  data,
  onChange,
  field,
  label,
  description,
  placeholder,
  multiline = false,
  fill = false,
  required = false,
}: Field & {
  description?: string;
  placeholder?: string;
  multiline?: boolean;
  /** The dialog's main field (`TextBox` `fill`). */
  fill?: boolean;
  required?: boolean;
}) {
  const value = textOf(data[field]);
  const change = (text: string) => onChange(withValue(data, field, text));
  return multiline ? (
    <TextBox
      label={label}
      description={description}
      placeholder={placeholder}
      required={required}
      fill={fill}
      autosize
      minRows={3}
      value={value}
      onChange={change}
    />
  ) : (
    <TextInput
      label={label}
      description={description}
      placeholder={placeholder}
      required={required}
      value={value}
      onChange={(event) => change(event.currentTarget.value)}
    />
  );
}

export function NumberField({ data, onChange, field, label }: Field) {
  const value = data[field];
  return (
    <NumberInput
      label={label}
      placeholder="Default"
      value={typeof value === "number" ? value : ""}
      onChange={(number) =>
        onChange(withValue(data, field, typeof number === "number" ? number : undefined))
      }
    />
  );
}

export function WordsField({
  data,
  onChange,
  field,
  label,
  description,
}: Field & { description?: string }) {
  return (
    <TagsInput
      label={label}
      description={description}
      value={wordsOf(data[field])}
      onChange={(words) => onChange(withValue(data, field, words))}
    />
  );
}

/** Guides and instructions: the instruction a prompt writer follows. */
export function InstructionFields({ data, onChange }: FieldsProps) {
  return (
    <TextField
      data={data}
      onChange={onChange}
      field="instruction"
      label="Instruction"
      description="Written for the text model, in American English."
      multiline
      fill
      required
    />
  );
}

/** Everything the record holds as JSON, including keys the form doesn't show. */
export function DataJson({
  data,
  readOnly,
  onChange,
  onValid,
}: {
  data: Data;
  readOnly: boolean;
  onChange: (data: Data) => void;
  onValid: (valid: boolean) => void;
}) {
  const [text, setText] = useState(() => JSON.stringify(data, null, 2));
  const [invalid, setInvalid] = useState(false);
  return (
    <TextBox
      label="Data"
      description="Everything the record holds, including settings the form doesn't show."
      autosize
      minRows={12}
      maxRows={28}
      spellCheck={false}
      readOnly={readOnly}
      value={text}
      error={invalid ? "Enter a JSON object." : undefined}
      styles={{ input: { fontFamily: "monospace" } }}
      onChange={(next) => {
        setText(next);
        let parsed: unknown;
        try {
          parsed = JSON.parse(next);
        } catch {
          parsed = undefined;
        }
        const valid = Boolean(parsed) && typeof parsed === "object" && !Array.isArray(parsed);
        setInvalid(!valid);
        onValid(valid);
        if (valid) onChange(parsed as Data);
      }}
    />
  );
}
