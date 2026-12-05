import type { CaptionProps } from "./types";

export function Caption({ lines, text, tone }: CaptionProps) {
  return (
    <p
      className={tone === "danger" ? "text-xs text-destructive" : "text-xs text-muted-foreground"}
      style={
        lines
          ? {
              WebkitLineClamp: lines,
              display: "-webkit-box",
              overflow: "hidden",
              WebkitBoxOrient: "vertical",
            }
          : undefined
      }
    >
      {text}
    </p>
  );
}
