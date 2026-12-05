// Library pages: the models Radiance serves with their state, then one page per record kind. Each
// record opens in its own pushed editor.
import { router } from "expo-router";

import { type LibraryEntry, useEntries, useKinds, useModels } from "@/data/library";
import { FormView } from "@/ui/Form";
import type { Field } from "@/ui/types";

import type { Page } from "./pages";

const open = (kind: string, id: string, model?: string) =>
  router.push({
    params: { id: id || "new", kind, ...(model ? { model } : {}) },
    pathname: "/library/[kind]/[id]",
  });

const recordRow = (entry: LibraryEntry): Field => ({
  detail: entry.uncensored ? "Uncensored" : undefined,
  id: `${entry.kind}/${entry.id}`,
  kind: "link",
  label: entry.name || entry.id,
  onPress: () => open(entry.kind, entry.id),
});

/** One kind's records, loaded only once its page opens. */
function Records({ kind, title }: { kind: string; title: string }) {
  const list = useEntries(kind);
  const { editable } = useKinds();
  const more: Field[] = list.hasNextPage
    ? [
        {
          action: { key: "more", onPress: () => void list.fetchNextPage(), title: "Show More" },
          id: "more",
          kind: "button",
        },
      ]
    : [];
  const footer = list.isError
    ? `${title} could not load.`
    : list.isSuccess && list.items.length === 0
      ? `No ${title.toLowerCase()} yet.`
      : undefined;
  return (
    <FormView
      sections={[
        { fields: [...list.items.map(recordRow), ...more], footer, id: kind },
        ...(editable(kind)
          ? [
              {
                fields: [
                  {
                    action: {
                      icon: "add" as const,
                      key: "new",
                      onPress: () => open(kind, ""),
                      title: "New",
                    },
                    id: "new",
                    kind: "button" as const,
                  },
                ],
                id: "new",
              },
            ]
          : []),
      ]}
    />
  );
}

/** Radiance's models with a status dot and label; each opens its Library record. */
function Models() {
  const models = useModels();
  const { admin } = useKinds();
  return (
    <FormView
      sections={[
        {
          fields: models.rows.map((row): Field =>
            row.record
              ? {
                  detail: row.label,
                  id: row.id,
                  kind: "link",
                  label: row.record.name || row.id,
                  onPress: () => open("models", row.id),
                  tone: row.tone,
                }
              : admin
                ? {
                    detail: row.label,
                    id: row.id,
                    kind: "link",
                    label: row.id,
                    onPress: () => open("models", "", row.id),
                    tone: row.tone,
                  }
                : { id: row.id, kind: "value", label: row.id, tone: row.tone, value: row.label },
          ),
          footer: models.isError
            ? "Radiance's models could not load."
            : models.isSuccess && models.rows.length === 0
              ? "Radiance serves no models."
              : admin
                ? "Open a model to set the defaults Studio sends with it."
                : undefined,
          id: "radiance",
        },
      ]}
    />
  );
}

export function useLibraryPages(): Page[] {
  const { kinds } = useKinds();
  return [
    { body: <Models />, group: "Generation", icon: "image", id: "models", title: "Models" },
    ...kinds.map(({ icon, kind, title }) => ({
      body: <Records kind={kind} title={title} />,
      group: "Records",
      icon,
      id: `library-${kind}`,
      title,
    })),
  ];
}
