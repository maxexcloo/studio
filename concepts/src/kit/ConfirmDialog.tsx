import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";

import { Button } from "./Button";
import { useScheme } from "./scheme";

import styles from "./ConfirmDialog.module.css";

type ConfirmDialogProps = {
  /** Defaults to "Cancel". */
  cancelLabel?: string;
  confirmLabel: string;
  /** Says what will happen, including whether it can be undone. */
  description: string;
  /** Destructive confirmations are red and never the default action. */
  destructive?: boolean;
  isOpen: boolean;
  onConfirm: () => void;
  onOpenChange: (open: boolean) => void;
  title: string;
};

/** A centred confirmation: one question, Cancel and one confirming action. Escape cancels. */
export function ConfirmDialog({
  cancelLabel = "Cancel",
  confirmLabel,
  description,
  destructive,
  isOpen,
  onConfirm,
  onOpenChange,
  title,
}: ConfirmDialogProps) {
  const scheme = useScheme();
  return (
    <ModalOverlay className={styles.overlay} isOpen={isOpen} onOpenChange={onOpenChange}>
      <Modal className={styles.modal} data-scheme={scheme}>
        <Dialog className={styles.dialog} role="alertdialog">
          {({ close }) => (
            <>
              <Heading className={styles.title} slot="title">
                {title}
              </Heading>
              <p className={styles.description}>{description}</p>
              <div className={styles.actions}>
                <Button autoFocus={destructive} onPress={close} wide>
                  {cancelLabel}
                </Button>
                <Button
                  onPress={() => {
                    close();
                    onConfirm();
                  }}
                  variant={destructive ? "danger" : "primary"}
                  wide
                >
                  {confirmLabel}
                </Button>
              </div>
            </>
          )}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
