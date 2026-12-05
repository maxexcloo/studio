// Sheets: a centred dialog on desktop (solid raised, 16 px corners, a dark backdrop) and a drawer
// from the bottom on phones. One scroller, a title with Close, and actions pinned in the footer.
import type { ReactNode } from "react";

import { Icon } from "./Icon";
import type { SheetProps } from "./types";
import { usePhone } from "./useWide";
import { Button } from "./web/button";
import { Dialog, DialogContent, DialogTitle } from "./web/dialog";
import { Drawer, DrawerContent, DrawerTitle } from "./web/drawer";

const titleClass = "flex-1 truncate text-base font-semibold";

export function Panel({
  children,
  footer,
  full,
  onClose,
  open,
  title,
}: SheetProps & { footer?: ReactNode; full?: boolean }) {
  const phone = usePhone();
  const head = (heading: ReactNode) => (
    <div className="flex h-14 shrink-0 items-center gap-2 pr-2 pl-4">
      {heading}
      <Button aria-label="Close" onClick={onClose} size="icon" variant="ghost">
        <Icon color="currentColor" name="close" size={18} />
      </Button>
    </div>
  );
  const body = <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>;
  const foot = footer && (
    <div className="flex shrink-0 items-center justify-end gap-2 border-t p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      {footer}
    </div>
  );
  return phone ? (
    <Drawer onOpenChange={(next) => !next && onClose()} open={open}>
      <DrawerContent className={full ? undefined : "max-h-[90dvh]"} size={full ? "full" : "auto"}>
        {head(<DrawerTitle className={titleClass}>{title}</DrawerTitle>)}
        {body}
        {foot}
      </DrawerContent>
    </Drawer>
  ) : (
    <Dialog onOpenChange={(next) => !next && onClose()} open={open}>
      <DialogContent
        className="flex max-h-[85dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-lg"
        showCloseButton={false}
      >
        {head(<DialogTitle className={titleClass}>{title}</DialogTitle>)}
        {body}
        {foot}
      </DialogContent>
    </Dialog>
  );
}

/** The shared sheet contract: a titled panel with Close and no footer. */
export function Sheet(props: SheetProps) {
  return <Panel {...props} />;
}
