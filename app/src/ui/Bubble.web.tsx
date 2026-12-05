import { cn } from "cn";

import type { BubbleProps } from "./types";

export function Bubble({ from, text }: BubbleProps) {
  return (
    <p
      className={cn(
        "text-base whitespace-pre-wrap",
        from === "user" && "max-w-[80%] self-end rounded-[18px] bg-secondary px-3.5 py-2",
      )}
    >
      {text}
    </p>
  );
}
