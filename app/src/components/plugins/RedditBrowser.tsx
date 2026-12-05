// Reddit: a feed's combined listing, one subreddit or one user's posts, or a search, in a grid.
// A post opens its media to import or recreate; a subreddit Reddit won't show says why.
import { router } from "expo-router";
import { useState } from "react";
import { Linking, ScrollView, StyleSheet, View } from "react-native";

import {
  coverOf,
  feedId,
  periodApplies,
  recreatable,
  type RedditBrowse,
  type RedditPost,
  type RedditSource,
  SORTS,
  useAvailability,
  useFeeds,
  usePosts,
} from "@/data/reddit";
import { useSettled } from "@/data/settled";
import { Caption } from "@/ui/Caption";
import { Empty } from "@/ui/Empty";
import { prompt } from "@/ui/feedback";
import { Header } from "@/ui/Header";
import { MediaGrid } from "@/ui/MediaGrid";
import { MediaTile } from "@/ui/MediaTile";
import { Menu } from "@/ui/Menu";
import { Screen } from "@/ui/Screen";
import type { Action, MenuProps } from "@/ui/types";
import { useDensity } from "@/ui/useDensity";
import { usePhone } from "@/ui/useWide";

import { importMedia, recreateFrom } from "./redditActions";
import { ListState, nextPageOf } from "./states";

const PERIODS: [string, string][] = [
  ["day", "Today"],
  ["week", "This Week"],
  ["month", "This Month"],
  ["year", "This Year"],
  ["all", "All Time"],
];
const title = (word: string) => word[0]!.toUpperCase() + word.slice(1);
const STATUS: Record<string, string> = {
  banned: "is banned",
  private: "is private",
  restricted: "is restricted",
};

