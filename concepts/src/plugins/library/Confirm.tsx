import { useState } from "react";

import { Button, ConfirmDialog } from "@/kit";

type ConfirmProps = {
  /** The destructive action's label, e.g. "Delete Model". */
  action: string;
  /** What happens, and whether it can be undone. */
  description: string;
  onConfirm: () => void;
};

/** A destructive button that asks first. */
export function Confirm({ action, description, onConfirm }: ConfirmProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onPress={() => setOpen(true)} variant="danger" wide>
        {action}
      </Button>
      <ConfirmDialog
        confirmLabel={action}
        description={description}
        destructive
        isOpen={open}
        onConfirm={onConfirm}
        onOpenChange={setOpen}
        title={`${action}?`}
      />
    </>
  );
}
