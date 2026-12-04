import { useState } from "react";

import { Button, FormGroup, FormRow, Sheet, Stack } from "@/kit";

type ConfirmProps = {
  /** The destructive action's label, e.g. "Delete Model". */
  action: string;
  /** What happens, and whether it can be undone. */
  description: string;
  onConfirm: () => void;
  subject: string;
};

/** A destructive button that asks first, in a fitted sheet, before it acts. */
export function Confirm({ action, description, onConfirm, subject }: ConfirmProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onPress={() => setOpen(true)} variant="danger" wide>
        {action}
      </Button>
      <Sheet detents="fit" isOpen={open} onOpenChange={setOpen} title={`${action}?`}>
        <Stack gap={4}>
          <FormGroup>
            <FormRow detail={description} label={subject} />
          </FormGroup>
          <Button
            onPress={() => {
              setOpen(false);
              onConfirm();
            }}
            variant="danger"
            wide
          >
            {action}
          </Button>
          <Button onPress={() => setOpen(false)} variant="plain" wide>
            Cancel
          </Button>
        </Stack>
      </Sheet>
    </>
  );
}
