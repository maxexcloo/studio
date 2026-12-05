// A Dream project's sheet: its switches, brief, pinned person, limits and stats, its results and
// the change log, whose latest change can be undone. Edit opens the editor.
import { router, useLocalSearchParams } from "expo-router";

import {
  type DreamProject,
  inputOf,
  useChanges,
  useProject,
  useProjectActions,
} from "@/data/dreamProjects";
import { useProjectResults } from "@/data/dreamViews";
import { dateLabel } from "@/data/settings";
import { Empty } from "@/ui/Empty";
import { confirm } from "@/ui/feedback";
import { FormView } from "@/ui/Form";
import { Header } from "@/ui/Header";
import { Loading } from "@/ui/Loading";
import { Screen } from "@/ui/Screen";
import type { Field, FormSection } from "@/ui/types";

import { limitRows } from "./projectFields";
import { ResultGrid } from "./ResultGrid";

const BY: Record<string, string> = { chat: "Chat", dream: "Dream", you: "You" };
const FIELDS: Record<string, string> = {
  animationTheme: "Animation Theme",
  archived: "Deleted",
  brief: "Brief",
  constraints: "Generation Limits",
  enabled: "Status",
  favoured: "Higher Priority",
  localTaste: "Contribute to Taste",
  name: "Name",
  person: "Pinned Person",
};

const value = (id: string, label: string, text: string | undefined): Field[] =>
  text ? [{ id, kind: "value", label, value: text }] : [];

function useSections(project: DreamProject): FormSection[] {
  const changes = useChanges(project.id).data?.changes ?? [];
  const { archive, save, undo } = useProjectActions();
  const set = (change: Partial<DreamProject>) =>
    save.mutate({ input: { ...inputOf(project), ...change }, project: project.id });
  const remove = async () => {
    const ok = await confirm({
      confirm: "Delete",
      message: `Delete ${project.name}? Chats using it keep going without it.`,
      title: "Delete Project",
    });
    if (ok) archive.mutate(project.id, { onSuccess: () => router.back() });
  };
  const { brief, stats } = project;
  const briefRows = [
    ...value("brief", "Brief", brief.description),
    ...value("style", "Style", brief.styles),
    ...value("avoid", "Avoid", brief.avoid),
    ...value("favourite-loras", "Favourite LoRAs", brief.loras?.join(", ")),
  ];
  const limits = limitRows(project.constraints).map(
    ([label, text]) => value(label, label, text)[0]!,
  );
  const latest = changes[0];
  return [
    {
      fields: [
        {
          description: "Dream generates image series for this project.",
          id: "enabled",
          kind: "toggle",
          label: "Enabled",
          onChange: (enabled) => set({ enabled }),
          value: project.enabled,
        },
        {
          description: "Gives this project twice as many Dream turns.",
          id: "favoured",
          kind: "toggle",
          label: "Higher Priority",
          onChange: (favoured) => set({ favoured }),
          value: project.favoured,
        },
        {
          description:
            "Let future verdicts teach your account-wide Taste. The project keeps its ratings either way.",
          id: "taste",
          kind: "toggle",
          label: "Contribute to Taste",
          onChange: (on) => set({ localTaste: !on }),
          value: !project.localTaste,
        },
      ],
      id: "status",
      title: "Status",
    },
    {
      fields: briefRows.length ? briefRows : [{ id: "none", kind: "note", text: "No brief yet." }],
      id: "brief",
      title: "Creative Brief",
    },
    {
      fields: [
        { id: "person", kind: "value", label: "Person", value: project.person || "Unpinned" },
        {
          id: "theme",
          kind: "value",
          label: "Animation Theme",
          value: project.animationTheme || "Automatic",
        },
      ],
      id: "pinned",
      title: "Pinned",
    },
    {
      fields: limits.length ? limits : [{ id: "none", kind: "note", text: "No limits set." }],
      id: "limits",
      title: "Generation Limits",
    },
    {
      fields: [
        ...value("kept", "Kept", String(stats.kept)),
        ...value("liked", "Liked", String(stats.liked)),
        ...value("discarded", "Discarded", String(stats.discarded)),
        ...value("missed", "Missed Brief", String(stats.missed)),
        ...value(
          "score",
          "Brief Score",
          stats.review === null ? "" : `${stats.review.toFixed(1)}/10`,
        ),
        ...value("share", "Project Turns", `${Math.round(stats.share * 100)}%`),
        {
          detail: String(project.cards),
          icon: "gallery",
          id: "results",
          kind: "link",
          label: "Results",
          onPress: () =>
            router.push({
              params: { id: String(project.id) },
              pathname: "/dream/results/[id]",
            } as never),
        },
      ],
      id: "stats",
      title: "Results",
    },
    {
      fields: changes.length
        ? changes.map((change, index): Field => {
            const label = [
              BY[change.by] ?? change.by,
              (change.fields ?? []).map((field) => FIELDS[field] ?? field).join(", "),
            ]
              .filter(Boolean)
              .join(" · ");
            const description = [dateLabel(change.at), change.why].filter(Boolean).join(" · ");
            return index === 0 && latest?.undoable
              ? {
                  action: { key: "undo", onPress: () => undo.mutate(project.id), title: "Undo" },
                  description,
                  id: String(change.version),
                  kind: "button",
                  label,
                }
              : { description, id: String(change.version), kind: "value", label };
          })
        : [{ id: "none", kind: "note", text: "No changes." }],
      id: "changes",
      title: "Changes",
    },
    {
      danger: true,
      fields: [
        {
          action: {
            destructive: true,
            key: "delete",
            onPress: () => void remove(),
            title: "Delete",
          },
          id: "delete",
          kind: "button",
          label: "Delete Project",
        },
      ],
      id: "danger",
      title: "Danger Zone",
    },
  ];
}

function Sheet({ project }: { project: DreamProject }) {
  return <FormView sections={useSections(project)} />;
}

export function DreamProjectScreen() {
  const id = Number(useLocalSearchParams<{ id: string }>().id);
  const project = useProject(id);
  return (
    <Screen below grouped>
      <Header
        action={{
          icon: "edit",
          key: "edit",
          onPress: () =>
            router.push({ params: { id: String(id) }, pathname: "/dream/edit/[id]" } as never),
          title: "Edit",
        }}
        title={project.data?.name ?? "Project"}
      />
      {project.data ? (
        <Sheet project={project.data} />
      ) : project.isError ? (
        <Empty
          action={{ key: "retry", onPress: () => void project.refetch(), title: "Retry" }}
          failed
          title="This project could not load."
        />
      ) : (
        <Loading />
      )}
    </Screen>
  );
}

export function DreamResultsScreen() {
  const id = Number(useLocalSearchParams<{ id: string }>().id);
  const name = useProject(id).data?.name;
  const { list, results } = useProjectResults(id);
  return (
    <Screen>
      <Header title={name ? `${name} Results` : "Results"} />
      <ResultGrid empty="No results." list={list} results={results} />
    </Screen>
  );
}
