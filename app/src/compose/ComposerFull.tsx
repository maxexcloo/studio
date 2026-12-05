// The full composer, loaded after first paint: legacy's prompt dock with the AI wand and send, and
// on demand its chips (model, references, LoRAs, size and count) and Options, which holds Compare,
// Presets and the rest.
import { useMutation } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, useMediaList, useSubmitJob } from "studio-web";

import {
  savePreset,
  useAccess,
  useBlocker,
  useEstimate,
  useLoraList,
  usePrompts,
  useReferences,
} from "@/data/compose";
import { useLoraCatalogue, useLoraRatings } from "@/data/loras";
import { useCloudUsage, useProfiles } from "@/data/models";
import {
  clearPrompt,
  jobBodies,
  keepLoras,
  profileFor,
  setKind,
  setPrompt,
  useCompose,
  valueOf,
} from "@/state/compose";
import { referenceSlots } from "@/state/references";
import { useLastChange } from "@/state/undo";
import { notify, tap } from "@/ui/feedback";
import { Menu } from "@/ui/Menu";
import { OptionsForm } from "@/ui/OptionsForm";
import { PromptBar } from "@/ui/PromptBar";

import { useAssistant } from "./assistant";
import { countActions, countLabel, modelActions, sizeActions, sizeChipLabel } from "./chips";
import { comparison } from "./compare";
import {
  characterActions,
  ideaActions,
  mentionSuggestions,
  useIdeaTools,
  usePeople,
  useSuggestions,
} from "./ideas";
import { loraActions } from "./loras";
import { composerSections } from "./options";
import { usePresetParts } from "./presets";
import { recentMenu } from "./recent";
import { referenceActions, referenceLabel } from "./referenceChip";
import { uploadFiles } from "./upload";

export default function ComposerFull({ onSubmitted }: { onSubmitted?: () => void }) {
  const state = useCompose();
  const { profiles } = useProfiles();
  const profile = profileFor(state, profiles);
  const access = useAccess();
  const cloudUsage = useCloudUsage(access.cloud);
  const loraList = useLoraList(profile?.cloud ? undefined : profile?.id);
  const loras = loraList.ids;
  const offered = loraList.ready ? loras.join("\n") : undefined;
  // A model change keeps the chosen LoRAs until the new model's list arrives, then drops the rest.
  useEffect(() => {
    if (offered === undefined || !profile) return;
    const removed = keepLoras(offered ? offered.split("\n") : []);
    if (removed.length)
      notify(`${profile.name} doesn't take ${removed.join(", ")}, so removed`, "warning");
  }, [offered, profile]);
  const catalogue = useLoraCatalogue();
  const ratings = useLoraRatings();
  const references = useReferences();
  const gallery = useMediaList({ kind: "image" }).items;
  const prompts = usePrompts();
  const assistant = useAssistant(state, profile);
  const ideaTools = useIdeaTools(state, profile);
  const people = usePeople();
  const ideas = useSuggestions();
  const tools = [...assistant.tools, ...ideaTools.tools];
  const submit = useSubmitJob();
  // A comparison's jobs arrive in the feed through their job events.
  const compare = useMutation({
    mutationFn: (body: NonNullable<ReturnType<typeof comparison>>) =>
      api.request("POST /api/plugins/compare/comparisons", { body }),
  });
  const [askText, setAskText] = useState("");
  const last = useLastChange();
  const presetParts = usePresetParts();
  const bodies = jobBodies(state, profiles);
  const estimate = useEstimate(bodies[0]);
  const blocker = useBlocker(bodies[0]);
  const n = state.kind === "video" ? 1 : (valueOf(state, profile, "n") ?? 1);
  const chosenLoras = state.settings.loras?.length ?? 0;

  const send = (prompt: string) => {
    if (!profile) return notify("No model is available", "warning");
    tap();
    const varied = access.compare ? comparison({ ...state, prompt }, profiles) : undefined;
    if (varied) compare.mutate(varied);
    else for (const body of jobBodies({ ...state, prompt }, profiles)) submit.mutate(body);
    setPrompt("");
    onSubmitted?.();
  };

  const chips = profile && (
    <>
      <Menu
        actions={modelActions(state, profiles, profile, cloudUsage)}
        label={profile.name}
        picker
        searchable
        tone={profile.tone}
        variant="chip"
      />
      {profile.references > 0 && (
        <Menu
          actions={referenceActions(state, profile, references, gallery)}
          icon="reference"
          label={referenceLabel(state, profile)}
          variant="chip"
        />
      )}
      {people.length > 0 && (
        <Menu
          actions={characterActions(state, people)}
          icon="person"
          label="Characters"
          variant="chip"
        />
      )}
      {ideas.length > 0 && (
        <Menu
          actions={ideaActions(ideas)}
          icon="ai"
          label={ideas.length === 1 ? "1 Idea" : `${ideas.length} Ideas`}
          variant="chip"
        />
      )}
      {loras.length > 0 && (
        <Menu
          actions={loraActions(state, profile, loras, catalogue, ratings)}
          icon="lora"
          label={chosenLoras === 1 ? "1 LoRA" : chosenLoras ? `${chosenLoras} LoRAs` : "LoRAs"}
          searchable
          variant="chip"
        />
      )}
      <Menu
        actions={sizeActions(state, profile)}
        icon="aspect"
        label={sizeChipLabel(state, profile)}
        variant="chip"
      />
      {state.kind === "image" && (
        <Menu
          actions={countActions(state, profile)}
          label={countLabel(state.kind, n)}
          picker
          variant="chip"
        />
      )}
      <OptionsForm
        icon="options"
        label="Options"
        sections={composerSections({
          askText,
          busy: assistant.busy,
          comparisons: access.compare,
          change: access.assistant ? assistant.change : undefined,
          estimate,
          last,
          profile,
          profiles,
          presetParts,
          savePreset: access.library
            ? (data) =>
                void savePreset(
                  `${profile.name} Preset ${profile.presets.length + 1}`,
                  profile.id,
                  data,
                ).catch((error: Error) => notify(error.message, "warning"))
            : undefined,
          setAskText,
          state,
        })}
        title="Options"
      />
    </>
  );

  const runs = bodies.length * n;
  return (
    <PromptBar
      accessory={chips}
      history={recentMenu(prompts)}
      mode={{
        label: "Type",
        onChange: (kind) => setKind(kind as typeof state.kind),
        options: [
          { icon: "image", label: "Image", value: "image" },
          { icon: "video", label: "Video", value: "video" },
        ],
        value: state.kind,
      }}
      notice={blocker}
      status={assistant.status ?? ideaTools.status}
      onChange={setPrompt}
      onClear={clearPrompt}
      onFiles={
        profile && profile.references > 0
          ? (files) =>
              void uploadFiles(files, referenceSlots(state.videoMode, profile)).catch(
                (error: Error) => notify(`Could not upload the image: ${error.message}`, "warning"),
              )
          : undefined
      }
      onSubmit={send}
      placeholder="Prompt…"
      suggestions={mentionSuggestions(state.prompt, people)}
      submitLabel={`Generate ${state.kind === "video" ? "Video" : "Image"}${runs === 1 ? "" : "s"}`}
      tools={tools.length ? { actions: tools, icon: "ai", label: "AI for Prompt" } : undefined}
      value={state.prompt}
    />
  );
}