export default function RedditBrowser() {
  const feeds = useFeeds();
  const density = useDensity();
  const phone = usePhone();
  const [browse, setBrowse] = useState<Omit<RedditBrowse, "source"> & { source?: RedditSource }>({
    period: "week",
    q: "",
    sort: "new",
  });
  // The first feed until another source is chosen.
  const first = feeds.items[0];
  const source: RedditSource | undefined =
    browse.source ?? (first ? { id: first.id, kind: "feed" } : undefined);
  const q = useSettled(browse.q);
  const posts = usePosts({ ...browse, q, source });
  const change = (next: Partial<RedditBrowse>) =>
    setBrowse((previous) => ({ ...previous, ...next }));
  const subreddit = source?.kind === "subreddit" ? source.name : undefined;
  const status = useAvailability(subreddit ? [subreddit] : [])[0]?.status;
  const feed =
    source?.kind === "feed" ? feeds.items.find((each) => each.id === source.id) : undefined;
  const name =
    feed?.name ??
    (source?.kind === "user" ? `u/${source.name}` : subreddit ? `r/${subreddit}` : "Reddit");

  const ask = async (kind: "subreddit" | "user") => {
    const answer = await prompt({
      confirm: "Open",
      placeholder: kind === "user" ? "Username" : "Subreddit",
      title: kind === "user" ? "Open User" : "Open Subreddit",
    });
    const value = answer?.trim().replace(/^\/?(r|u|user)\//i, "");
    if (value) change({ source: { kind, name: kind === "user" ? value : value.toLowerCase() } });
  };
  const saveAsFeed = async () => {
    if (!source || source.kind === "feed") return;
    const named = await prompt({ confirm: "Save", title: "Save as Feed", value: name });
    if (!named) return;
    const id = feedId(named);
    feeds.save.mutate(
      source.kind === "user"
        ? { id, name: named, subreddits: [], user: source.name }
        : { id, name: named, subreddits: [source.name] },
      { onSuccess: () => change({ source: { id, kind: "feed" } }) },
    );
  };

  const sources: MenuProps = {
    actions: [
      ...feeds.items.map((each) => ({
        key: each.id,
        onPress: () => change({ source: { id: each.id, kind: "feed" } }),
        selected: feed?.id === each.id,
        title: each.name,
      })),
      { icon: "add", key: "subreddit", onPress: () => void ask("subreddit"), title: "Subreddit…" },
      { icon: "person", key: "user", onPress: () => void ask("user"), title: "User…" },
    ],
    label: name,
    variant: "chip",
  };
  const sorts = SORTS.filter((sort) => sort !== "rising" || source?.kind !== "user");
  const chips: MenuProps[] = [
    sources,
    {
      actions: sorts.map((sort) => ({
        key: sort,
        onPress: () => change({ sort }),
        selected: browse.sort === sort,
        title: title(sort),
      })),
      label: title(browse.sort),
      picker: true,
      variant: "chip",
    },
    ...(periodApplies(browse.sort)
      ? [
          {
            actions: PERIODS.map(([period, label]) => ({
              key: period,
              onPress: () => change({ period }),
              selected: browse.period === period,
              title: label,
            })),
            label: PERIODS.find(([period]) => period === browse.period)?.[1] ?? "Period",
            picker: true,
            variant: "chip" as const,
          },
        ]
      : []),
  ];

  const header = (
    <View style={[styles.controls, { paddingHorizontal: phone ? 12 : 20 }]}>
      <ScrollView contentContainerStyle={styles.chips} horizontal>
        {chips.map((chip, index) => (
          <Menu key={index} {...chip} />
        ))}
      </ScrollView>
      {subreddit && status && STATUS[status] && (
        <Caption
          text={`r/${subreddit} ${STATUS[status]}, so Reddit shows nothing from it.`}
          tone="danger"
        />
      )}
    </View>
  );

  const tile = (post: RedditPost) => {
    const cover = coverOf(post);
    const actions: Action[] = [
      ...(post.media?.length
        ? [
            {
              icon: "import" as const,
              key: "import",
              onPress: () => void importMedia(post, 0),
              title: "Import",
            },
          ]
        : []),
      ...(recreatable(post)
        ? [
            {
              icon: "vary" as const,
              key: "recreate",
              onPress: () => void recreateFrom(post),
              title: "Recreate",
            },
          ]
        : []),
      {
        icon: "share",
        key: "open",
        onPress: () => void Linking.openURL(post.url),
        title: "Open on Reddit",
      },
    ];
    return (
      <MediaTile
        actions={actions}
        href={{ params: { id: post.id, kind: "posts" }, pathname: "/reddit/[kind]/[id]" }}
        media={{
          id: post.id,
          kind: cover?.kind === "video" ? "video" : "image",
          thumb: cover?.url ?? "",
          title: post.title,
        }}
        style={StyleSheet.absoluteFill}
      />
    );
  };

  const empty =
    !source && !posts.enabled ? (
      <Empty
        action={{ key: "subreddit", onPress: () => void ask("subreddit"), title: "Open Subreddit" }}
        title={feeds.isPending ? "Loading feeds…" : "No feeds yet."}
      />
    ) : (
      <ListState list={posts} noun="posts" />
    );

  return (
    <Screen>
      <Header
        menu={{
          actions: [
            ...(source && source.kind !== "feed"
              ? [
                  {
                    icon: "bookmark" as const,
                    key: "save",
                    onPress: () => void saveAsFeed(),
                    title: "Save as Feed",
                  },
                ]
              : []),
            {
              icon: "edit",
              key: "feeds",
              onPress: () =>
                router.push({ params: { id: "reddit-feeds" }, pathname: "/page/[id]" }),
              title: "Edit Feeds",
            },
          ],
          label: "Reddit",
        }}
        search={{
          onChange: (text) => change({ q: text }),
          placeholder: "Search Reddit",
          value: browse.q,
        }}
        title="Reddit"
      />
      <MediaGrid<RedditPost>
        columns={density.value}
        empty={empty}
        header={header}
        keyOf={(post) => post.id}
        onColumnsChange={density.onChange}
        onEndReached={nextPageOf(posts)}
        renderItem={tile}
        sections={posts.items.length ? [{ items: posts.items, key: "posts", title: name }] : []}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  chips: { gap: 8, paddingVertical: 4 },
  controls: { alignSelf: "center", gap: 8, maxWidth: 1600, paddingTop: 12, width: "100%" },
});
