import {
  ActionIcon,
  Button,
  FocusTrap,
  Modal,
  Textarea,
  type TextareaProps,
  Tooltip,
  getDefaultZIndex,
} from "@mantine/core";
import { ArrowUp } from "lucide-react";
import type { CSSProperties, KeyboardEvent, ReactNode, RefObject } from "react";

import { keepFocus } from "./keepFocus";
import { layerAbove, popupLayer } from "./popupClicks";
import type { useMentionInput } from "./textBoxState";
import type { useVisibleRect } from "./useKeyboard";

import classes from "./TextBox.module.css";

/**
 * A phone box's full-screen editor. It fits the room above the keyboard (`viewport`); closing, it
 * fills the screen as the keyboard drops. Escape closes it, after any layer above it.
 */
export function PhoneTextEditor({
  opened,
  onClose,
  onExited,
  content,
  title,
  autoFocus,
  viewport,
  children,
}: {
  opened: boolean;
  onClose: () => void;
  onExited: () => void;
  content: RefObject<HTMLDivElement | null>;
  title: string;
  autoFocus: boolean;
  viewport: ReturnType<typeof useVisibleRect>;
  children: ReactNode;
}) {
  return (
    <Modal.Root
      opened={opened}
      onClose={onClose}
      fullScreen
      zIndex={getDefaultZIndex("overlay")}
      closeOnEscape={false}
      returnFocus={false}
      onExitTransitionEnd={onExited}
      // A column of header and body. Inline, since Paper's `display: block` has a module class's
      // specificity.
      styles={{ content: { display: "flex", flexDirection: "column", overflow: "clip" } }}
      classNames={{ body: classes.body }}
    >
      <Modal.Overlay />
      {/* Modal.Content drops onKeyDown, so Escape is caught in the capture phase. */}
      <Modal.Content
        ref={content}
        data-composer-layer
        aria-label={title}
        aria-hidden={!opened || undefined}
        inert={!opened}
        style={
          {
            translate: viewport?.y ? `0 ${viewport.y}px` : undefined,
            height: viewport?.height,
            maxHeight: viewport?.height,
            "--text-editor-safe-bottom":
              viewport && window.innerHeight - viewport.y - viewport.height > 100
                ? "0px"
                : undefined,
          } as CSSProperties
        }
        onKeyDownCapture={(event: KeyboardEvent) => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
          // A tool's menu, portalled outside the editor, closes on its own Escape first.
          if (layerAbove(content.current, event)) return;
          if (!content.current?.contains(event.target as Node)) return;
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }}
      >
        {!autoFocus && <FocusTrap.InitialFocus />}
        <Modal.Header>
          <Modal.Title>{title}</Modal.Title>
          <Modal.CloseButton aria-label={`Close ${title}`} />
        </Modal.Header>
        <Modal.Body>{children}</Modal.Body>
      </Modal.Content>
    </Modal.Root>
  );
}

/**
 * An in-place box's surface: the text fills it with its tools as icons in its corner, or only
 * while it has focus in its form's action bar. Its tools and their menu, wherever they stand, keep
 * the text active.
 */
export function InPlaceSurface({
  field,
  onActive,
  children,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  onActive: (active: boolean) => void;
  children: ReactNode;
}) {
  return (
    <div
      className={classes.editor}
      data-text-editor
      onFocus={(event) => {
        if (event.target === (field.current as EventTarget | null)) onActive(true);
      }}
      onBlur={(event) => {
        const next = event.relatedTarget as Element | null;
        if (!next || !(next === field.current || next.closest(`${popupLayer}, [data-text-tools]`)))
          onActive(false);
      }}
    >
      {children}
    </div>
  );
}

/**
 * The phone editor's text. Dismissing the keyboard (iOS Done or hide) blurs it and returns to the
 * page (`onLeave`); a tool's menu taking focus keeps the editor.
 */
