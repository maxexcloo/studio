import { ActionIcon, Group, Text, Tooltip } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowUp } from "lucide-react";
import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type { StudioSession } from "../../../../shared/queue";
import { usageWait } from "../../../../shared/usage-statistics";
import { post } from "../../api";
import type { GenerationInput, MediaKind, QueueJob, ReferenceAsset } from "../../types";
import { ClearButton } from "../../ui/ClearButton";
import { usePhone } from "../../ui/usePhone";
import { usePersonProfile } from "../characters/people";
import { CompareMenu } from "../compare/ComposerCompare";
import { useCompareRun, useDraftComparison } from "../compare/variants";
import { collectsUsageStatistics, recordUsage } from "../usage/recordUsage";
import {
  GenerationEditor,
  blockedProps,
  submitBlockedReason,
  submitShortcut,
  useSubmitState,
} from "./GenerationEditor";
import {
  type Draft,
  type DraftSubmission,
  defaultProfile,
  draftForInput,
  initialInput,
  inputForProfile,
  useDraft,
  useGeneration,
} from "./GenerationProvider";
import { loraInfoQuery } from "./LoraPicker";
import { generationInput, isProfile, referencePatch } from "./payload";
import { PresetPicker } from "./PresetPicker";
import { CompactPromptFields, useDraftChange } from "./PromptFields";
import { usePromptHistory } from "./PromptHistory";
import { usePromptIdeas } from "./PromptIdeas";
import { queueQuery } from "./Queue";
import { composerGalleryPlacement, waitForComposerGalleryPlacement } from "./references";

import classes from "./ComposerDock.module.css";

/**
 * Queues the composer's draft, including a template applied in the same action.
 */
function useDraftSubmit(onSubmitted?: (jobId: string) => void) {
  const { setDraft, profile, profiles, models } = useGeneration();
  const draft = useDraft(true);
  const client = useQueryClient();
  const personProfile = usePersonProfile();
  return useMutation({
    meta: { inlineError: true },
    onMutate: () => (collectsUsageStatistics(client) ? performance.now() : undefined),
    onSettled: (_jobId, error, { draft: submitted }, started) => {
      if (started === undefined) return;
      recordUsage(client, {
        action: "composer-submitted",
        surface: submitted.parentJobId || submitted.parentItemId ? "iteration" : "composer",
        outcome: error ? "failed" : "accepted",
        wait: usageWait(performance.now() - started),
      });
    },
    mutationFn: async ({ draft: submitted, prepare }: DraftSubmission) => {
      const next = prepare ? await prepare() : submitted;
      const { references, operation, parentJobId, parentItemId } = next;
      if (!profile) throw new Error("Choose an available model first.");
      const chosen = profiles.find((each) => isProfile(each, profile.id)) ?? profile;
      // A prompt naming people runs where their faces hold; the draft keeps its own model.
      const person = personProfile(next.input, chosen);
      const listedProfile = person?.profile ?? chosen;
      const input = person ? inputForProfile(next.input, person.profile) : next.input;
      const loraMetadata = input.loras.length
        ? (await client.ensureQueryData(loraInfoQuery)).loras
        : {};
      if (prepare) {
        if (client.isMutating({ mutationKey: ["reference-upload"] }) > 0)
          throw new Error("Wait for your references to finish uploading.");
        const reason = submitBlockedReason({
          input,
          profile: listedProfile,
          references,
          loraMetadata,
        });
        if (reason) throw new Error(reason);
      }
      const payload = {
        ...generationInput(input, listedProfile, references, loraMetadata),
        operation,
        parentJobId,
        parentItemId,
      };
      let sessionId = next.sessionId;
      if (!sessionId) {
        const result = await post<{ session: StudioSession }>("/api/sessions");
        sessionId = result.session.id;
        setDraft((value) => ({ ...value, sessionId }));
      }
      const { jobId, job } = await post<{ jobId: string; job?: QueueJob }>(
        `/api/sessions/${sessionId}/generations`,
        payload,
      );
      // The viewer's strip shows the new run at once; polling then follows its progress.
      if (job)
        client.setQueryData(queueQuery.queryKey, (queue) =>
          queue ? { ...queue, jobs: [...queue.jobs, job] } : queue,
        );
      return jobId;
    },
    // The pending tile, or the header's queue where the gallery holds it back, is the
    // confirmation: the gallery reads its first page as soon as the queue changes.
    onSuccess: (jobId) => {
      // A default that gave way to the other side from the account's preference says so.
      const note =
        profile &&
        draft.defaultedProfileId === profile.id &&
        models.data?.defaultNotes?.[profile.kind];
      if (note) notifications.show({ message: note });
      void client.invalidateQueries({ queryKey: queueQuery.queryKey });
      onSubmitted?.(jobId);
    },
  });
}

