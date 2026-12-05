// This Week: what Dream kept and passed over the last seven days, what worked best, why results
// were passed and where Dream heads next. Top Kept rows open their result in the viewer.
import { router } from "expo-router";

import { PASS_REASONS } from "@/data/dream";
import { useWeek } from "@/data/dreamViews";
import { Empty } from "@/ui/Empty";
import { FormView } from "@/ui/Form";
import { Loading } from "@/ui/Loading";
import type { Field, FormSection } from "@/ui/types";

const REASONS: Record<string, string> = { ...Object.fromEntries(PASS_REASONS), skip: "No Reason" };
const GROUPS: [string, string][] = [
  ["models", "Models"],
  ["loras", "LoRAs"],
];

const rate = (kept: number, passed: number) =>
  `${Math.round((kept / Math.max(1, kept + passed)) * 100)}% (${kept} of ${kept + passed})`;

export function Week() {
  const week = useWeek();
  if (week.isPending) return <Loading />;
  if (week.isError)
    return (
      <Empty
        action={{ key: "retry", onPress: () => void week.refetch(), title: "Retry" }}
        failed
        title="This Week could not load."
      />
    );
  const { best, counts, highlights, kept, next, passed, reasons } = week.data;
  if (kept + passed === 0) return <Empty icon="dream" title="No verdicts this week." />;

  const worked: Field[] = GROUPS.flatMap(([group, label]) =>
    (best?.[group] ?? []).map((row) => ({
      description: label,
      id: `${group}:${row.name}`,
      kind: "value" as const,
      label: row.name,
      value: rate(row.kept, row.passed),
    })),
  );
  const sections: FormSection[] = [
    {
      fields: [
        { id: "kept", kind: "value", label: "Kept", value: String(kept) },
        { id: "passed", kind: "value", label: "Passed", value: String(passed) },
        ...(counts ?? []).map((row) => ({
          description: `${row.created} made · ${row.decided} decided`,
          id: row.kind,
          kind: "value" as const,
          label: row.kind === "video" ? "Videos Kept" : "Images Kept",
          value: String(row.kept),
        })),
      ],
      id: "summary",
      title: "This Week",
    },
    {
      fields: (highlights ?? []).map((result) => ({
        detail: result.kind === "video" ? "Video" : "Image",
        icon: result.kind === "video" ? ("video" as const) : ("image" as const),
        id: String(result.mediaId),
        kind: "link" as const,
        label: result.model,
        onPress: () =>
          router.push({ params: { id: String(result.mediaId) }, pathname: "/viewer/[id]" }),
      })),
      id: "top",
      title: "Top Kept",
    },
    {
      fields: worked.length ? worked : [{ id: "few", kind: "note", text: "Too few verdicts yet." }],
      id: "best",
      title: "Worked Best",
    },
    {
      fields: (reasons ?? []).map((row) => ({
        id: row.reason,
        kind: "value" as const,
        label: REASONS[row.reason] ?? row.reason,
        value: String(row.count),
      })),
      id: "reasons",
      title: "Passed Most",
    },
    {
      fields: [
        ...(next.models?.length
          ? [
              {
                id: "models",
                kind: "value" as const,
                label: "Models",
                value: next.models.join(", "),
              },
            ]
          : []),
        ...(next.projects?.length
          ? [
              {
                id: "projects",
                kind: "value" as const,
                label: "Projects",
                value: next.projects.join(", "),
              },
            ]
          : []),
        {
          id: "explore",
          kind: "value",
          label: "New Ideas Explored",
          value: `${Math.round(next.explore * 100)}%`,
        },
      ],
      id: "next",
      title: "Next",
    },
  ];
  return <FormView sections={sections.filter((section) => section.fields.length > 0)} />;
}