export function EditorField({
  title,
  autoFocus,
  description,
  props,
  mention,
  mentionProps,
  value,
  onChange,
  content,
  onLeave,
}: ReturnType<typeof useMentionInput> & {
  title: string;
  autoFocus: boolean;
  description: ReactNode;
  props: Pick<TextareaProps, "maxLength" | "placeholder" | "spellCheck">;
  value: string;
  onChange: (value: string) => void;
  content: RefObject<HTMLDivElement | null>;
  onLeave: () => void;
}) {
  return mention.wrap(
    <Textarea
      aria-label={title}
      data-mention-slot="editor"
      data-autofocus={autoFocus || undefined}
      description={description}
      placeholder={props.placeholder}
      maxLength={props.maxLength}
      spellCheck={props.spellCheck}
      {...mentionProps}
      variant="unstyled"
      classNames={{ root: classes.field, wrapper: classes.field, input: classes.input }}
      value={value}
      onChange={(event) => onChange(event.currentTarget.value)}
      onBlur={(event) => {
        const target = event.relatedTarget as Node | null;
        if (!content.current?.contains(target) && !(target as Element | null)?.closest(popupLayer))
          onLeave();
      }}
    />,
    "editor",
  );
}

/** A send above the keyboard; a `cancel` one makes the row a dialog's footer: Cancel, then the verb. */
export type TextSend = { label: string; disabled: boolean; onSubmit: () => void; cancel?: boolean };

/** An in-place phone box's sends above the keyboard: icons, then the named primary last. */
function TextSends({ submit }: { submit: TextSend[] }) {
  const dialog = submit.some((each) => each.cancel);
  return submit.map((each, index) =>
    each.cancel ? (
      <Button
        key={each.label}
        variant="default"
        disabled={each.disabled}
        onPointerDown={keepFocus}
        onClick={each.onSubmit}
      >
        {each.label}
      </Button>
    ) : index < submit.length - 1 ? (
      <Tooltip key={each.label} label={each.label}>
        <ActionIcon
          aria-label={each.label}
          variant="subtle"
          color="gray"
          disabled={each.disabled}
          onPointerDown={keepFocus}
          onClick={each.onSubmit}
        >
          <ArrowUp size={16} />
        </ActionIcon>
      </Tooltip>
    ) : (
      <Button
        key={each.label}
        aria-label={each.label}
        radius={dialog ? undefined : "xl"}
        rightSection={dialog ? undefined : <ArrowUp size={16} />}
        disabled={each.disabled}
        // Sending before the keyboard drops keeps the text's blur from closing first.
        onPointerDown={keepFocus}
        onClick={each.onSubmit}
      >
        {each.label}
      </Button>
    ),
  );
}

/**
 * The phone editor's column, or an in-place box's with its own sends: the text, anything below it,
 * then any `bar`, where tools and sends share the pinned row above the keyboard.
 */
export function EditorFrame({
  title,
  below,
  popups,
  bar,
  children,
}: {
  title: string;
  below?: ReactNode;
  popups?: ReactNode;
  bar?: { tools: ReactNode; done?: () => void; submit?: TextSend[] };
  children: ReactNode;
}) {
  return (
    <div className={classes.editor} data-text-editor>
      {children}
      {below && <div className={classes.below}>{below}</div>}
      {bar && (
        <div className={`${classes.toolbar} ${classes.footerSurface}`} onMouseDown={keepFocus}>
          <div className={classes.barTools} role="group" aria-label={`${title} Tools`}>
            {bar.tools}
          </div>
          <div className={classes.sends}>
            {bar.done && (
              <Button radius="xl" onPointerDown={keepFocus} onClick={bar.done}>
                Done
              </Button>
            )}
            {bar.submit && <TextSends submit={bar.submit} />}
          </div>
        </div>
      )}
      {popups && <div className={classes.anchor}>{popups}</div>}
    </div>
  );
}
