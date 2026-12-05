// Create: the newest run large at the top, older runs compact below, live progress from account
// events and the composer docked at the bottom.
import { lazy, Suspense, useRef } from "react";
import { FlatList, StyleSheet, View } from "react-native";
import { useFeed } from "studio-web";

import { Run } from "@/components/Run";
import { queueView, runActions } from "@/components/runMenu";
import { Composer } from "@/compose/Composer";
import { useProfiles } from "@/data/models";
import { useFailedJobs, useQueue } from "@/data/queue";
import { useRunControls } from "@/data/runs";
import { columnWidth } from "@/theme";
import { Empty } from "@/ui/Empty";
import { useInsets } from "@/ui/insets";
import { Loading } from "@/ui/Loading";
import { Screen } from "@/ui/Screen";

/** The failed-runs and active-runs lines load only once there is something to show. */
const FailedRuns = lazy(() => import("@/components/FailedRuns"));
const ActiveRuns = lazy(() => import("@/components/ActiveRuns"));

/** Room for the floating composer under the last run. */
const DOCK = 140;

export default function Create() {
  const feed = useFeed();
  // One queue read for every run: a waiting run can be held with the runs submitted beside it.
  const { holdGroup, state } = useQueue();
  const failed = useFailedJobs();
  const held = new Set(state.data?.heldGroups ?? []);
  const controls = useRunControls();
  const view = queueView(feed.entries);
  const active = feed.entries.filter(
    (entry) => entry.phase === "queued" || entry.phase === "running",
  );
  const running = active.filter((entry) => entry.phase === "running").map((entry) => entry.job.id);
  const { profiles } = useProfiles();
  const insets = useInsets();
  const list = useRef<FlatList>(null);
  const names = new Map(profiles.map((profile) => [profile.id, profile.name]));

  return (
    <Screen>
      <FlatList
        ref={list}
        contentContainerStyle={[styles.list, { paddingBottom: DOCK + insets.bottom }]}
        contentInset={{ top: insets.top }}
        contentOffset={{ x: 0, y: -insets.top }}
        data={feed.entries}
        keyboardDismissMode="on-drag"
        keyExtractor={(entry) => String(entry.job.id)}
        ListHeaderComponent={
          failed.jobs.length > 0 || active.length > 0 ? (
            <Suspense>
              <View style={styles.header}>
                {active.length > 0 && <ActiveRuns running={running} waiting={view.waiting} />}
                {failed.jobs.length > 0 && <FailedRuns />}
              </View>
            </Suspense>
          ) : undefined
        }
        ListEmptyComponent={
          feed.isError ? (
            <Empty
              action={{ key: "retry", onPress: () => void feed.refetch(), title: "Retry" }}
              failed
              title="Could not load your runs."
            />
          ) : feed.isPending ? (
            <Loading />
          ) : (
            <Empty icon="create" title="Describe what to make." />
          )
        }
        onEndReached={() =>
          feed.hasNextPage && !feed.isFetchingNextPage && void feed.fetchNextPage()
        }
        renderItem={({ index, item }) => (
          <Run
            actions={runActions(item, view, controls)}
            entry={item}
            held={held.has(item.job.groupId)}
            lead={index === 0}
            name={names.get(item.job.model) ?? item.job.model}
            onHold={
              holdGroup.isPending
                ? undefined
                : (on) => holdGroup.mutate({ group: item.job.groupId, held: on })
            }
          />
        )}
        scrollIndicatorInsets={{ top: insets.top }}
      />
      <Composer
        onSubmitted={() => list.current?.scrollToOffset({ animated: true, offset: -insets.top })}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: { gap: 8 },
  list: {
    alignSelf: "center",
    flexGrow: 1,
    gap: 28,
    maxWidth: columnWidth,
    paddingHorizontal: 16,
    paddingTop: 20,
    width: "100%",
  },
});
