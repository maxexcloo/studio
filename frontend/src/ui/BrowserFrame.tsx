import { Modal, VisuallyHidden } from "@mantine/core";
import { type ReactNode, useId } from "react";

import { closeWhenTop } from "./popupClicks";
import { usePhone } from "./usePhone";

/**
 * A full-screen browser of another site's media (Browse Civitai): its title, one bar of the
 * site's controls, Close, and the content scrolling beneath.
 */
export function BrowserFrame({
  title,
  bar,
  onClose,
  children,
}: {
  title: string;
  bar: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  const id = useId();
  const phone = usePhone();
  return (
    <Modal.Root
      id={id}
      opened
      fullScreen
      onClose={closeWhenTop(id, onClose)}
      styles={{
        header: { gap: "var(--mantine-spacing-xs)", flexShrink: 0, paddingBlock: 4 },
        content: { display: "flex", flexDirection: "column" },
        body: {
          display: "flex",
          flex: 1,
          flexDirection: "column",
          minHeight: 0,
          padding: 0,
          paddingBottom: "env(safe-area-inset-bottom)",
        },
      }}
    >
      <Modal.Overlay />
      <Modal.Content>
        <Modal.Header>
          <Modal.Title style={{ flexShrink: 0 }}>
            {phone ? <VisuallyHidden>{title}</VisuallyHidden> : title}
          </Modal.Title>
          {bar}
          <Modal.CloseButton aria-label="Close" />
        </Modal.Header>
        <Modal.Body>{children}</Modal.Body>
      </Modal.Content>
    </Modal.Root>
  );
}
