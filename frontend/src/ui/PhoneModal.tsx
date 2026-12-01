import { Modal, type ModalProps } from "@mantine/core";

import { usePhone } from "./usePhone";

/** A dialog that fills the screen on phones. */
export function PhoneModal(props: ModalProps) {
  return <Modal fullScreen={usePhone()} {...props} />;
}
