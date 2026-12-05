// One Reddit post: each of its media with Import, then where it came from. Recreate needs a post
// with exactly one image.
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Linking, ScrollView, StyleSheet, View } from "react-native";

import { recreatable, usePost } from "@/data/reddit";
import { dateLabel } from "@/data/settings";
import { Button } from "@/ui/Button";
import { DetailList } from "@/ui/DetailList";
import { Empty } from "@/ui/Empty";
import { Header } from "@/ui/Header";
import { Loading } from "@/ui/Loading";
import { MediaTile } from "@/ui/MediaTile";
import { Screen } from "@/ui/Screen";

import { importMedia, recreateFrom } from "./redditActions";

export default function RedditPostScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const post = usePost(id);
  const [busy, setBusy] = useState(false);
  const data = post.data;
  const run = (work: () => Promise<unknown>) => {
    setBusy(true);
    void work().finally(() => setBusy(false));
  };
  return (
    <Screen below grouped>
      <Header title={data?.title ?? "Post"} />
      {post.isError ? (
        <Empty
          action={{ key: "retry", onPress: () => void post.refetch(), title: "Retry" }}
          failed
          title="This post could not load."
        />
      ) : !data ? (
        <Loading />
      ) : (
        <ScrollView contentContainerStyle={styles.page}>
          {(data.media ?? []).map((asset, index) => (
            <View key={asset.url} style={styles.item}>
              <View
                style={[
                  styles.media,
                  { aspectRatio: asset.width && asset.height ? asset.width / asset.height : 1 },
                ]}
              >
                <MediaTile
                  actions={[]}
                  media={{
                    id: `${data.id}-${index}`,
                    kind: asset.kind === "video" ? "video" : "image",
                    thumb: asset.url,
                    title: data.title,
                  }}
                  style={StyleSheet.absoluteFill}
                />
              </View>
              <View style={styles.actions}>
                <Button
                  disabled={busy}
                  icon="import"
                  label={asset.kind === "video" ? "Import Video" : "Import Image"}
                  onPress={() => run(() => importMedia(data, index))}
                />
              </View>
            </View>
          ))}
          <View style={styles.actions}>
            {recreatable(data) && (
              <Button
                disabled={busy}
                icon="vary"
                label="Recreate"
                onPress={() => run(() => recreateFrom(data))}
                variant="prominent"
              />
            )}
            <Button
              icon="share"
              label="Open on Reddit"
              onPress={() => void Linking.openURL(data.url)}
              variant="plain"
            />
          </View>
          <DetailList
            rows={[
              ["Title", data.title],
              ["Subreddit", `r/${data.subreddit}`],
              ["Author", `u/${data.author}`],
              ["Posted", dateLabel(data.createdAt)],
            ]}
          />
        </ScrollView>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  item: { gap: 8 },
  media: { alignSelf: "center", maxHeight: 560, maxWidth: "100%", width: 720 },
  page: { gap: 16, padding: 16 },
});
