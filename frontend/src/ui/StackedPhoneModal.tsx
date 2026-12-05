import { FocusTrap, Modal, getDefaultZIndex } from "@mantine/core";
import { useFocusReturn } from "@mantine/hooks";
import { type ReactNode, useId } from "react";

import { PhoneModal } from "./PhoneModal";
import { closeWhenTop } from "./popupClicks";
import { useLastWhileClosing } from "./useLastWhileClosing";
import { usePhone } from "./usePhone";

export function StackedPhoneModal({
  opened,
  title,
  onClose,
  children,
}: {
  opened: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const phone = usePhone();
  const id = useId();
  const returnFocus = useFocusReturn({ opened, shouldReturnFocus: false });
  // Keep the contents until the close transition ends.
  const shown = useLastWhileClosing(opened ? { title, children } : null);
  return (
    <Modal.Stack>
      <PhoneModal
        id={id}
        stackId={id}
        opened={opened}
        onClose={closeWhenTop(id, onClose)}
        title={shown?.title}
        returnFocus={false}
        onExitTransitionEnd={returnFocus}
        zIndex={phone ? undefined : getDefaultZIndex("overlay")}
      >
        <FocusTrap.InitialFocus data-stacked-modal-initial-focus />
        {shown?.children}
      </PhoneModal>
    </Modal.Stack>
  );
}
