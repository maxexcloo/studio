// Dream's pushed views: Review, Discards and History as result grids for images or videos, and
// This Week's summary.
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import type { DreamCard } from "studio-web";

import { type DreamKind, useCardNotes } from "@/data/dream";
import { useCardView, useHistory, useViewActions, type Result } from "@/data/dreamViews";
import { Caption } from "@/ui/Caption";
import { Empty } from "@/ui/Empty";
import { confirm, notify, prompt } from "@/ui/feedback";
import { Header } from "@/ui/Header";
import { Screen } from "@/ui/Screen";
import type { Action, MenuProps } from "@/ui/types";

import { ResultGrid } from "./ResultGrid";
import { Week } from "./Week";

const TITLES: Record<string, string> = {
  discards: "Discards",
  history: "History",
  review: "Review",
  week: "This Week",
};

const kindMenu = (kind: DreamKind, onChange: (kind: DreamKind) => void): MenuProps => ({
  actions: (["image", "video"] as const).map((value) => ({
    icon: value,
    key: value,
    onPress: () => onChange(value),
    selected: kind === value,
    title: value === "image" ? "Images" : "Videos",
  })),
  icon: kind,
  label: "Dream Media",
  picker: true,
});

function Review({ kind }: { kind: DreamKind }) {
  const { list, results } = useCardView("review", kind);
  const { undo } = useViewActions();
  const notes = useCardNotes();
  const writeNotes = async (card: DreamCard) => {
    const text = await prompt({
      confirm: "Save",
      placeholder: "What to remember about this card",
      title: "Card Notes",
      value: card.notes ?? "",
    });
    if (text !== null) notes.mutate({ card, text: text.trim() });
  };
  const actions = (result: Result): Action[] => [
    ...(result.card
      ? [
          {
            icon: "edit" as const,
            key: "notes",
            onPress: () => result.card && void writeNotes(result.card),
            title: result.card.notes ? "Edit Notes…" : "Add Notes…",
          },
        ]
      : []),
    ...(result.card?.status === "decided"
      ? [
          {
            icon: "undo" as const,
            key: "undo",
            onPress: () => result.card && undo.mutate(result.card),
            title: "Undo Verdict",
          },
        ]
      : []),
  ];
  return <ResultGrid actions={actions} empty="No cards yet." list={list} results={results} />;
}

function Discards({ kind }: { kind: DreamKind }) {
  const { list, results } = useCardView("discarded", kind);
  const { accept } = useViewActions();
  const actions = (result: Result): Action[] => [
    {
      icon: "check",
      key: "accept",
      onPress: () => accept.mutate(result.media, { onSuccess: () => notify("Accepted") }),
      title: "Accept",
    },
  ];
  return (
    <ResultGrid
      actions={actions}
      empty="No discards."
      header={<Caption text="Disliked results stay hidden until you delete them." />}
      list={list}
      results={results}
    />
  );
}

function History({ kind }: { kind: DreamKind }) {
  const { list, results } = useHistory(kind);
  return <ResultGrid empty="No retained activity." list={list} results={results} />;
}

export function DreamViewScreen() {
  const { view } = useLocalSearchParams<{ view: string }>();
  const [kind, setKind] = useState<DreamKind>("image");
  const { deleteAll } = useViewActions();
  const title = TITLES[view];
  const removeAll = async () => {
    const ok = await confirm({
      confirm: "Delete All",
      message: "Delete all discarded Dream images, videos and their files? This can’t be undone.",
      title: "Delete All Discards",
    });
    if (ok) deleteAll.mutate();
  };
  const body =
    view === "review" ? (
      <Review kind={kind} />
    ) : view === "discards" ? (
      <Discards kind={kind} />
    ) : view === "history" ? (
      <History kind={kind} />
    ) : view === "week" ? (
      <Week />
    ) : (
      <Empty title="This page is not available." />
    );
  return (
    <Screen>
      <Header
        action={
          view === "discards"
            ? {
                destructive: true,
                icon: "trash",
                key: "delete-all",
                onPress: () => void removeAll(),
                title: "Delete All",
              }
            : undefined
        }
        menu={view === "week" || !title ? undefined : kindMenu(kind, setKind)}
        title={title ?? "Dream"}
      />
      {body}
    </Screen>
  );
}
