// One Library record: its name, description and data as JSON. Saving sends the version it was
// loaded at, so a change made elsewhere since is refused rather than overwritten.
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import {
  KINDS,
  type LibraryEntry,
  useDeleteEntry,
  useEntry,
  useKinds,
  useSaveEntry,
} from "@/data/library";
import { colours } from "@/theme";
import { Empty } from "@/ui/Empty";
import { confirm, notify } from "@/ui/feedback";
import { FormView } from "@/ui/Form";
import { Header } from "@/ui/Header";
import { useInsets } from "@/ui/insets";
import type { FormSection } from "@/ui/types";

type Draft = Pick<LibraryEntry, "description" | "id" | "name" | "uncensored"> & { data: string };

const draftOf = (entry?: LibraryEntry): Draft => ({
  data: JSON.stringify(entry?.data ?? {}, null, 2),
  description: entry?.description ?? "",
  id: entry?.id ?? "",
  name: entry?.name ?? "",
  uncensored: entry?.uncensored ?? false,
});

function parse(text: string) {
  try {
    return { data: JSON.parse(text) as LibraryEntry["data"] };
  } catch {
    return { error: "Data must be valid JSON." };
  }
}

export default function EntryScreen() {
  const { id, kind } = useLocalSearchParams<{ id: string; kind: string }>();
  const fresh = id === "new";
  const entry = useEntry(kind, fresh ? "" : id);
  const { admin } = useKinds();
  const save = useSaveEntry();
  const remove = useDeleteEntry();
  const insets = useInsets();
  const [edits, setEdits] = useState<Partial<Draft>>({});
  const loaded = fresh ? undefined : entry.data;
  const draft = { ...draftOf(loaded), ...edits };
  const set = (change: Partial<Draft>) => setEdits((previous) => ({ ...previous, ...change }));
  const title = KINDS.find((each) => each.kind === kind)?.title ?? "Library";

  const submit = () => {
    const parsed = parse(draft.data);
    if (parsed.error !== undefined) return notify(parsed.error, "warning");
    const record = { ...draft, data: parsed.data, kind, version: loaded?.version ?? 0 };
    save.mutate(record, {
      onError: (error) => notify(error.message, "warning"),
      onSuccess: (saved) => {
        notify("Saved", "success");
        setEdits({});
        if (fresh) router.setParams({ id: saved.id });
      },
    });
  };

  const sections: FormSection[] = [
    {
      fields: [
        ...(fresh
          ? [
              {
                id: "id",
                kind: "text" as const,
                label: "ID",
                onChange: (value: string) => set({ id: value }),
                placeholder: "lowercase-name",
                value: draft.id,
              },
            ]
          : []),
        {
          id: "name",
          kind: "text",
          label: "Name",
          onChange: (name) => set({ name }),
          placeholder: "Name",
          value: draft.name,
        },
        {
          id: "description",
          kind: "text",
          label: "Description",
          multiline: true,
          onChange: (description) => set({ description }),
          placeholder: "What it is for",
          value: draft.description,
        },
        ...(admin
          ? [
              {
                id: "uncensored",
                kind: "toggle" as const,
                label: "Uncensored",
                onChange: (uncensored: boolean) => set({ uncensored }),
                value: draft.uncensored,
              },
            ]
          : []),
      ],
      id: "record",
    },
    {
      fields: [
        {
          id: "data",
          kind: "text",
          label: "Data",
          multiline: true,
          onChange: (data) => set({ data }),
          placeholder: "{}",
          value: draft.data,
        },
      ],
      footer: "The record's settings as JSON.",
      id: "data",
      title: "Data",
    },
    ...(loaded
      ? [
          {
            danger: true,
            fields: [
              {
                action: {
                  destructive: true,
                  key: "delete",
                  onPress: async () => {
                    const ok = await confirm({
                      confirm: "Delete",
                      message: loaded.name,
                      title: `Delete ${title.replace(/s$/, "")}`,
                    });
                    if (ok)
                      remove.mutate(loaded, {
                        onError: (error) => notify(error.message, "warning"),
                        onSuccess: () => router.back(),
                      });
                  },
                  title: "Delete",
                },
                id: "delete",
                kind: "button" as const,
                label: "Delete Record",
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
        action={{ icon: "check", key: "save", onPress: submit, title: "Save" }}
        title={fresh ? `New ${title.replace(/s$/, "")}` : draft.name || id}
      />
      {!fresh && entry.isError ? (
        <Empty
          action={{ key: "retry", onPress: () => void entry.refetch(), title: "Retry" }}
          failed
          title="This record could not load."
        />
      ) : fresh || loaded ? (
        <FormView sections={sections} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({ screen: { backgroundColor: colours.grouped, flex: 1 } });
