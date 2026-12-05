// The prompt assistant behind the wand: Studio's chat model rewrites the prompt, writes a negative
// prompt or a soundtrack direction, suggests LoRAs and applies plain-words setting changes.
import { useMutation } from "@tanstack/react-query";
import { api } from "studio-web";
import type { StudioRequest } from "studio-web/types";

import { useAccess, useLoras } from "@/data/compose";
import { useModelLoading } from "@/data/modelLoading";
import { type Profile, useChatModel } from "@/data/models";
import { type Compose, setLoras, setPrompt, setSettings } from "@/state/compose";
import { changeWithUndo } from "@/state/undo";
import { notify } from "@/ui/feedback";
import type { Action } from "@/ui/types";

import { describePatch } from "./changes";

type Input = StudioRequest<"POST /api/plugins/chat/assistant">;

export function useAssistant(state: Compose, profile: Profile | undefined) {
  const access = useAccess();
  const chat = useChatModel();
  const loras = useLoras(profile?.id);
  const ask = useMutation({
    mutationFn: (input: Omit<Input, "generationModel" | "model">) =>
      api.request("POST /api/plugins/chat/assistant", {
        body: { ...input, generationModel: profile?.id ?? "", model: chat ?? "" },
      }),
  });
  const status = useModelLoading(ask);
  const available = access.assistant && Boolean(chat) && Boolean(profile);
  const { prompt } = state;

  const run = (
    title: string,
    input: Omit<Input, "generationModel" | "model">,
    apply: (draft: Awaited<ReturnType<typeof ask.mutateAsync>>) => void,
  ) => ({
    key: input.action,
    onPress: () => {
      if (!prompt.trim() && input.action !== "ask-change")
        return notify("Write a prompt first", "warning");
      ask.mutate(input, { onSuccess: apply });
    },
    title,
  });

  const tools: Action[] = !available
    ? []
    : [
        {
          icon: "ai",
          ...run(
            "Rewrite Prompt",
            { action: "rewrite", prompt },
            (d) => d.text && setPrompt(d.text),
          ),
        },
        {
          icon: "ai",
          ...run(
            "Write Negative Prompt",
            { action: "negative", prompt },
            (d) => d.text && setSettings({ negative_prompt: d.text }),
          ),
        },
        ...(loras.length
          ? [
              {
                icon: "lora" as const,
                ...run("Suggest LoRAs", { action: "loras", prompt }, (d) =>
                  setLoras((d.loras ?? []).map(({ name, strength }) => ({ name, strength }))),
                ),
              },
            ]
          : []),
        ...(profile?.kind === "video" && profile.audio
          ? [
              {
                icon: "ai" as const,
                ...run(
                  "Write Soundtrack",
                  { action: "song", prompt },
                  (d) => d.text && setPrompt(`${prompt.trim()} ${d.text}`),
                ),
              },
            ]
          : []),
      ];

  /** Applies a plain-words change, such as "lock the seed", to the settings. */
  const change = (text: string) =>
    available &&
    ask.mutate(
      { action: "ask-change", change: text, prompt, settings: state.settings as Input["settings"] },
      {
        onSuccess: (draft) => {
          const patch = draft.patch ?? {};
          const { prompt: written, ...fields } = patch;
          const ignored = draft.ignored?.length
            ? ` · Not changed: ${draft.ignored.join(", ")}`
            : "";
          changeWithUndo(`${describePatch(patch)}${ignored}`, () => {
            if (typeof written === "string") setPrompt(written);
            setSettings(fields);
          });
        },
      },
    );

  return { busy: ask.isPending, change, status, tools };
}

/** The viewer's wand: rewrite or fix the prompt shown under the media, for its model. */
export function usePromptTools(
  model: string,
  prompt: string,
  apply: (text: string) => void,
): { status?: string; tools: Action[] } {
  const access = useAccess();
  const chat = useChatModel();
  const ask = useMutation({
    mutationFn: (action: "rewrite" | "negative") =>
      api.request("POST /api/plugins/chat/assistant", {
        body: { action, generationModel: model, model: chat ?? "", prompt },
      }),
    onSuccess: (draft) => draft.text && apply(draft.text),
  });
  const status = useModelLoading(ask);
  if (!access.assistant || !chat) return { tools: [] };
  const tools: Action[] = [
    {
      icon: "ai",
      key: "rewrite",
      onPress: () => prompt.trim() && ask.mutate("rewrite"),
      title: "Rewrite Prompt",
    },
  ];
  return { ...(status ? { status } : {}), tools };
}
