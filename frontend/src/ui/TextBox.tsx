import { Textarea, VisuallyHidden } from "@mantine/core";
import { useMergedRef } from "@mantine/hooks";
import {
  type MouseEvent,
  type ReactNode,
  createContext,
  useContext,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import type { Action } from "./actions";
import { icons } from "./icons";
import { keepFocus } from "./keepFocus";
import { layerAbove } from "./popupClicks";
import { EditorField, EditorFrame, InPlaceSurface, PhoneTextEditor } from "./TextBoxEditor";
import type { TextBoxProps } from "./textBoxProps";
import { toolGroups, useBarred, useEdits, useMentionInput } from "./textBoxState";
import { BarEdit, BoxMenu, BusyLine, EditButton, InlineEdit, ToolGroup } from "./TextBoxTools";
import { useKeyboardDrop, useVisibleRect } from "./useKeyboard";
import { useOneLine } from "./useOneLine";
import { usePhone } from "./usePhone";

import classes from "./TextBox.module.css";

/**
 * Where an in-place box shows its tools while it has focus: its form's action bar, above the
 * phone keyboard.
 */
export const TextToolsBar = createContext<HTMLElement | null>(null);

/** Shared text editing with a tools menu and a full-screen phone editor. */
export function TextBox({
  value,
  onChange,
  tools,
  send,
  busy,
  popups,
  hideTools = false,
  reset,
  below,
  inline = false,
  autoFocusEditor = false,
  oneLine = false,
  expandWithin,
  submit,
  rightSection,
  onClick,
  mentions,
  fill = false,
  ...props
}: TextBoxProps) {
  const mobile = usePhone();
  const bar = useContext(TextToolsBar);
  const { mention, mentionProps } = useMentionInput(mentions, onChange, props);
  const field = useRef<HTMLTextAreaElement>(null);
  const barred = useBarred(mobile && inline, bar, field);
  // A phone box edits in place only in its form's bar or beside its own sends; others open the editor.
  const inPlace = mobile && inline && (barred || Boolean(submit));
  const phone = mobile && !inPlace;
  const [editing, setEditing] = useState(false);
  const ai = tools?.some((tool) => tool.id === "assistant" || tool.icon === icons.assistant);
  const focusTool = (event: MouseEvent) => {
    if (!ai || document.activeElement?.tagName === "TEXTAREA") keepFocus(event);
  };
  const content = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const [menuOpened, setMenuOpened] = useState(false);
  // The editor fits the room above the keyboard; closing, it fills the screen as the keyboard drops.
  const viewport = useVisibleRect(editing, false);
  const closing = useRef(false);
  const editorViewport = editing ? viewport : undefined;
  const title = (typeof props.label === "string" && props.label) || props["aria-label"] || "Text";
  // The text a phone box had when typing began: changed since, Reset returns to it.
  const [original, setOriginal] = useState<string>();
  const resetTo =
    (mobile ? undefined : reset) ?? (original && value !== original ? original : undefined);
  const { clear, copy } = useEdits({ value, onChange, resetTo, readOnly: props.readOnly, title });
  // Phones show Copy and Clear above the keyboard; desktop boxes leave them to the browser, keeping
  // only Reset and its Undo, beside the text while they can act.
  const edits: Action[] = tools ? [copy, clear] : [];
  const edit = !mobile && reset !== undefined && !clear.disabled ? clear : undefined;
  const editButtons = edits.map((action) => <EditButton key={action.id} action={action} />);
  const [active, setActive] = useState(false);
  const inBar = barred && active ? bar : null;
  const restingTools = barred && !active && !hideTools && Boolean(tools?.length || send);
  const spins =
    tools !== undefined &&
    (!phone || editing || ai) &&
    !hideTools &&
    (!barred || active || restingTools);
  const description = busy && !spins ? <BusyLine busy={busy} /> : props.description;
  const { lineProps } = useOneLine({ oneLine, expandWithin, phone, field, value, props });
  const centreTools = props.maxRows === 1 || (oneLine && Boolean(send));
  const ref = useMergedRef(field, props.ref);
  // Without tools a desktop box has no menu, and a busy tool spins its Reset instead.
  const menuless = !mobile && tools?.length === 0;
  const inlineEdit = (edit || (menuless && busy)) && (
    <InlineEdit action={edit} busy={menuless ? busy : undefined} />
  );
  const menu = tools && (
    <BoxMenu
      tools={tools}
      groups={toolGroups(tools)}
      ai={Boolean(ai)}
      phone={phone}
      // In place at rest, the button stands at the text's top, so the menu drops from it.
      position={inPlace && !inBar ? "bottom-end" : "top-end"}
      opened={menuOpened}
      onChange={setMenuOpened}
      title={title}
      busy={busy}
      more={more}
      focusTool={focusTool}
    />
  );
  const toolGroup = (
    <ToolGroup inBar={Boolean(inBar)} title={title} menu={menu} edits={edits} send={send} />
  );
  const inlineAI = inline && ai && !barred;
  const inside = Boolean(!send && !hideTools && (inlineAI || (!mobile && props.label && tools)));
  const boxTools = (
    <div className={classes.tools}>
      {mobile && (!phone || editing) && editButtons}
      {inlineEdit}
      {menu}
    </div>
  );
  const close = () => {
    if (!editing || closing.current) return;
    closing.current = true;
    setMenuOpened(false);
    setEditing(false);
    setOriginal(undefined);
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && content.current?.contains(focused)) focused.blur();
  };
  useKeyboardDrop(editing, close);
  const textarea = mention.wrap(
    <Textarea
      {...props}
      {...mentionProps}
      data-mention-slot="box"
      ref={ref}
      description={description}
      variant={inPlace ? "unstyled" : props.variant}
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
          // Reopening while the editor still fades out makes it closable again.
          closing.current = false;
          setOriginal(value);
          setEditing(true);
        }
      }}
      // While the phone editor is open, it alone carries the actions.
      rightSection={
        editing ? undefined : inside ? (
          mobile ? (
            menu
          ) : (
            boxTools
          )
        ) : restingTools ? (
          <div className={classes.restingTools} data-text-tools onMouseDown={keepFocus}>
            {menu}
            {send}
          </div>
        ) : (
          rightSection
        )
      }
      {...((inside || restingTools) && {
        rightSectionWidth: inlineAI ? 44 : inside ? "auto" : undefined,
        rightSectionPointerEvents: "all" as const,
        rightSectionProps: { style: { alignItems: "flex-start", paddingTop: inside ? 4 : 0 } },
      })}
      {...lineProps}
    />,
    "box",
  );
  const editor = (field: ReactNode) => (
    <EditorFrame
      title={title}
      below={below}
      popups={popups}
      bar={
        tools || submit || rightSection || editing
          ? {
              tools: (
                <>
                  {(phone ? editing : !inside) && menu}
                  {edits.map((action) => (
                    <BarEdit key={action.id} action={action} />
                  ))}
                  {!tools && rightSection}
                </>
              ),
              done: editing ? close : undefined,
              submit,
            }
          : undefined
      }
    >
      {field}
    </EditorFrame>
  );
  return (
    <>
      {busy && spins && <VisuallyHidden role="status">{busy}</VisuallyHidden>}
      {/* AI tools remain available beside the summary before its phone editor opens. */}
      {inPlace && submit ? (
        editor(textarea)
      ) : inPlace ? (
        // In place, the text fills the surface with its tools as icons in its corner, or only while
        // it has focus in its form's action bar.
        <InPlaceSurface
          field={field}
          onActive={(now) => {
            // Returning from its own tools keeps the text it started from.
            if (now && !active) setOriginal(value);
            if (!now) setOriginal(undefined);
            setActive(now);
          }}
        >
          <div className={classes.columned}>
            {textarea}
            {inBar ? createPortal(toolGroup, inBar) : !barred && (tools || send) && toolGroup}
          </div>
          {below && <div className={classes.below}>{below}</div>}
          {popups && <div className={classes.anchor}>{popups}</div>}
        </InPlaceSurface>
      ) : ((!phone || ai) && tools && !inside) || send ? (
        <div className={classes.columned} data-centre-tools={centreTools || undefined}>
          {textarea}
          {!editing && !hideTools && (
            <div className={classes.tools}>
              {(!phone || ai) && boxTools}
              {send}
            </div>
          )}
          {popups && <div className={classes.anchor}>{popups}</div>}
        </div>
      ) : (
        textarea
      )}
      {!editing && !inPlace && below}
      {phone && (
        <PhoneTextEditor
          opened={editing}
          onClose={close}
          onExited={() => {
            closing.current = false;
            if (field.current && !layerAbove(field.current))
              field.current.focus({ preventScroll: true });
          }}
          content={content}
          title={title}
          autoFocus={autoFocusEditor}
          viewport={editorViewport}
        >
          {editor(
            <EditorField
              title={title}
              autoFocus={autoFocusEditor}
              description={description}
              props={props}
              mention={mention}
              mentionProps={mentionProps}
              value={value}
              onChange={onChange}
              content={content}
              onLeave={close}
            />,
          )}
        </PhoneTextEditor>
      )}
    </>
  );
}
