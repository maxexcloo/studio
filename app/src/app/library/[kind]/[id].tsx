// One Library record as a form: its name and description, then the fields its kind defines.
// Saving sends the version it was loaded at, so a change made elsewhere since is refused rather
// than overwritten. Shared kinds are read-only for everyone but administrators.
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { type Data, formFor, merged, otherOf, otherSection, withOther } from "@/components/library";
import {
  KINDS,
  type LibraryEntry,
  useDeleteEntry,
  useEntry,
  useFormContext,
  useKinds,
  useSaveEntry,
} from "@/data/library";
import { colours } from "@/theme";
import { Empty } from "@/ui/Empty";
import { confirm, notify } from "@/ui/feedback";
import { FormView } from "@/ui/Form";
import { Header } from "@/ui/Header";
import { useInsets } from "@/ui/insets";
import type { Field, FormSection } from "@/ui/types";

type Record = Pick<LibraryEntry, "description" | "id" | "name" | "uncensored">;
type Params = { id: string; kind: string; model?: string };

export default function EntryScreen() {
  const { id, kind, model } = useLocalSearchParams<Params>();
  const fresh = id === "new";
  const entry = useEntry(kind, fresh ? "" : id);
  const { admin, editable } = useKinds();
  const save = useSaveEntry();
  const remove = useDeleteEntry();
  const insets = useInsets();
  const form = formFor(kind);
  const loaded = fresh ? undefined : entry.data;
  const [edits, setEdits] = useState<Partial<Record>>({});
  const [data, setData] = useState<Data | null>(null);
  const [other, setOther] = useState<string | null>(null);
  const base: Data = loaded ? ((loaded.data ?? {}) as Data) : (form.initial ?? {});
  const current = data ?? base;
  const record: Record = {
    description: loaded?.description ?? "",
    id: loaded?.id ?? (fresh && model ? model : ""),
    name: loaded?.name ?? (fresh && model ? model : ""),
    uncensored: loaded?.uncensored ?? false,
    ...edits,
  };
  const canEdit = editable(kind);
  const title =
    KINDS.find((each) => each.kind === kind)?.title ?? (kind === "models" ? "Models" : "Library");
  const noun = title.replace(/s$/, "");
  const context = useFormContext(typeof current.model === "string" ? current.model : "");

  const change = (patch: Partial<Record>) => setEdits((previous) => ({ ...previous, ...patch }));
  const submit = () => {
    const merged = withOther(current, form.keys, other);
    if (!merged) return notify("Other Fields must be valid JSON.", "warning");
    const body = { ...record, data: merged, kind, version: loaded?.version ?? 0 };
    save.mutate(body as LibraryEntry, {
      onSuccess: (saved) => {
        notify("Saved", "success");
        setEdits({});
        setData(null);
        setOther(null);
        if (fresh) router.setParams({ id: saved.id, model: undefined });
      },
    });
  };
  const destroy = async () => {
    if (!loaded) return;
    const ok = await confirm({ confirm: "Delete", message: loaded.name, title: `Delete ${noun}` });
    if (ok)
      remove.mutate(loaded, {
        onSuccess: () => router.back(),
      });
  };

  const identity: Field[] = [
    ...(fresh
      ? [
          {
            id: "id",
            kind: "text" as const,
            label: kind === "models" ? "Radiance Model" : "ID",
            onChange: (value: string) => change({ id: value }),
            placeholder: kind === "models" ? "Model ID in Radiance" : "lowercase-name",
            value: record.id,
          },
        ]
      : []),
    {
      id: "name",
      kind: "text",
      label: "Name",
      onChange: (name) => change({ name }),
      placeholder: "Name",
      value: record.name,
    },
    {
      id: "description",
      kind: "text",
      label: "Description",
      multiline: true,
      onChange: (description) => change({ description }),
      placeholder: "What it is for",
      value: record.description,
    },
    ...(admin
      ? [
          {
            description: "Shown only to accounts allowed uncensored models",
            id: "uncensored",
            kind: "toggle" as const,
            label: "Uncensored",
            onChange: (uncensored: boolean) => change({ uncensored }),
            value: record.uncensored,
          },
        ]
      : []),
  ];
  const sections: FormSection[] = [
    { fields: identity, id: "record" },
    ...form.sections(current, (patch) => setData(merged(current, patch)), context),
    ...otherSection(otherOf(current, form.keys), other, setOther),
    ...(loaded && canEdit
      ? [
          {
            danger: true,
            fields: [
              {
                action: {
                  destructive: true,
                  key: "delete",
                  onPress: () => void destroy(),
                  title: "Delete",
                },
                id: "delete",
                kind: "button" as const,
                label: `Delete ${noun}`,
              },
            ],
            id: "danger",
            title: "Danger Zone",
          },
        ]
      : []),
  ];

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <Header
        action={
          canEdit ? { icon: "check", key: "save", onPress: submit, title: "Save" } : undefined
        }
        title={fresh ? `New ${noun}` : record.name || id}
      />
      {!fresh && entry.isError ? (
        <Empty
          action={{ key: "retry", onPress: () => void entry.refetch(), title: "Retry" }}
          failed
          title="This record could not load."
        />
      ) : fresh || loaded ? (
        <FormView sections={canEdit ? sections : readOnly(sections)} />
      ) : null}
    </View>
  );
}

/** Shared records a member may read but not change: every row shows its value only. */
function readOnly(sections: FormSection[]): FormSection[] {
  return sections.map((section) => ({
    ...section,
    fields: section.fields.flatMap((field): Field[] => {
      if (field.kind === "text")
        return [{ id: field.id, kind: "value", label: field.label, value: field.value || "—" }];
      if (field.kind === "toggle")
        return [
          { id: field.id, kind: "value", label: field.label, value: field.value ? "On" : "Off" },
        ];
      if (field.kind === "choice")
        return [
          {
            id: field.id,
            kind: "value",
            label: field.label,
            value: field.options.find((option) => option.value === field.value)?.label ?? "—",
          },
        ];
      if (field.kind === "number")
        return [{ id: field.id, kind: "value", label: field.label, value: String(field.value) }];
      if (field.kind === "menu" || field.kind === "button") return [];
      return [field];
    }),
  }));
}

const styles = StyleSheet.create({ screen: { backgroundColor: colours.grouped, flex: 1 } });
