// One Reddit feed: its name and either the subreddits it combines or the user it follows, with
// whether Reddit shows each subreddit. Save replaces the feed; Delete removes it.
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";

import { feedId, subredditsOf, useAvailability, useFeeds } from "@/data/reddit";
import { useSettled } from "@/data/settled";
import { confirm } from "@/ui/feedback";
import type { Field, FormSection, Tone } from "@/ui/types";

import { Editor } from "../admin/Editor";

const STATES: Record<string, [string, Tone]> = {
  available: ["Available", "ok"],
  banned: ["Banned", "bad"],
  private: ["Private", "bad"],
  restricted: ["Restricted", "warn"],
  unknown: ["Unknown", "warn"],
};

type Draft = { mode: "subreddits" | "user"; name: string; subreddits: string; user: string };

export default function RedditFeedEditor() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const feeds = useFeeds();
  const feed = feeds.items.find((each) => each.id === id);
  const [edits, setEdits] = useState<Partial<Draft>>({});
  const draft: Draft = {
    mode: feed?.user ? "user" : "subreddits",
    name: feed?.name ?? "",
    subreddits: (feed?.subreddits ?? []).join(", "),
    user: feed?.user ?? "",
    ...edits,
  };
  const change = (patch: Partial<Draft>) => setEdits((previous) => ({ ...previous, ...patch }));
  const names = subredditsOf(useSettled(draft.subreddits));
  const statuses = useAvailability(draft.mode === "subreddits" ? names : []);
  const fresh = id === "new";
  const ready =
    draft.name.trim() !== "" &&
    (draft.mode === "user" ? draft.user.trim() !== "" : subredditsOf(draft.subreddits).length > 0);

  const save = () =>
    feeds.save.mutate(
      {
        id: fresh ? feedId(draft.name) : id,
        name: draft.name.trim(),
        subreddits: draft.mode === "user" ? [] : subredditsOf(draft.subreddits),
        ...(draft.mode === "user" ? { user: draft.user.trim().replace(/^\/?u(ser)?\//i, "") } : {}),
      },
      { onSuccess: () => router.back() },
    );
  const remove = async () => {
    const options = { confirm: "Delete", message: draft.name, title: "Delete Feed" };
    if (await confirm(options)) feeds.remove.mutate(id, { onSuccess: () => router.back() });
  };

  const source: Field[] =
    draft.mode === "user"
      ? [
          {
            id: "user",
            kind: "text",
            label: "User",
            onChange: (user) => change({ user }),
            placeholder: "Username",
            value: draft.user,
          },
        ]
      : [
          {
            id: "subreddits",
            kind: "text",
            label: "Subreddits",
            multiline: true,
            onChange: (subreddits) => change({ subreddits }),
            placeholder: "earthporn, itookapicture",
            value: draft.subreddits,
          },
        ];
  const sections: FormSection[] = [
    {
      fields: [
        {
          id: "name",
          kind: "text",
          label: "Name",
          onChange: (name) => change({ name }),
          placeholder: "Name",
          value: draft.name,
        },
        {
          id: "mode",
          kind: "choice",
          label: "Follows",
          onChange: (mode) => change({ mode: mode as Draft["mode"] }),
          options: [
            { label: "Subreddits", value: "subreddits" },
            { label: "One User", value: "user" },
          ],
          style: "segmented",
          value: draft.mode,
        },
        ...source,
      ],
      footer:
        draft.mode === "subreddits"
          ? "Up to 100 subreddits, combined into one listing."
          : undefined,
      id: "feed",
    },
    ...(statuses.length
      ? [
          {
            fields: statuses.map(({ name, status }): Field => {
              const [label, tone] = STATES[status ?? ""] ?? ["Checking", undefined];
              return { id: name, kind: "value", label: `r/${name}`, tone, value: label };
            }),
            id: "availability",
            title: "Availability",
          },
        ]
      : []),
    ...(fresh
      ? []
      : [
          {
            danger: true,
            fields: [
              {
                action: {
                  destructive: true,
                  key: "delete",
                  onPress: () => void remove(),
                  title: "Delete Feed",
                },
                id: "delete",
                kind: "button" as const,
              },
            ],
            id: "danger",
            title: "Danger Zone",
          },
        ]),
  ];
  return (
    <Editor
      failed={feeds.isError}
      loading={feeds.isPending || (!fresh && !feed)}
      onRetry={() => void feeds.refetch()}
      onSave={
        ready && (fresh || Object.keys(edits).length > 0) && !feeds.save.isPending
          ? save
          : undefined
      }
      sections={sections}
      title={fresh ? "New Feed" : draft.name || "Feed"}
    />
  );
}
