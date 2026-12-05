// A Civitai model: what it is, its versions with their base model, trigger words and files, and
// each version's images. Administrators copy it or a version into Library, or link it to a
// Radiance model.
import { router, useLocalSearchParams } from "expo-router";
import { Linking } from "react-native";

import {
  type CivitaiModel as Model,
  typeLabel,
  useCivitaiAdmin,
  useCivitaiBookmarks,
  useCivitaiModel,
  useRadianceModels,
} from "@/data/civitai";
import { dateLabel, useMe } from "@/data/settings";
import { Empty } from "@/ui/Empty";
import { FormView } from "@/ui/Form";
import { Header } from "@/ui/Header";
import { Loading } from "@/ui/Loading";
import { Screen } from "@/ui/Screen";
import type { Field, FormSection } from "@/ui/types";

/** Civitai's descriptions are HTML; a plain paragraph is enough here. */
const plain = (html = "") =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 600);

const size = (kb: number) =>
  kb > 1024 * 1024 ? `${(kb / 1024 / 1024).toFixed(1)} GB` : `${Math.round(kb / 1024)} MB`;

function sectionsOf(
  model: Model,
  admin: boolean,
  library: boolean,
  models: string[],
  manage: ReturnType<typeof useCivitaiAdmin>,
): FormSection[] {
  const stats = model.stats;
  const about: Field[] = [
    { id: "type", kind: "value", label: "Type", value: typeLabel(model.type) },
    ...(model.creator
      ? [{ id: "creator", kind: "value" as const, label: "Creator", value: model.creator.username }]
      : []),
    ...(stats
      ? [
          {
            id: "downloads",
            kind: "value" as const,
            label: "Downloads",
            value: stats.downloadCount.toLocaleString("en-AU"),
          },
          {
            id: "likes",
            kind: "value" as const,
            label: "Likes",
            value: stats.thumbsUpCount.toLocaleString("en-AU"),
          },
        ]
      : []),
    ...(model.tags?.length
      ? [{ id: "tags", kind: "value" as const, label: "Tags", value: model.tags.join(", ") }]
      : []),
    { id: "library", kind: "value", label: "In Library", value: model.imported ? "Yes" : "No" },
  ];
  const description = plain(model.description);
  const versions = (model.modelVersions ?? []).slice(0, 10).map((version): FormSection => ({
    fields: [
      { id: "base", kind: "value", label: "Base Model", value: version.baseModel },
      ...(version.publishedAt
        ? [
            {
              id: "published",
              kind: "value" as const,
              label: "Published",
              value: dateLabel(Date.parse(version.publishedAt)),
            },
          ]
        : []),
      ...(version.trainedWords?.length
        ? [
            {
              id: "words",
              kind: "value" as const,
              label: "Trigger Words",
              value: version.trainedWords.join(", "),
            },
          ]
        : []),
      ...(version.files ?? []).map((file) => ({
        id: `file-${file.id}`,
        kind: "value" as const,
        label: file.type,
        value: `${file.name} · ${size(file.sizeKB)}`,
      })),
      {
        id: "images",
        kind: "link",
        label: "Images",
        onPress: () =>
          router.push({
            params: { title: `${model.name} · ${version.name}`, version: String(version.id) },
            pathname: "/civitai",
          }),
      },
      ...(admin && library
        ? [
            {
              action: {
                disabled: version.imported || manage.importVersion.isPending,
                key: "import",
                onPress: () => manage.importVersion.mutate(version.id),
                title: version.imported ? "In Library" : "Add Version to Library",
              },
              id: "import",
              kind: "button" as const,
            },
          ]
        : []),
    ],
    id: `version-${version.id}`,
    title: version.name,
  }));
  const librarySections: FormSection[] =
    admin && library
      ? [
          {
            fields: [
              {
                action: {
                  disabled: model.imported || manage.importModel.isPending,
                  key: "import",
                  onPress: () => manage.importModel.mutate(),
                  title: model.imported ? "In Library" : "Add to Library",
                },
                id: "import",
                kind: "button",
              },
              {
                actions: models.map((id) => ({
                  key: id,
                  onPress: () => manage.link.mutate(id),
                  title: id,
                })),
                id: "link",
                kind: "menu",
                label: "Link to Radiance Model",
              },
            ],
            footer: "Linking records which Radiance model this Civitai model is.",
            id: "library",
            title: "Library",
          },
        ]
      : [];
  return [
    { fields: about, footer: description || undefined, id: "about", title: "About" },
    ...librarySections,
    ...versions,
  ];
}

export default function CivitaiModel() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const model = useCivitaiModel(id);
  const me = useMe().data;
  const admin = me?.role === "administrator";
  const library = !!me?.enabledPlugins?.includes("library");
  const models = useRadianceModels(admin && library);
  const adminActions = useCivitaiAdmin(Number(id));
  const bookmarks = useCivitaiBookmarks();
  const saved = bookmarks.saved("model", Number(id));
  return (
    <Screen below grouped>
      <Header
        menu={{
          actions: [
            {
              icon: "bookmark",
              key: "save",
              onPress: () => bookmarks.toggle.mutate({ id: Number(id), kind: "model", saved }),
              selected: saved,
              title: "Saved",
            },
            {
              icon: "share",
              key: "open",
              onPress: () => void Linking.openURL(`https://civitai.com/models/${id}`),
              title: "Open on Civitai",
            },
          ],
          label: "Model",
        }}
        title={model.data?.name ?? "Model"}
      />
      {model.isError ? (
        <Empty
          action={{ key: "retry", onPress: () => void model.refetch(), title: "Retry" }}
          failed
          title="This model could not load."
        />
      ) : model.data ? (
        <FormView sections={sectionsOf(model.data, admin, library, models, adminActions)} />
      ) : (
        <Loading />
      )}
    </Screen>
  );
}
