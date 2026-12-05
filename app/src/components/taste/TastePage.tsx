// Settings › Taste: where taste applies, the person's own rules and notes, and the resets. It loads
// with its page.
import { useState } from "react";
import type { TastePreferences } from "studio-web/types";

import { type Area, kindLabel, MARK_KINDS, markEdit, type MarkKind, useTaste } from "@/data/taste";
import { Empty } from "@/ui/Empty";
import { confirm, prompt } from "@/ui/feedback";
import { FormView } from "@/ui/Form";
import { Loading } from "@/ui/Loading";
import type { Field, FormSection } from "@/ui/types";

const AREAS: [Area, string, string][] = [
  ["chats", "Chats", "Applies to prompts written in chats."],
  ["dream", "Dream", "Applies to ideas. Models, LoRAs and shapes follow your ratings either way."],
  [
    "writing",
    "Prompt Writing",
    "Applies to Improve Prompt and Animate. Improve Prompt also uses liked prompts.",
  ],
  ["suggestions", "Suggestions", "Applies to ideas in the composer and viewer."],
];

type Edit = ReturnType<typeof useTaste>["edit"];

function areaFields(preferences: TastePreferences, edit: Edit): Field[] {
  return AREAS.flatMap(([area, title, description]): Field[] => {
    const current = preferences.areas[area];
    const guide = async () => {
      const text = await prompt({
        confirm: "Save",
        message:
          "Sent with this area's work whether or not it uses your taste, after your Exclusions.",
        placeholder: "Guidance",
        title: `${title} Guidance`,
        value: current.guidance,
      });
      if (text !== null) edit.mutate({ areas: { [area]: { guidance: text.trim() } } });
    };
    return [
      {
        description,
        id: `${area}-taste`,
        kind: "toggle",
        label: `Use My Taste in ${title}`,
        onChange: (taste) => edit.mutate({ areas: { [area]: { taste } } }),
        value: current.taste,
      },
      {
        action: { key: "guidance", onPress: () => void guide(), title: "Edit" },
        description: current.guidance || "None",
        id: `${area}-guidance`,
        kind: "button",
        label: `${title} Guidance`,
      },
    ];
  });
}

function markFields(
  list: "favourites" | "less",
  title: string,
  preferences: TastePreferences,
  edit: Edit,
): Field[] {
  const marks = preferences[list];
  const add = async (kind: MarkKind, label: string) => {
    const text = await prompt({ confirm: "Add", placeholder: label, title: `Add ${label}` });
    if (text?.trim()) edit.mutate({ [list]: markEdit(kind, text.trim()) });
  };
  return [
    ...MARK_KINDS.flatMap(([kind]) =>
      (marks[kind] ?? []).map((value): Field => ({
        action: {
          destructive: true,
          key: "remove",
          onPress: () => edit.mutate({ [list]: markEdit(kind, value, true) }),
          title: "Remove",
        },
        id: `${list}-${kind}-${value}`,
        kind: "button",
        label: `${kindLabel(kind)}: ${value}`,
      })),
    ),
    {
      actions: MARK_KINDS.map(([kind, label]) => ({
        key: kind,
        onPress: () => void add(kind, label),
        title: label,
      })),
      id: `${list}-add`,
      kind: "menu",
      label: `Add to ${title}`,
    },
  ];
}

export default function TastePage() {
  const { clear, edit, profile, reset } = useTaste();
  const preferences = profile.data?.preferences;
  // Typed notes stay a draft until saved.
  const [draft, setDraft] = useState<string | null>(null);

  if (profile.isError)
    return (
      <Empty
        action={{ key: "retry", onPress: () => void profile.refetch(), title: "Retry" }}
        failed
        title="Taste could not load."
      />
    );
  if (!preferences) return <Loading />;
  const notes = draft ?? preferences.notes;

  const exclude = async () => {
    const text = await prompt({
      confirm: "Add",
      message: "A subject, prop or setting, such as smoking or laundry rooms.",
      placeholder: "Exclusion",
      title: "Add Exclusion",
    });
    if (text?.trim()) edit.mutate({ exclusions: { add: [text.trim()] } });
  };
  const danger = async (title: string, message: string, verb: string, run: () => void) => {
    if (await confirm({ confirm: verb, message, title })) run();
  };

  const sections: FormSection[] = [
    { fields: areaFields(preferences, edit), id: "areas", title: "Use My Taste In" },
    {
      fields: [
        ...(preferences.exclusions ?? []).map((value): Field => ({
          action: {
            destructive: true,
            key: "remove",
            onPress: () => edit.mutate({ exclusions: { remove: [value] } }),
            title: "Remove",
          },
          id: `exclusion-${value}`,
          kind: "button",
          label: value,
        })),
        {
          action: { key: "add", onPress: () => void exclude(), title: "Add" },
          id: "exclusion-add",
          kind: "button",
          label: "Add Exclusion",
        },
      ],
      footer: "Always leave these out.",
      id: "exclusions",
      title: "Exclusions",
    },
    {
      fields: markFields("favourites", "Favourites", preferences, edit),
      id: "favourites",
      title: "Favourites",
    },
    {
      fields: markFields("less", "Prefer Less", preferences, edit),
      id: "less",
      title: "Prefer Less",
    },
    {
      fields: [
        {
          id: "notes",
          kind: "text",
          label: "Taste Notes",
          multiline: true,
          onChange: setDraft,
          placeholder: "Describe what you want Studio to favour.",
          value: notes,
        },
        {
          action: {
            disabled: notes === preferences.notes || edit.isPending,
            key: "save",
            onPress: () => edit.mutate({ notes }, { onSuccess: () => setDraft(null) }),
            title: "Save",
          },
          id: "notes-save",
          kind: "button",
          label: "Save Notes",
        },
      ],
      footer:
        "What you want, in your own words, for every area that uses your taste. Studio never learns over it.",
      id: "notes",
      title: "Taste Notes",
    },
    {
      danger: true,
      fields: [
        {
          action: {
            destructive: true,
            disabled: reset.isPending,
            key: "reset",
            onPress: () =>
              void danger(
                "Reset Learnt Taste",
                "Studio forgets the note, likes, styles and leanings it learnt and learns them again from your likes, comparisons and other signals. Your preferences, favourites and exclusions stay.",
                "Reset",
                () => reset.mutate(),
              ),
            title: "Reset",
          },
          description: "Rebuild what Studio learnt from your ratings and keep your preferences.",
          id: "reset",
          kind: "button",
          label: "Reset Learnt Taste",
        },
        {
          action: {
            destructive: true,
            disabled: clear.isPending,
            key: "clear",
            onPress: () =>
              void danger(
                "Clear Taste Profile",
                "Studio forgets what it learnt, your preferences, favourites and exclusions. Your gallery and likes stay.",
                "Clear",
                () => clear.mutate(),
              ),
            title: "Clear",
          },
          description: "Clear what Studio learnt and all your Taste preferences.",
          id: "clear",
          kind: "button",
          label: "Clear Taste Profile",
        },
      ],
      id: "danger",
      title: "Danger Zone",
    },
  ];
  return <FormView sections={sections} />;
}
