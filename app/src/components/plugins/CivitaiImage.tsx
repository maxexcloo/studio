// A Civitai image or video with the settings it was made with. Recreate takes its own prompt into
// the composer; Describe Image has a vision model write one from the picture.
import { useMutation } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { Linking, ScrollView, StyleSheet, View } from "react-native";

import {
  civitaiThumb,
  describeCivitai,
  metaOf,
  text,
  useCivitaiBookmarks,
  useCivitaiItem,
} from "@/data/civitai";
import { Button } from "@/ui/Button";
import { DetailList } from "@/ui/DetailList";
import { Empty } from "@/ui/Empty";
import { Header } from "@/ui/Header";
import { Loading } from "@/ui/Loading";
import { MediaTile } from "@/ui/MediaTile";
import { Screen } from "@/ui/Screen";

import { composeFrom } from "./compose";

/** Civitai's metadata names, in the order the viewer's details use. */
const ROWS: [string, string][] = [
  ["prompt", "Prompt"],
  ["negativePrompt", "Negative Prompt"],
  ["Model", "Model"],
  ["steps", "Steps"],
  ["cfgScale", "Guidance"],
  ["sampler", "Sampler"],
  ["seed", "Seed"],
];

export default function CivitaiImage() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const item = useCivitaiItem(id);
  const bookmarks = useCivitaiBookmarks();
  const describe = useMutation({ mutationFn: () => describeCivitai(Number(id)) });
  const saved = bookmarks.saved("media", Number(id));
  const data = item.data;
  const meta = data ? metaOf(data) : {};
  const prompt = text(meta.prompt);
  const rows = [
    ...ROWS.flatMap(([key, label]): [string, string][] =>
      text(meta[key]) ? [[label, text(meta[key])]] : [],
    ),
    ...(data
      ? ([
          ["Dimensions", `${data.width} × ${data.height}`],
          ["By", data.username],
        ] as [string, string][])
      : []),
  ];
  return (
    <Screen below grouped>
      <Header
        menu={{
          actions: [
            {
              icon: "bookmark",
              key: "save",
              onPress: () => bookmarks.toggle.mutate({ id: Number(id), kind: "media", saved }),
              selected: saved,
              title: "Saved",
            },
            ...(data
              ? [
                  {
                    icon: "share" as const,
                    key: "open",
                    onPress: () => void Linking.openURL(data.source),
                    title: "Open on Civitai",
                  },
                ]
              : []),
          ],
          label: "Image",
        }}
        title={data?.kind === "video" ? "Civitai Video" : "Civitai Image"}
      />
      {item.isError ? (
        <Empty
          action={{ key: "retry", onPress: () => void item.refetch(), title: "Retry" }}
          failed
          title="This image could not load."
        />
      ) : !data ? (
        <Loading />
      ) : (
        <ScrollView contentContainerStyle={styles.page}>
          <View
            style={[
              styles.media,
              { aspectRatio: data.width && data.height ? data.width / data.height : 1 },
            ]}
          >
            <MediaTile
              actions={[]}
              media={{
                id,
                kind: data.kind === "video" ? "video" : "image",
                thumb: civitaiThumb(data.url, 1200),
                title: prompt || data.username,
              }}
              style={StyleSheet.absoluteFill}
            />
          </View>
          <View style={styles.actions}>
            {prompt ? (
              <Button
                icon="vary"
                label="Recreate"
                onPress={() => composeFrom(prompt, text(meta.negativePrompt))}
                variant="prominent"
              />
            ) : null}
            {data.kind === "image" && (
              <Button
                disabled={describe.isPending}
                icon="ai"
                label="Describe Image"
                onPress={() =>
                  describe.mutate(undefined, {
                    onSuccess: (described) => composeFrom(described.prompt, described.negative),
                  })
                }
              />
            )}
          </View>
          <DetailList rows={rows} />
        </ScrollView>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  media: { alignSelf: "center", maxHeight: 560, maxWidth: "100%", width: 720 },
  page: { gap: 16, padding: 16 },
});
