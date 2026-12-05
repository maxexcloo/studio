// Where Work Runs: each kind's default model, where Dream runs and how long a new clip starts.
// Each choice applies at once.
import { useQuery } from "@tanstack/react-query";
import { queries } from "studio-web";

import { useMe } from "@/data/settings";
import { useWork, type Work } from "@/data/studioAdmin";
import { Empty } from "@/ui/Empty";
import { FormView } from "@/ui/Form";
import { Loading } from "@/ui/Loading";
import type { Field, Option } from "@/ui/types";

type Card = { capabilities?: { chat?: boolean; image_edit?: boolean }; parent?: string };
type ModelKind = "edit" | "image" | "text" | "video";
type Backend = NonNullable<Work["dreamImageBackend"]>;

const KINDS: [ModelKind, keyof Work, string][] = [
  ["image", "imageModel", "Images"],
  ["edit", "editModel", "Edits"],
  ["video", "videoModel", "Videos"],
  ["text", "textModel", "Text"],
];

const BACKENDS: Option[] = [
  { label: "Radiance", value: "radiance" },
  { label: "Cloud", value: "cloud" },
];

const SECONDS: Option[] = [
  { label: "Model's Own", value: "0" },
  ...[5, 8, 10, 15].map((seconds) => ({ label: `${seconds} Seconds`, value: String(seconds) })),
];

/** Radiance's models by the kind of work they take; LoRA adapters are not models. */
function useModelsByKind() {
  const models = useQuery(queries.models()).data?.data ?? [];
  const of = (kind: ModelKind) =>
    models
      .filter(({ capabilities, card }) => {
        const raw = (card ?? {}) as Card;
        if (raw.parent) return false;
        if (kind === "text") return raw.capabilities?.chat === true;
        if (kind === "edit") return capabilities.kind === "image" && !!raw.capabilities?.image_edit;
        return capabilities.kind === kind;
      })
      .map(({ id }) => id);
  return of;
}

export default function WorkDefaults() {
  const { current, save } = useWork();
  const plugins = useMe().data?.enabledPlugins ?? [];
  const modelsOf = useModelsByKind();
  const work = current.data;
  if (current.isError)
    return (
      <Empty
        action={{ key: "retry", onPress: () => void current.refetch(), title: "Retry" }}
        failed
        title="Where Work Runs could not load."
      />
    );
  if (!work) return <Loading />;
  const change = (patch: Partial<Work>) => save.mutate({ ...work, ...patch });

  const models: Field[] = KINDS.map(([kind, key, label]) => {
    const value = String(work[key]);
    const ids = modelsOf(kind);
    // A saved model Radiance no longer lists stays choosable, so the row shows what is set.
    if (value && !ids.includes(value)) ids.unshift(value);
    return {
      id: key,
      kind: "choice",
      label,
      onChange: (model) => change({ [key]: model }),
      options: [{ label: "Not Set", value: "" }, ...ids.map((id) => ({ label: id, value: id }))],
      style: "menu",
      value,
    };
  });

  return (
    <FormView
      sections={[
        {
          fields: models,
          footer:
            "The composer, chats and Dream start with these. Not Set leaves the choice to each.",
          id: "models",
          title: "Default Models",
        },
        ...(plugins.includes("dream")
          ? [
              {
                fields: [
                  {
                    id: "dream-image",
                    kind: "choice" as const,
                    label: "Images",
                    onChange: (backend: string) =>
                      change({ dreamImageBackend: backend as Backend }),
                    options: BACKENDS,
                    style: "segmented" as const,
                    value: work.dreamImageBackend,
                  },
                  {
                    id: "dream-video",
                    kind: "choice" as const,
                    label: "Videos",
                    onChange: (backend: string) =>
                      change({ dreamVideoBackend: backend as Backend }),
                    options: BACKENDS,
                    style: "segmented" as const,
                    value: work.dreamVideoBackend,
                  },
                ],
                footer: "Where Dream makes new cards.",
                id: "dream",
                title: "Dream",
              },
            ]
          : []),
        {
          fields: [
            {
              id: "seconds",
              kind: "choice",
              label: "Starting Clip Length",
              onChange: (seconds) => change({ videoSeconds: Number(seconds) }),
              options: SECONDS,
              style: "menu",
              value: String(work.videoSeconds),
            },
          ],
          id: "video",
          title: "Videos",
        },
      ]}
    />
  );
}
