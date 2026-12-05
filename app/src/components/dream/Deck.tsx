// Dream's space: the deck's first ready card on the dark stage, or why there is none, over Images
// and Videos tabs with their waiting counts (Photos keeps its views at the bottom too) and the
// Dream menu of views and settings.
import { router } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import type { DreamCard } from "studio-web";

import { useDeck, useDreamActions, useDreamOff, type DreamKind } from "@/data/dream";
import { useResetLimit } from "@/data/dreamSettings";
import { useMe } from "@/data/settings";
import { Empty } from "@/ui/Empty";
import { useInsets } from "@/ui/insets";
import { Menu } from "@/ui/Menu";
import { Segmented } from "@/ui/Segmented";
import { Stage } from "@/ui/Stage";
import type { Action, EmptyProps } from "@/ui/types";

import { DeckCard } from "./DeckCard";

const KINDS: [DreamKind, string][] = [
  ["image", "Images"],
  ["video", "Videos"],
];

const go = (pathname: string) => () => router.push(pathname as never);

function Waiting(props: EmptyProps) {
  return (
    <View style={styles.waiting}>
      <Empty {...props} icon="dream" />
    </View>
  );
}

export default function Deck() {
  const off = useDreamOff();
  const me = useMe().data;
  const [kind, setKind] = useState<DreamKind>("image");
  const { cards, current, failed, next, pending, state } = useDeck(kind, off === undefined);
  const actions = useDreamActions();
  const reset = useResetLimit();
  const insets = useInsets();
  // The cards judged here, newest last, for Undo.
  const [decided, setDecided] = useState<DreamCard[]>([]);
  const paused = state.data?.paused ?? false;

  const menu: Action[] = [
    { icon: "filter", key: "review", onPress: go("/dream/review"), title: "Review" },
    { icon: "history", key: "week", onPress: go("/dream/week"), title: "This Week" },
    { icon: "trash", key: "discards", onPress: go("/dream/discards"), title: "Discards" },
    { icon: "history", key: "history", onPress: go("/dream/history"), title: "History" },
    { icon: "bookmark", key: "projects", onPress: go("/dream/projects"), title: "Projects" },
    {
      key: "pause",
      onPress: () => actions.pause.mutate(!paused),
      title: paused ? "Resume Dream" : "Pause Dream",
    },
    { icon: "settings", key: "settings", onPress: go("/page/dream"), title: "Dream Settings" },
    ...(me?.enabledPlugins?.includes("taste")
      ? [{ icon: "like" as const, key: "taste", onPress: go("/page/taste"), title: "Taste" }]
      : []),
  ];
  const counts = state.data?.counts;
  const tabs = off === undefined && (
    <View style={styles.tabs}>
      <Segmented
        label="Dream Media"
        onChange={(value) => setKind(value as DreamKind)}
        options={KINDS.map(([value, label]) => ({
          label: counts ? `${label} (${counts[value].ready})` : label,
          value,
        }))}
        value={kind}
      />
      <Menu actions={menu} icon="dream" label="Dream" />
    </View>
  );

  const body = () => {
    if (off === "server") return <Waiting title="Dream is off on this server." />;
    if (off === "account") return <Waiting title="Dream is off for this account." />;
    if (off === "loading") return <Waiting title="Loading Dream." />;
    if (cards.isError || state.isError) {
      const retry = () => void Promise.all([cards.refetch(), state.refetch()]);
      return (
        <Waiting
          action={{ key: "retry", onPress: retry, title: "Retry" }}
          failed
          title="Dream could not load."
        />
      );
    }
    if (current)
      return (
        <DeckCard
          key={current.id}
          actions={actions}
          canUndo={decided.length > 0}
          card={current}
          next={next}
          onDecided={() => setDecided([...decided, current])}
          tabs={tabs}
          onUndo={() => {
            const last = decided.at(-1);
            if (!last) return;
            actions.undo.mutate(last);
            setDecided(decided.slice(0, -1));
          }}
        />
      );
    if (cards.isPending || state.isPending) return <Waiting title="Loading Dream." />;
    const { effective, error } = state.data;
    const quota = state.data[kind];
    if (error) return <Waiting failed title={error} />;
    if (!effective.enabled) return <Waiting title="Dream is off." />;
    if (paused)
      return (
        <Waiting
          action={{ key: "resume", onPress: () => actions.pause.mutate(false), title: "Resume" }}
          title="Dream is paused."
        />
      );
    if (failed > 0)
      return (
        <Waiting
          action={{ key: "retry", onPress: () => actions.retry.mutate(), title: "Retry" }}
          failed
          title={failed === 1 ? "A dream failed." : `${failed} dreams failed.`}
        />
      );
    if (pending > 0) return <Waiting title="Dreaming up the next card." />;
    if (quota.limit > 0 && quota.used >= quota.limit)
      return (
        <Waiting
          action={
            quota.hard && quota.admitted >= quota.ceiling
              ? undefined
              : { key: "reset", onPress: () => reset.mutate(kind), title: "Reset Limit" }
          }
          title="Today’s Dream allowance is used."
        />
      );
    return <Waiting title="Nothing new yet. Dream works when the queue is free." />;
  };

  const shown = body();
  return (
    <Stage>
      {shown}
      {!current && <View style={{ paddingBottom: insets.bottom + 12 }}>{tabs}</View>}
    </Stage>
  );
}

const styles = StyleSheet.create({
  tabs: {
    alignItems: "center",
    alignSelf: "center",
    flexDirection: "row",
    gap: 8,
    paddingBottom: 8,
    paddingHorizontal: 12,
  },
  waiting: { flex: 1, justifyContent: "center" },
});
