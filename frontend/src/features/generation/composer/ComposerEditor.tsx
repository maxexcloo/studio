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
import { useLayoutEffect, useRef, useState } from "react";

import { iconSizes } from "../../../theme";
import { ClearButton } from "../../../ui/ClearButton";
import { icons } from "../../../ui/icons";
import { keepFocus } from "../../../ui/keepFocus";
import { LoadingState } from "../../../ui/LoadingState";
import { TextToolsBar } from "../../../ui/TextBox";
import { useFailureBanner } from "../../../ui/useFailureBanner";
import { usePhone } from "../../../ui/usePhone";
import type { PromptAssist } from "./assistant";
import { ChipRail } from "./ChipRail";
import { useDraft } from "./draft";
import type { Kind } from "./models";
import { useComposerProfile } from "./profile";
import { PromptFields } from "./PromptFields";
import { RecentButton } from "./recent";
import { emptyPromptReason } from "./submit";
import { blockedProps, submitShortcut } from "./submitControls";

import textClasses from "../../../ui/TextBox.module.css";
import classes from "./ComposerEditor.module.css";

/** The expanded composer: prompt, negative prompt, chips and actions. */
export function ComposerEditor({
  assist,
  submit,
  clear,
  onKindChange,
  focusPrompt = false,
  fill = false,
  onDone,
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
   * of the chips and actions, and a text box being edited takes it alone.
   */
  fill?: boolean;
  /** Done in the filled sheet: leaves the text box being edited, keeping focus in the sheet. */
  onDone?: () => void;
}) {
  const { error, isPending } = useComposerProfile();
  useFailureBanner(error);
  const phone = usePhone();
  const kind = useDraft((draft) => draft.kind);
  const [toolsBar, setToolsBar] = useState<HTMLDivElement | null>(null);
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
        <TextToolsBar.Provider value={fill ? toolsBar : null}>
          <PromptFields assist={assist} fill={fill} textareaRef={prompt} />
        </TextToolsBar.Provider>
        {!fill && inputs}
        {!!submit.error && (
          <Alert color="red">
            {submit.error instanceof Error ? submit.error.message : String(submit.error)}
          </Alert>
        )}
      </div>
      <div className={fill ? `${classes.footer} ${textClasses.footerSurface}` : classes.footer}>
        {fill && inputs}
        <Group
          role="group"
          aria-label="Generation Actions"
          justify="space-between"
          gap="xs"
          wrap="nowrap"
        >
          {/* A text box being edited puts its tools here, with Done, in place of the output and Clear. */}
          {fill && <div ref={setToolsBar} className={classes.textTools} />}
          <SegmentedControl
            className={classes.resting}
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
            <ClearButton
              className={classes.resting}
              onClear={clear.onClear}
              onUndo={clear.onUndo}
            />
            <div className={classes.resting}>
              <RecentButton />
            </div>
            <Tooltip
              label={blockedReason}
              disabled={phone || !blockedReason}
              events={{ focus: true, hover: true, touch: false }}
            >
              <Button
                className={fill ? classes.resting : undefined}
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
            {fill && (
              <Button
                className={classes.typing}
                radius="xl"
                // The text keeps focus until the press ends, so the bar keeps Done under it.
                onMouseDown={keepFocus}
                onClick={onDone}
              >
                Done
              </Button>
            )}
          </Group>
        </Group>
      </div>
    </form>
  );
}
