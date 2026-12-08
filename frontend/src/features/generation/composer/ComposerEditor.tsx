import {
  Alert,
  Button,
  Center,
  Group,
  SegmentedControl,
  Text,
  Tooltip,
  VisuallyHidden,
} from "@mantine/core";
import { ArrowUp } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import type { Kind } from "studio-web";

import { iconSizes } from "../../../theme";
import { ClearButton } from "../../../ui/ClearButton";
import { icons } from "../../../ui/icons";
import { LoadingState } from "../../../ui/LoadingState";
import { useFailureBanner } from "../../../ui/useFailureBanner";
import { usePhone } from "../../../ui/usePhone";
import type { PromptAssist } from "./assistant";
import { ChipRail } from "./ChipRail";
import { useDraft } from "./draft";
import { useComposerProfile } from "./profile";
import { PromptFields } from "./PromptFields";
import { RecentButton } from "./recent";
import { emptyPromptReason } from "./submit";
import { blockedProps, submitShortcut } from "./submitControls";

import classes from "./ComposerEditor.module.css";

/** The expanded composer: prompt, negative prompt, chips and actions. */
export function ComposerEditor({
  assist,
  submit,
  clear,
  onKindChange,
  focusPrompt = false,
  fill = false,
}: {
  assist: PromptAssist;
  submit: {
    label: string;
    blockedReason?: string;
    estimate?: string;
    pending: boolean;
    error: unknown;
    run: () => void;
  };
  /** Clear, which turns into Undo until the draft next changes. */
  clear: { onClear: () => void; onUndo?: () => void };
  onKindChange: (kind: Kind) => void;
  focusPrompt?: boolean;
  /**
   * Fills the phone Generate sheet without scrolling: the prompt takes the room above a bottom bar
   * of the chips and actions.
   */
  fill?: boolean;
}) {
  const { error, isPending } = useComposerProfile();
  useFailureBanner(error);
  const phone = usePhone();
  const kind = useDraft((draft) => draft.kind);
  const prompt = useRef<HTMLTextAreaElement>(null);
  const placedCaret = useRef(false);
  useLayoutEffect(() => {
    const element = prompt.current;
    if (!focusPrompt || !element) return;
    element.focus({ preventScroll: true });
    element.scrollIntoView({ behavior: "instant", block: "nearest" });
    // Typing begun in the collapsed prompt carries on at the end.
    if (!placedCaret.current) element.setSelectionRange(element.value.length, element.value.length);
    placedCaret.current = true;
  }, [focusPrompt, isPending]);
  if (isPending) return <LoadingState label="Loading Models" />;
  const { blockedReason } = submit;
  const inputs = (
    <>
      <ChipRail onKindChange={onKindChange} />
      {submit.estimate && (
        <Text size="xs" c="dimmed">
          {submit.estimate}
        </Text>
      )}
    </>
  );
  return (
    <form
      data-generation-editor
      data-fill={fill || undefined}
      className={classes.editor}
      onKeyDown={(event) => submitShortcut(event, !!blockedReason || submit.pending)}
      onSubmit={(event) => {
        event.preventDefault();
        if (!blockedReason && !submit.pending) submit.run();
      }}
    >
      <div className={classes.fields} data-generation-fields aria-label="Generation Fields">
        {/* An empty prompt only greys Generate out; phones name every other reason. */}
        {phone && blockedReason && blockedReason !== emptyPromptReason && (
          <Text size="xs" c="dimmed">
            {blockedReason}
          </Text>
        )}
        <PromptFields
          assist={assist}
          fill={fill}
          textareaRef={prompt}
          primary={
            fill
              ? {
                  label: submit.label.split(" ")[0]!,
                  disabled: !!blockedReason || submit.pending,
                  onClick: submit.run,
                }
              : undefined
          }
        />
        {!fill && inputs}
        {!!submit.error && (
          <Alert color="red">
            {submit.error instanceof Error ? submit.error.message : String(submit.error)}
          </Alert>
        )}
      </div>
      <div className={classes.footer}>
        {fill && inputs}
        <Group
          role="group"
          aria-label="Generation Actions"
          justify="space-between"
          gap="xs"
          wrap="nowrap"
        >
          <SegmentedControl
            aria-label="Generation Output"
            radius="xl"
            style={{ flexShrink: 0 }}
            value={kind}
            onChange={(value) => onKindChange(value as Kind)}
            // Phones show the outputs' icons so the actions fit one row.
            data={[
              { icon: icons.image, label: "Image", value: "image" },
              { icon: icons.video, label: "Video", value: "video" },
            ].map(({ icon: Icon, label, value }) => ({
              label: phone ? (
                <Center>
                  <Icon size={iconSizes.lg} aria-hidden />
                  <VisuallyHidden>{label}</VisuallyHidden>
                </Center>
              ) : (
                label
              ),
              value,
            }))}
          />
          <Group className={classes.actions} gap="xs" wrap="nowrap" miw={0} justify="flex-end">
            <ClearButton onClear={clear.onClear} onUndo={clear.onUndo} />
            <RecentButton />
            <Tooltip
              label={blockedReason}
              disabled={phone || !blockedReason}
              events={{ focus: true, hover: true, touch: false }}
            >
              <Button
                type="submit"
                radius="xl"
                rightSection={phone ? undefined : <ArrowUp size={iconSizes.lg} />}
                flex={phone ? 1 : undefined}
                disabled={submit.pending}
                {...blockedProps(blockedReason)}
                // Phones show the bare verb (Generate, Edit); the name keeps what it makes.
                aria-label={phone ? submit.label : undefined}
              >
                {phone ? submit.label.split(" ")[0] : submit.label}
              </Button>
            </Tooltip>
          </Group>
        </Group>
      </div>
    </form>
  );
}
