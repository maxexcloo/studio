// Create: the newest run large at the top, older runs compact below, live progress from account
// events and the composer docked at the bottom.
import { useRef } from "react";
import { FlatList, StyleSheet, View } from "react-native";
import { useFeed } from "studio-web";

import { FailedRuns } from "@/components/FailedRuns";
import { Run } from "@/components/Run";
import { Composer } from "@/compose/Composer";
import { useProfiles } from "@/data/compose";
import { colours, columnWidth } from "@/theme";
import { Empty } from "@/ui/Empty";
import { useInsets } from "@/ui/insets";
import { Loading } from "@/ui/Loading";

/** Room for the floating composer under the last run. */
const DOCK = 140;

export default function Create() {
  const feed = useFeed();
  const { profiles } = useProfiles();
  const insets = useInsets();
  const list = useRef<FlatList>(null);
  const names = new Map(profiles.map((profile) => [profile.id, profile.name]));

  return (
    <View style={styles.screen}>
      <FlatList
        ref={list}
        contentContainerStyle={[styles.list, { paddingBottom: DOCK + insets.bottom }]}
        contentInset={{ top: insets.top }}
        contentOffset={{ x: 0, y: -insets.top }}
        data={feed.entries}
        keyboardDismissMode="on-drag"
        keyExtractor={(entry) => String(entry.job.id)}
        ListHeaderComponent={<FailedRuns />}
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
          <Run entry={item} lead={index === 0} name={names.get(item.job.model) ?? item.job.model} />
        )}
        scrollIndicatorInsets={{ top: insets.top }}
      />
      <Composer
        onSubmitted={() => list.current?.scrollToOffset({ animated: true, offset: -insets.top })}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  list: {
    alignSelf: "center",
    flexGrow: 1,
    gap: 28,
    maxWidth: columnWidth,
    paddingHorizontal: 16,
    paddingTop: 20,
    width: "100%",
  },
  screen: { backgroundColor: colours.background, flex: 1 },
});
