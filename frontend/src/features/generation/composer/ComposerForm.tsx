import { ActionIcon, Box, Group, Text, Tooltip } from "@mantine/core";
import { ArrowUp } from "lucide-react";
import { Suspense, useEffect, useState, useSyncExternalStore } from "react";

import { iconSizes } from "../../../theme";
import { ClearButton } from "../../../ui/ClearButton";
import { lazyLoaded } from "../../../ui/lazyLoaded";
import { usePhone } from "../../../ui/usePhone";
import { usePromptAssist } from "./assistant";
import { type Draft, emptyDraft, getDraft, setDraft, useDraft } from "./draft";
import { KindSwitch } from "./kindSwitch";
import type { Kind } from "./models";
import { PromptFields } from "./PromptFields";
import { useSubmit, useSubmitState } from "./submit";
import { blockedProps, submitShortcut } from "./submitControls";

// The expanded form, with its chips and pickers, loads as the compact one is first used.
const [ComposerEditor, preloadComposerEditor] = lazyLoaded(() =>
  import("./ComposerEditor").then((module) => module.ComposerEditor),
);
export { preloadComposerEditor };

/** What Clear replaced and what it left, so Clear reads Undo until the draft next changes. */
let cleared: { before: Draft; after: Draft } | null = null;
const clearListeners = new Set<() => void>();
const subscribeCleared = (listener: () => void) => {
  clearListeners.add(listener);
  return () => void clearListeners.delete(listener);
};
function setCleared(next: typeof cleared) {
  cleared = next;
  for (const listener of clearListeners) listener();
}

/** Clear resets to a fresh draft on Studio's default model, keeping the output; Undo brings it back. */
function useClear() {
  const draft = useDraft((each) => each);
  const last = useSyncExternalStore(subscribeCleared, () => cleared);
  const standing = last && last.after === draft ? last : null;
  return {
    onClear: () => {
      const before = getDraft();
      const after = {
        ...emptyDraft(before.kind),
        ...(before.parentId && { parentId: before.parentId, action: before.action }),
      };
      setDraft(after);
      setCleared({ after: getDraft(), before });
    },
    onUndo: standing
      ? () => {
          setDraft(standing.before);
          setCleared(null);
        }
      : undefined,
  };
}

/**
 * The composer's form, collapsed to its prompt and send in the dock or expanded with its chips.
 * Both read one draft, so typing begun in one carries on in the other.
 */
export function ComposerForm({
  compact = false,
  focusPrompt,
  fill,
  onDone,
  onKindChange,
  onSubmitted,
}: {
  compact?: boolean;
  focusPrompt?: boolean;
  fill?: boolean;
  onDone?: () => void;
  onKindChange: (kind: Kind) => void;
  onSubmitted: (result: { comparison?: number; job?: number }) => void;
}) {
  const phone = usePhone();
  // The assistant sends a change it wrote at once while Review Prompt is off, once it has finished.
  const [sending, setSending] = useState(false);
  const assist = usePromptAssist(() => setSending(true));
  const state = useSubmitState();
  const submit = useSubmit((result) => {
    assist.done();
    onSubmitted(result);
  });
  const clear = useClear();
  const { blockedReason, label } = state;
  const blocked = !!blockedReason || submit.isPending;
  useEffect(() => {
    if (!sending || state.assisting) return;
    setSending(false);
    if (!blocked) submit.submit();
  }, [sending, state.assisting, blocked, submit]);
  if (compact)
    return (
      <form
        onKeyDown={(event) => submitShortcut(event, blocked)}
        onSubmit={(event) => {
          event.preventDefault();
          if (!blocked) submit.submit();
        }}
      >
        <Group wrap="nowrap" gap="xs" align="center">
          <Box flex={1} miw={0}>
            <PromptFields assist={assist} compact />
          </Box>
          {assist.undo && <ClearButton onClear={assist.undo} onUndo={assist.undo} />}
          <Tooltip label={blockedReason || state.estimate || label} disabled={phone}>
            <ActionIcon
              type="submit"
              aria-label={label}
              size="xl"
              variant="filled"
              disabled={submit.isPending}
              {...blockedProps(blockedReason)}
            >
              <ArrowUp size={iconSizes.xl} />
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
    <KindSwitch.Provider value={onKindChange}>
      <Suspense fallback={null}>
        <ComposerEditor
          assist={assist}
          submit={{
            ...state,
            error: submit.error,
            pending: submit.isPending,
            run: submit.submit,
          }}
          clear={
            assist.undo && !clear.onUndo ? { onClear: assist.undo, onUndo: assist.undo } : clear
          }
          onKindChange={onKindChange}
          focusPrompt={focusPrompt}
          fill={fill}
          onDone={onDone}
        />
      </Suspense>
    </KindSwitch.Provider>
  );
}
