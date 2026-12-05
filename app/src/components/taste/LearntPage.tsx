// Settings › Learnt From Your Ratings: what Studio learnt, each item with a menu to favour it,
// reduce its influence or exclude it. It loads with its page.
import {
  kindLabel,
  markEdit,
  type MarkKind,
  type TasteTrait,
  useLearnt,
  useTaste,
} from "@/data/taste";
import { Empty } from "@/ui/Empty";
import { FormView } from "@/ui/Form";
import { Loading } from "@/ui/Loading";
import type { Action, Field, FormSection } from "@/ui/types";

export default function LearntPage() {
  const { learnt, refresh } = useLearnt();
  const { edit } = useTaste();
  if (learnt.isError)
    return (
      <Empty
        action={{ key: "retry", onPress: () => void learnt.refetch(), title: "Retry" }}
        failed
        title="What Studio learnt could not load."
      />
    );
  if (!learnt.data && learnt.isPending) return <Loading />;
  const data = learnt.data ?? {};

  const actionsFor = (trait: TasteTrait): Action[] => {
    const kind = trait.kind as MarkKind;
    return [
      {
        icon: "like",
        key: "favourite",
        onPress: () => edit.mutate({ favourites: markEdit(kind, trait.name) }),
        title: "Add to Favourites",
      },
      {
        icon: "dislike",
        key: "less",
        onPress: () => edit.mutate({ less: markEdit(kind, trait.name) }),
        title: "Prefer Less",
      },
      ...(kind === "words" || kind === "tags"
        ? [
            {
              destructive: true,
              key: "exclude",
              onPress: () => edit.mutate({ exclusions: { add: [trait.name] } }),
              title: "Add to Exclusions",
            },
          ]
        : []),
    ];
  };
  const rows = (traits: TasteTrait[] | null | undefined, id: string): Field[] =>
    traits?.length
      ? traits.map((trait) => ({
          actions: actionsFor(trait),
          id: `${id}-${trait.kind}-${trait.name}`,
          kind: "menu" as const,
          label: `${kindLabel(trait.kind)}: ${trait.name}`,
        }))
      : [{ id: `${id}-none`, kind: "note", text: "None." }];

  const samples = data.samples ?? 0;
  const sections: FormSection[] = [
    {
      fields: [
        {
          description:
            samples > 0
              ? `${samples} ${samples === 1 ? "Rating" : "Ratings"}`
              : "Like, compare or iterate on results to teach Studio your taste.",
          id: "summary",
          kind: "value",
          label: data.summary || "Learnt From Your Ratings",
        },
        {
          action: {
            disabled: refresh.isPending,
            key: "refresh",
            onPress: () => refresh.mutate(),
            title: "Refresh",
          },
          id: "refresh",
          kind: "button",
          label: "Learn Again Now",
        },
      ],
      footer: "Use an item's menu to favourite it, reduce its influence or exclude it.",
      id: "summary",
    },
    { fields: rows(data.liked, "liked"), id: "liked", title: "Likes" },
    { fields: rows(data.disliked, "disliked"), id: "disliked", title: "Leans Away From" },
  ];
  return <FormView sections={sections} />;
}
