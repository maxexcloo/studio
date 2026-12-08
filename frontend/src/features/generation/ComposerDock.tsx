import { Alert, Button, Group, Paper, Transition } from "@mantine/core";
import { useDisclosure, useMergedRef } from "@mantine/hooks";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import {
  type CSSProperties,
  memo,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { queries } from "studio-web";

import { useMotionDuration } from "../../ui/Appearance";
import { TextEntrySheet } from "../../ui/TextEntrySheet";
import { useKeyboard, useTypingIn } from "../../ui/useKeyboard";
import { usePhone, useTouch } from "../../ui/usePhone";
import { ComposerForm, preloadComposerEditor } from "./composer/ComposerForm";
import { loadDrafts, showKind } from "./composer/draft";
import type { Kind } from "./composer/models";
import { useDockDismiss } from "./composer/useDockDismiss";
import { useDockInput } from "./composer/useDockInput";

import classes from "./composer/ComposerDock.module.css";

/**
 * The gallery's generation composer; it answers `useOpenComposer` and shared images. The gallery
 * passes what it needs from its route and history state, so stepping through the viewer doesn't
 * render it.
 */
export const ComposerDock = memo(function ComposerDock({
  kind,
  compose,
  shared,
  opening,
  onBack,
  onDropState,
  onKindChange,
  onCompared,
}: {
  /** The gallery's output, which new drafts make. */
  kind: Kind;
  /** Keeps the composer open (`?compose=1`) until it closes. */
  compose: boolean;
  /** A reference picture shared to the installed app. */
  shared: string;
  /** The key of a navigation from `useOpenComposer`, asking the composer to open. */
  opening: string;
  onBack?: () => void;
  onDropState: (name: "compose" | "shared") => void;
  onKindChange: (kind: Kind) => void;
  onCompared: (comparisonId: string) => void;
}) {
  // Each account keeps its own drafts in this browser; the gallery's page sets the output.
  const account = useQuery(queries.me()).data?.id;
  useLayoutEffect(() => {
    loadDrafts(`studio-composer-draft:${account ?? "local"}`);
    showKind(kind);
  }, [account, kind]);
  const [opened, { open, close }] = useDisclosure(compose);
  // The compact bar stays under the expanded panel until it has slid in, so nothing blinks and
  // keystrokes typed meanwhile land in the shared draft.
  const [expanded, setExpanded] = useState(opened);
  const [compactFocused, setCompactFocused] = useState(false);
  // Exactly one prompt is exposed: the compact bar until the panel has slid in or taken focus.
  const handingOver = opened && !expanded && compactFocused;
  const phone = usePhone();
  const motionDuration = useMotionDuration();
  const dock = useRef<HTMLDivElement>(null);
  const returningFocus = useRef(false);
  const focusIntent = useRef("[data-profile-picker]");
  const input = useDockInput(shared, () => onDropState("shared"));
  const controlsId = useId();
  const leavingSource = useRef(false);
  // Phones type in the Generate sheet instead, so the dock stays put there. On other touch screens
  // (a phone held sideways, a tablet) only typing in the dock lifts it above the keyboard, and the
  // open panel fits the room left above it (`--dock-room`); a desktop keeps its own scroll.
  const touch = useTouch();
  const typingInDock = useTypingIn(!phone && touch, (field) =>
    Boolean(dock.current?.contains(field)),
  );
  const dockKeyboard = useKeyboard(typingInDock);
  useEffect(() => {
    if (compose) open();
  }, [compose, open]);
  // An action staging a draft (`useOpenComposer`) opens the composer with its prompt focused, even
  // when it is already open; phones bring up the sheet and leave the keyboard down.
  const openForDraft = useEffectEvent(() => {
    leavingSource.current = false;
    focusIntent.current = "[data-expanded-prompt]";
    open();
    if (phone) return;
    const frame = requestAnimationFrame(() =>
      dock.current
        ?.querySelector<HTMLElement>("[data-expanded-prompt]")
        ?.focus({ preventScroll: true }),
    );
    return () => cancelAnimationFrame(frame);
  });
  useEffect(() => {
    if (opening) return openForDraft();
  }, [opening]);
  const shareRetry = input.shareError && (
    <Alert color="red" title="Couldn't Add Shared Image">
      <Group justify="space-between">
        {input.shareError}
        <Button variant="default" size="compact-sm" onClick={input.retryShare}>
          Retry
        </Button>
      </Group>
    </Alert>
  );
  function collapse(restoreFocus = true) {
    returningFocus.current = restoreFocus;
    close();
    setExpanded(false);
    if (compose) onDropState("compose");
  }
  const leave = (restoreFocus = true) => {
    if (onBack) {
      if (leavingSource.current) return;
      leavingSource.current = true;
    }
    collapse(restoreFocus && !onBack);
    onBack?.();
  };
  const submitted = ({ comparison }: { comparison?: number }) => {
    if (comparison === undefined) {
      // Phones close the sheet back to the bar, uncovering the run's tiles in the gallery.
      if (onBack) leave();
      else if (phone) collapse(false);
      return;
    }
    collapse();
    onCompared(String(comparison));
  };
  const back = onBack && (
    <Button
      size="xs"
      variant="subtle"
      leftSection={<ArrowLeft size={16} />}
      onClick={() => leave()}
    >
      Back to Source
    </Button>
  );
  function focusCompact() {
    if (!returningFocus.current) return;
    dock.current
      ?.querySelector<HTMLTextAreaElement>("[data-composer-prompt]")
      ?.focus({ preventScroll: true });
    returningFocus.current = false;
  }
  const dismiss = useDockDismiss({
    dock,
    expand: () => {
      focusIntent.current = "[data-expanded-prompt]";
      open();
    },
    leave,
    opened,
    phone,
  });
  const dockRef = useMergedRef(dock, dismiss.ref);
  useEffect(() => {
    if (phone) return;
    const frame = requestAnimationFrame(() => {
      if (opened)
        dock.current
          ?.querySelector<HTMLElement>(focusIntent.current)
          ?.focus({ preventScroll: true });
      else focusCompact();
    });
    return () => cancelAnimationFrame(frame);
  }, [opened, phone]);
  const form = { onKindChange, onSubmitted: submitted };
  return (
    <>
      <div
        ref={dockRef}
        className={classes.dock}
        data-composer-dock
        hidden={phone && opened && expanded}
        data-reference-drop={input.dragging || undefined}
        {...input.handlers}
        {...dismiss.handlers}
        style={
          {
            ...(typingInDock && {
              "--dock-keyboard-inset": `${dockKeyboard.inset}px`,
              "--dock-room": `${window.innerHeight - dockKeyboard.top - dockKeyboard.inset}px`,
            }),
          } as CSSProperties
        }
      >
        {(!opened || !expanded) && (
          <Paper
            radius="xl"
            shadow="xl"
            className={classes.compactSurface}
            // While handing over, it leaves the accessibility tree once focus has moved on.
            aria-hidden={(opened && !compactFocused) || undefined}
            onPointerEnter={preloadComposerEditor}
            onFocus={() => {
              void preloadComposerEditor();
              setCompactFocused(true);
            }}
            onBlur={() => setCompactFocused(false)}
            onClick={(event) => {
              if (
                (event.target as HTMLElement).closest('button,a,[role="radio"],input[type="radio"]')
              )
                return;
              focusIntent.current = "[data-expanded-prompt]";
              open();
            }}
          >
            {!opened && shareRetry}
            {!opened && back}
            <ComposerForm compact {...form} />
          </Paper>
        )}
        {!phone && (
          <Transition
            mounted={opened}
            transition="slide-up"
            duration={motionDuration}
            onEntered={() => setExpanded(true)}
            onExited={focusCompact}
          >
            {(styles) => (
              <Paper
                withBorder
                p="md"
                radius="xl"
                shadow="xl"
                className={classes.surface}
                style={{ ...styles, bottom: 0, position: "absolute", width: "100%" }}
              >
                <div
                  id={controlsId}
                  role="region"
                  aria-label="Generate"
                  aria-hidden={handingOver || !opened || undefined}
                  inert={!opened}
                >
                  {shareRetry}
                  {back}
                  <ComposerForm
                    {...form}
                    focusPrompt={focusIntent.current === "[data-expanded-prompt]"}
                  />
                </div>
              </Paper>
            )}
          </Transition>
        )}
      </div>
      {phone && (
        <TextEntrySheet
          id="generate"
          opened={opened}
          onClose={leave}
          title="Generate"
          fieldTitles={{ negative: "Negative Prompt", prompt: "Prompt" }}
          hidden={handingOver}
          onPaste={input.handlers.onPaste}
          onDragOver={input.handlers.onDragOver}
          onDrop={input.handlers.onDrop}
          returnFocus={false}
          onEnterTransitionEnd={() => setExpanded(true)}
          onExitTransitionEnd={focusCompact}
        >
          {({ done }) => (
            <>
              {shareRetry}
              <ComposerForm fill onDone={done} {...form} />
            </>
          )}
        </TextEntrySheet>
      )}
    </>
  );
});
