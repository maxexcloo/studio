import type { CaptionProps } from "./types";

export function Caption({ lines, text }: CaptionProps) {
  return (
    <p
      className="text-xs text-muted-foreground"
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
