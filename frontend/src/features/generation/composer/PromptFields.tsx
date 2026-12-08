import { Box, Group } from "@mantine/core";
import { type ComponentProps, type ReactNode, memo } from "react";
import { readsNegative } from "studio-web";

import type { Action } from "../../../ui/actions";
import { TextBox } from "../../../ui/TextBox";
import { usePhone } from "../../../ui/usePhone";
import type { PromptAssist } from "./assistant";
import { setPrompt, setSettings, useDraft } from "./draft";
import { usePeopleMentions } from "./people";
import { useComposerProfile } from "./profile";
import { useNegativeRecent } from "./recent";
import { ReferenceCover } from "./ReferenceCover";

import classes from "./PromptFields.module.css";

/** The prompt and negative prompt share one box: its tools and the borderless field. */
function PromptBox({
  name,
  label,
  fill,
  bare = false,
  after,
  ...props
}: Omit<ComponentProps<typeof TextBox>, "inline" | "aria-label" | "placeholder"> & {
  name: "prompt" | "negative";
  label: string;
  fill: boolean;
  /** Keeps the field's own text styles (the compact composer). */
  bare?: boolean;
  after?: ReactNode;
}) {
  return (
    <div
      className={name === "prompt" ? classes.area : classes.negative}
      data-fill={fill || undefined}
    >
      <TextBox
        {...props}
        classNames={bare ? undefined : { input: classes.input }}
        variant="unstyled"
        aria-label={label}
        placeholder={`${label}…`}
        fill={fill}
      />
      {after}
    </div>
  );
}

/** The draft's prompt, typed live; nothing else renders as it changes. */
function Prompt({
  assist,
  compact,
  fill,
  negative = false,
  primary,
  textareaRef,
}: {
  assist: PromptAssist;
  compact: boolean;
  fill: boolean;
  primary?: ComponentProps<typeof TextBox>["primary"];
  /** The negative prompt shows below, so the prompt keeps four rows. */
  negative?: boolean;
  textareaRef?: ComponentProps<typeof TextBox>["ref"];
}) {
  const phone = usePhone();
  const prompt = useDraft((draft) => draft.prompt);
  const mentions = usePeopleMentions();
  const tools: Action[] = assist.promptTool ? [assist.promptTool] : [];
  return (
    <PromptBox
      name="prompt"
      label="Prompt"
      ref={textareaRef}
      mentions={mentions}
      value={prompt}
      onChange={setPrompt}
      fill={fill}
      primary={primary}
      tools={tools}
      busy={assist.busy}
      after={assist.dialog}
      bare={compact}
      data-composer-prompt={compact || undefined}
      data-expanded-prompt={!compact || undefined}
      autosize={!fill}
      minRows={compact ? 1 : negative ? 4 : 3}
      maxRows={compact ? 1 : negative ? 4 : 10}
      wrap={compact ? "off" : undefined}
      // The phone's compact prompt opens the Generate sheet without raising the keyboard.
      inputMode={compact && phone ? "none" : undefined}
      onClick={compact && phone ? (event) => event.preventDefault() : undefined}
      onKeyDown={(event) => {
        // Undoing a proposal comes first; a second Escape closes the composer.
        if (event.key === "Escape" && assist.undo && !event.nativeEvent.isComposing) {
          event.preventDefault();
          assist.undo();
        }
      }}
      below={assist.below}
    />
  );
}

const NegativePrompt = memo(function NegativePrompt({
  fill,
  tool,
}: {
  fill: boolean;
  tool?: Action;
}) {
  const value = useDraft((draft) => draft.settings.negative_prompt ?? "");
  const recent = useNegativeRecent();
  return (
    <PromptBox
      name="negative"
      label="Negative Prompt"
      value={value}
      onChange={(text) => setSettings({ negative_prompt: text || undefined })}
      fill={fill}
      tools={[...(tool ? [tool] : []), recent.action]}
      popups={recent.popup}
      autosize={!fill}
      minRows={2}
      maxRows={4}
    />
  );
});

/** The composer's prompt and, where the model reads one, its negative prompt. */
export function PromptFields({
  assist,
  compact = false,
  fill = false,
  primary,
  textareaRef,
}: {
  assist: PromptAssist;
  compact?: boolean;
  fill?: boolean;
  primary?: ComponentProps<typeof TextBox>["primary"];
  textareaRef?: ComponentProps<typeof TextBox>["ref"];
}) {
  const { profile } = useComposerProfile();
  const guidance = useDraft((draft) => draft.settings.guidance_scale);
  const negative = readsNegative(profile, { guidance_scale: guidance });
  if (compact)
    return (
      <Group gap={0} wrap="nowrap">
        <Box flex={1} miw={0}>
          <Prompt assist={assist} compact fill={false} />
        </Box>
        <ReferenceCover />
      </Group>
    );
  return (
    <>
      <Prompt
        assist={assist}
        compact={false}
        fill={fill}
        negative={negative}
        primary={primary}
        textareaRef={textareaRef}
      />
      {negative && <NegativePrompt fill={fill} tool={assist.negativeTool} />}
    </>
  );
}
