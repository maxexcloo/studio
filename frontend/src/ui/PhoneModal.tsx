import { Group, Modal, type ModalProps, useProps } from "@mantine/core";
import type { ReactNode } from "react";

import { usePhone } from "./usePhone";

/** A dialog that fills the screen on phones. */
export function PhoneModal({
  headerActions,
  ...props
}: ModalProps & { headerActions?: ReactNode }) {
  const phone = usePhone();
  return headerActions === undefined ? (
    <Modal fullScreen={phone} {...props} />
  ) : (
    <ActionHeaderModal fullScreen={phone} {...props} headerActions={headerActions} />
  );
}

function ActionHeaderModal({ headerActions, ...props }: ModalProps & { headerActions: ReactNode }) {
  const {
    title,
    children,
    withOverlay = true,
    withCloseButton = true,
    overlayProps,
    closeButtonProps,
    stackId: _stackId,
    ...root
  } = useProps("Modal", {}, props);
  return (
    <Modal.Root {...root}>
      {withOverlay && <Modal.Overlay {...overlayProps} />}
      <Modal.Content>
        <Modal.Header>
          <Modal.Title
            miw={0}
            style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
          >
            {title}
          </Modal.Title>
          <Group gap="xs" wrap="nowrap" ml="auto">
            {headerActions}
            {withCloseButton && <Modal.CloseButton {...closeButtonProps} m={0} />}
          </Group>
        </Modal.Header>
        <Modal.Body>{children}</Modal.Body>
      </Modal.Content>
    </Modal.Root>
  );
}