function useComposerPrompt() {
  const { setDraft, update } = useGeneration();
  const draft = useDraft(true);
  const { input } = draft;
  const assistantScope = JSON.stringify([
    input.kind,
    draft.sessionId,
    draft.parentJobId,
    draft.parentItemId,
    draft.presetId,
    draft.operation,
  ]);
  const ask = useDraftChange({
    scope: assistantScope,
    input,
    references: draft.references,
    operation: draft.operation,
    onChange: update,
    onOperationChange: (operation) => setDraft((value) => ({ ...value, operation })),
  });
  const ideas = usePromptIdeas({
    input,
    references: draft.references,
    enabled: !ask.proposal && !ask.pending,
    onChange: (prompt) => update({ prompt }),
  });
  return { assistantScope, ask, ideas };
}

const composerPrompt = createContext<ReturnType<typeof useComposerPrompt> | null>(null);

/** Proposal and idea Undo follow the draft between the dock and the full form. */
export function ComposerPromptProvider({ children }: { children: ReactNode }) {
  const state = useComposerPrompt();
  return <composerPrompt.Provider value={state}>{children}</composerPrompt.Provider>;
}

export function GenerationForm({
  onSubmitted,
  onKindChange,
  onCompared,
  compact = false,
  autoFocusPrompt = false,
  focusPrompt = false,
  fill = false,
  onDone,
  onNegativeWritten,
}: {
  onSubmitted?: (jobId: string) => void;
  /** Switches the gallery to the other output. */
  onKindChange: (kind: MediaKind) => void;
  /** Shows a comparison the draft's variants queued. */
  onCompared: (comparisonId: string) => void;
  compact?: boolean;
  autoFocusPrompt?: boolean;
  focusPrompt?: boolean;
  fill?: boolean;
  onDone?: () => void;
  onNegativeWritten?: () => void;
}) {
  const { getDraft, setDraft, update, profile, profiles, selectProfile, models } = useGeneration();
  const phone = usePhone();
  const client = useQueryClient();
  const draft = useDraft(true);
  const settled = useDraft();
  const { input } = draft;
  // A draft without a picked profile runs on the account's default, following it as it changes.
  const preferred = defaultProfile(models.data, input.kind);
  const defaulted = !input.profileId || draft.defaultedProfileId === input.profileId;
  useEffect(() => {
    if (defaulted && preferred && preferred.id !== input.profileId) selectProfile(preferred, true);
  }, [defaulted, preferred, input.profileId]);
  // A draft with variants queues them as one comparison instead.
  const comparison = useDraftComparison();
  const compareRun = useCompareRun((comparisonId) => {
    onSubmitted?.("");
    onCompared(comparisonId);
  });
  const single = useDraftSubmit(onSubmitted);
  const submit = draft.compare ? compareRun : single;
  const submitLabel = draft.compare ? "Generate Images" : undefined;
  const submitState = useSubmitState({
    input,
    profile: profiles.find((each) => isProfile(each, profile?.id)) ?? profile,
    references: draft.references,
    operation: draft.operation,
    comparison: draft.compare ? comparison : undefined,
  });
  const label = submitLabel ?? submitState.label;
  const { blockedReason } = submitState;
  const { assistantScope, ask: change, ideas } = useContext(composerPrompt)!;
  const ask = {
    ...change,
    runTemplate: (patch: Partial<GenerationInput>, operation?: Draft["operation"]) => {
      if (submit.isPending) return;
      const base = getDraft();
      submit.mutate(
        {
          draft: base,
          prepare: async () => {
            const placing = waitForComposerGalleryPlacement(client);
            if (placing) await placing;
            const current = getDraft();
            if (
              current.input.kind !== base.input.kind ||
              current.input.profileId !== base.input.profileId ||
              current.input.prompt !== base.input.prompt ||
              current.parentItemId !== base.parentItemId ||
              current.sessionId !== base.sessionId
            )
              throw new Error(
                "The draft changed while the reference was loading. Review it before generating.",
              );
            return {
              ...current,
              operation: operation ?? current.operation,
              input: { ...current.input, ...patch },
            };
          },
        },
        { onSuccess: change.done },
      );
    },
  };
  const recent = usePromptHistory({
    kind: "positive",
    value: input.prompt,
    button: true,
    onPick: (prompt) => {
      ideas.clear();
      ask.done();
      update({ prompt, originalPrompt: undefined });
    },
  }).popup;
  const undo = ask.proposal ? ask.undo : (ideas.undo ?? undefined);
  const generate = () => {
    if (!client.isMutating(composerGalleryPlacement))
      submit.mutate({ draft: getDraft() }, { onSuccess: ask.done });
  };
  // Clear turns into Undo, which restores the whole draft, until the draft next changes.
  const [cleared, setCleared] = useState<typeof draft | null>(null);
  const clearing = useRef(false);
  useEffect(() => {
    if (clearing.current) clearing.current = false;
    else setCleared(null);
  }, [draft]);
  // The chips keep still while the prompt is typed.
  const setReferences = useCallback(
    (references: ReferenceAsset[]) =>
      setDraft((value) => ({
        ...value,
        references,
        input: {
          ...value.input,
          ...referencePatch(value.input, value.references, references, profile),
        },
      })),
    [setDraft, profile],
  );
  const presets = useMemo(
    () => (
      <PresetPicker
        input={settled.input}
        references={settled.references}
        profile={profile}
        selection={settled}
        onSelectionChange={(selection) => setDraft((value) => ({ ...value, ...selection }))}
        onLoad={(loaded, selection) => {
          setDraft(draftForInput(loaded, selection));
        }}
      />
    ),
    [settled, profile, setDraft],
  );
  const compareLabels = JSON.stringify(comparison.labels);
  const compare = useMemo(() => <CompareMenu labels={comparison.labels} />, [compareLabels]);
  if (compact)
    return (
      <form
        onKeyDown={(event) => submitShortcut(event, !!blockedReason || submit.isPending)}
        onSubmit={(event) => {
          event.preventDefault();
          if (!blockedReason && !submit.isPending) generate();
        }}
      >
        <Group wrap="nowrap" gap="xs" align="center">
          <div className={classes.compactPrompt}>
            <CompactPromptFields
              ideas={ideas}
              input={input}
              profile={profile}
              references={draft.references}
              onChange={update}
              assistantScope={assistantScope}
              ask={ask}
            />
          </div>
          {undo && <ClearButton onClear={undo} onUndo={undo} />}
          <Tooltip label={blockedReason || label} disabled={phone}>
            <ActionIcon
              type="submit"
              aria-label={label}
              size={44}
              variant="filled"
              disabled={submit.isPending}
              {...blockedProps(blockedReason)}
            >
              <ArrowUp size={20} />
            </ActionIcon>
          </Tooltip>
        </Group>
        {!!submit.error && (
          <Text c="red" size="xs" px="sm">
            {submit.error instanceof Error ? submit.error.message : String(submit.error)}
          </Text>
        )}
      </form>
    );
  return (
    <GenerationEditor
      input={input}
      references={draft.references}
      profile={profile}
      onChange={update}
      onReferencesChange={setReferences}
      onKindChange={onKindChange}
      onUndoClear={cleared ? () => setDraft(cleared) : undo}
      recent={recent}
      onClear={() => {
        clearing.current = true;
        setCleared(draft);
        // Clear returns to the account's default profile, which the draft then follows.
        setDraft((previous) => ({
          sessionId: previous.sessionId,
          operation: previous.input.kind === "video" ? "animate" : "image",
          references: [],
          defaultedProfileId: preferred?.id,
          input: {
            ...(preferred
              ? inputForProfile(initialInput, preferred)
              : { ...initialInput, kind: previous.input.kind }),
            seed: "",
          },
        }));
      }}
      onSubmit={generate}
      ask={ask}
      pending={submit.isPending}
      error={submit.error}
      blockedReason={blockedReason}
      submitLabel={label}
      assistantScope={assistantScope}
      presets={presets}
      compare={compare}
      autoFocusPrompt={autoFocusPrompt}
      focusPrompt={focusPrompt}
      fill={fill}
      onDone={onDone}
      onNegativeWritten={onNegativeWritten}
      ideas={ideas}
    />
  );
}
