import { Button } from "@mantine/core";

import { DialogFooter } from "./ConfirmDialog";
import { EmptyState } from "./EmptyState";
import { PhoneModal } from "./PhoneModal";

const message = (name: string) => `${name} is still moving to this Studio.`;

/** The place of a screen not yet ported: one subdued line, as an empty view shows. */
export function PortingState({ name, fill = false }: { name: string; fill?: boolean }) {
  return <EmptyState fill={fill}>{message(name)}</EmptyState>;
}

/** A browser that opens over the page, while its screen is not yet ported. */
export function PortingDialog({ name, onClose }: { name: string; onClose: () => void }) {
  return (
    <PhoneModal opened onClose={onClose} title={name} size="md">
      <PortingState name={name} />
      <DialogFooter>
        <Button onClick={onClose}>Close</Button>
      </DialogFooter>
    </PhoneModal>
  );
}
