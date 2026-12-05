// A surface that stays dark in both schemes, such as the Dream stage, and its capsule action bar.
import type { StageBarProps, StageProps } from "./types";

export function Stage({ children }: StageProps) {
  return (
    <div className="dark flex min-h-0 flex-1 flex-col bg-black text-foreground">{children}</div>
  );
}

export function StageBar({ children }: StageBarProps) {
  return (
    <div className="mx-3 mb-[calc(env(safe-area-inset-bottom)+12px)] flex max-w-[calc(100%-1rem)] items-center gap-1 self-center rounded-full border border-border bg-popover px-2 py-2.5 max-sm:mx-2 max-sm:px-1.5">
      {children}
    </div>
  );
}
