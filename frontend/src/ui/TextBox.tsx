import { Button, FocusTrap, Textarea, VisuallyHidden, getDefaultZIndex } from "@mantine/core";
import { useMergedRef } from "@mantine/hooks";
import { type MouseEvent, useId, useRef, useState } from "react";

import { icons } from "./icons";
import { keepFocus } from "./keepFocus";
import { PhoneModal } from "./PhoneModal";
import { closeWhenTop } from "./popupClicks";
import type { TextBoxProps } from "./textBoxProps";
import { toolGroups, useEdits, useMentionInput } from "./textBoxState";
import { BoxMenu, BusyLine, InlineEdit } from "./TextBoxTools";
import { useVisibleRect } from "./useKeyboard";
import { useOneLine } from "./useOneLine";
import { usePhone } from "./usePhone";

import classes from "./TextBox.module.css";

/**
 * Shared text editing with a tools menu. Desktop edits in place; a phone box shows its text as a
 * summary, and tapping it opens one full-screen editor with the title, Done and the tools menu.
 */
export function TextBox({
  value,
  onChange,
  tools,
  send,
  busy,
  popups,
  reset,
  below,
  inline = false,
  oneLine = false,
  expandWithin,
  primary,
  rightSection,
  onClick,
  mentions,
  fill = false,
  ...props
}: TextBoxProps) {
  const phone = usePhone();
  const id = useId();
  const { mention, mentionProps } = useMentionInput(mentions, onChange, props);
  const field = useRef<HTMLTextAreaElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState(false);
  const [menuOpened, setMenuOpened] = useState(false);
  // The editor fits the room above the keyboard.
  const viewport = useVisibleRect(editing, false);
  const ai = tools?.some((tool) => tool.id === "assistant" || tool.icon === icons.assistant);
  const focusTool = (event: MouseEvent) => {
    if (!ai || document.activeElement?.tagName === "TEXTAREA") keepFocus(event);
  };
  const title = (typeof props.label === "string" && props.label) || props["aria-label"] || "Text";
  // The text a phone box had when editing began: Reset returns to it.
  const [original, setOriginal] = useState<string>();
  const resetTo =
    (phone ? undefined : reset) ?? (original && value !== original ? original : undefined);
  const { clear, copy } = useEdits({ value, onChange, resetTo, readOnly: props.readOnly, title });
  // Desktop leaves Copy and Clear to the browser, keeping only Reset and its Undo beside the text
  // while they can act; the phone editor's menu holds all of them.
  const edit = !phone && reset !== undefined && !clear.disabled ? clear : undefined;
  const spins = tools !== undefined && (!phone || editing || ai);
  const description = busy && !spins ? <BusyLine busy={busy} /> : props.description;
  const { lineProps } = useOneLine({ oneLine, expandWithin, phone, field, value, props });
  const centreTools = props.maxRows === 1 || (oneLine && Boolean(send));
  const ref = useMergedRef(field, props.ref);
  // Without tools a desktop box has no menu, and a busy tool spins its Reset instead.
  const menuless = !phone && tools?.length === 0;
  const inlineEdit = (edit || (menuless && busy)) && (
    <InlineEdit action={edit} busy={menuless ? busy : undefined} />
  );
  const menu = (groups = toolGroups(tools)) =>
    tools && (
      <BoxMenu
        tools={tools}
        groups={groups}
        ai={Boolean(ai)}
        position={editing ? "bottom-end" : "top-end"}
        opened={menuOpened}
        onChange={setMenuOpened}
        title={title}
        busy={busy}
        more={more}
        focusTool={focusTool}
      />
    );
  const inlineAI = inline && ai;
  const inside = Boolean(!send && (inlineAI || (!phone && props.label && tools)));
  const boxTools = (
    <div className={classes.tools}>
      {inlineEdit}
      {menu()}
    </div>
  );
  const close = () => {
    setMenuOpened(false);
    setEditing(false);
    setOriginal(undefined);
  };
  const textarea = mention.wrap(
    <Textarea
      {...props}
      {...mentionProps}
      data-mention-slot="box"
      ref={ref}
      description={description}
      // While the phone editor is open, it alone is the box.
      aria-hidden={editing || undefined}
      value={value}
      onChange={(event) => onChange(event.currentTarget.value)}
      // Filling, the box takes its height from the dialog rather than its text.
      {...(phone && fill && { autosize: false, wrapperProps: { "data-text-fill": "" } })}
      // A phone box only summarises its text, which the editor scrolls instead; tapping it opens
      // the editor without raising the keyboard.
      styles={phone ? { input: { overflowY: "hidden" } } : undefined}
      inputMode={phone ? "none" : props.inputMode}
      onClick={(event) => {
        onClick?.(event);
        if (phone && !event.defaultPrevented && !props.readOnly && !props.disabled) {
          setOriginal(value);
          setEditing(true);
        }
      }}
      rightSection={editing ? undefined : inside ? (phone ? menu() : boxTools) : rightSection}
      {...(inside && {
        rightSectionWidth: inlineAI ? 44 : "auto",
        rightSectionPointerEvents: "all" as const,
        rightSectionProps: {
          style: { alignItems: "flex-start", paddingTop: "var(--mantine-spacing-2xs)" },
        },
      })}
      {...lineProps}
    />,
    "box",
  );
  const anchor = popups && <div className={classes.anchor}>{popups}</div>;
  // AI tools remain available beside a phone's summary before its editor opens.
  const beside = Boolean(((!phone || ai) && tools && !inside) || send);
  return (
    <>
      {busy && spins && <VisuallyHidden role="status">{busy}</VisuallyHidden>}
      {beside ? (
        <div className={classes.columned} data-centre-tools={centreTools || undefined}>
          {textarea}
          {!editing && (
            <div className={classes.tools}>
              {(!phone || ai) && boxTools}
              {send}
            </div>
          )}
          {!editing && anchor}
        </div>
      ) : (
        textarea
      )}
      {!editing && below}
      {phone && (
        <PhoneModal
          id={id}
          opened={editing}
          onClose={closeWhenTop(id, close)}
          title={title}
          withCloseButton={false}
          zIndex={getDefaultZIndex("overlay")}
          data-composer-layer
          classNames={{ body: classes.body }}
          // A column of header and body that follows the room above the keyboard.
          styles={{
            content: {
              display: "flex",
              flexDirection: "column",
              overflow: "clip",
              translate: viewport?.y ? `0 ${viewport.y}px` : undefined,
              height: viewport?.height,
              maxHeight: viewport?.height,
              "--text-editor-safe-bottom":
                viewport && window.innerHeight - viewport.y - viewport.height > 100
                  ? "0px"
                  : undefined,
            },
          }}
          headerActions={
            <>
              {menu([...toolGroups(tools), tools ? [copy, clear] : []])}
              <Button variant={primary ? "default" : "filled"} onClick={close}>
                Done
              </Button>
              {primary && (
                <Button
                  disabled={primary.disabled}
                  onClick={() => {
                    close();
                    primary.onClick();
                  }}
                >
                  {primary.label}
                </Button>
              )}
            </>
          }
        >
          <FocusTrap.InitialFocus />
          {mention.wrap(
            <Textarea
              aria-label={title}
              data-mention-slot="editor"
              description={description}
              placeholder={props.placeholder}
              maxLength={props.maxLength}
              spellCheck={props.spellCheck}
              {...mentionProps}
              variant="unstyled"
              classNames={{ root: classes.field, wrapper: classes.field, input: classes.input }}
              value={value}
              onChange={(event) => onChange(event.currentTarget.value)}
            />,
            "editor",
          )}
          {below && <div className={classes.below}>{below}</div>}
          {editing && anchor}
        </PhoneModal>
      )}
    </>
  );
}
