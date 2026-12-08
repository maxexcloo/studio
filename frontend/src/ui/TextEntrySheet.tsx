import { Drawer, type DrawerProps, FocusTrap } from "@mantine/core";
import { type CSSProperties, type ReactNode, useId, useRef } from "react";

import { fullScreenRise, motionTransition } from "../theme";
import { useMotionDuration } from "./Appearance";
import { closeWhenTop } from "./popupClicks";
import { useKeyboard, useTypingIn } from "./useKeyboard";
import { useSwipeClose } from "./useSwipeClose";

import classes from "./TextEntrySheet.module.css";

type SheetProps = Pick<
  DrawerProps,
  | "opened"
  | "onClose"
  | "onPaste"
  | "onDragOver"
  | "onDrop"
  | "returnFocus"
  | "onEnterTransitionEnd"
  | "onExitTransitionEnd"
  | "zIndex"
> & {
  id?: string;
  title: string;
  hidden?: boolean;
  children: ReactNode;
};

/** A full-height phone drawer whose fields follow the keyboard. */
export function TextEntrySheet({ id, title, hidden, onClose, children, ...props }: SheetProps) {
  const generatedId = useId();
  const sheetId = id ?? generatedId;
  const sheet = useRef<HTMLElement>(null);
  const focusedField = useTypingIn(props.opened, (input) => input);
  const keyboard = useKeyboard(
    props.opened && Boolean(focusedField && sheet.current?.contains(focusedField)),
    sheet,
  );
  const swipe = useSwipeClose(onClose, props.opened && !hidden && !keyboard.inset);
  const motion = motionTransition(useMotionDuration());
  return (
    <Drawer.Root
      {...props}
      id={sheetId}
      onClose={closeWhenTop(sheetId, onClose)}
      position="bottom"
      size="100%"
      transitionProps={{ ...motion, transition: fullScreenRise }}
      classNames={{
        content: classes.sheet,
        header: classes.header,
        body: classes.body,
      }}
      styles={{
        content: {
          translate: keyboard.top ? `0 ${keyboard.top}px` : undefined,
          "--keyboard-inset": `${keyboard.inset}px`,
        } as CSSProperties,
      }}
    >
      <Drawer.Overlay />
      <Drawer.Content {...swipe}>
        <Drawer.Header>
          <Drawer.Title>{title}</Drawer.Title>
          <Drawer.CloseButton aria-label={`Close ${title}`} />
        </Drawer.Header>
        <Drawer.Body>
          <FocusTrap.InitialFocus />
          <div
            ref={(panel) => {
              sheet.current = panel?.closest<HTMLElement>(".mantine-Drawer-content") ?? null;
            }}
            className={classes.panel}
            aria-hidden={hidden || !props.opened || undefined}
            inert={!props.opened}
          >
            {children}
          </div>
        </Drawer.Body>
      </Drawer.Content>
    </Drawer.Root>
  );
}
