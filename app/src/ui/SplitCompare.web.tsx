// A split comparison on the web: the left image clipped at the divider over the right one. The
// handle is a slider: drag anywhere on the images, or focus the handle and use the arrow keys.
import { type KeyboardEvent, type PointerEvent, useRef, useState } from "react";
import { View } from "react-native";

import type { SplitCompareProps, SplitSide } from "./types";
import { Badge } from "./web/badge";

const STEP = 0.05;
const clamp = (value: number) => Math.min(1, Math.max(0, value));

function Corner({ side, end }: { end?: boolean; side: SplitSide }) {
  return (
    <Badge className={`absolute top-2 ${end ? "right-2" : "left-2"}`} variant="media">
      {side.label}
    </Badge>
  );
}

export function SplitCompare({ left, position = 0.5, right, style }: SplitCompareProps) {
  const [at, setAt] = useState(clamp(position));
  const frame = useRef<HTMLDivElement>(null);

  const follow = (event: PointerEvent) => {
    const box = frame.current?.getBoundingClientRect();
    if (box?.width) setAt(clamp((event.clientX - box.left) / box.width));
  };
  const keys: Record<string, (value: number) => number> = {
    ArrowLeft: (value) => value - STEP,
    ArrowRight: (value) => value + STEP,
    End: () => 1,
    Home: () => 0,
  };
  const key = (event: KeyboardEvent) => {
    const move = keys[event.key];
    if (!move) return;
    event.preventDefault();
    setAt((value) => clamp(move(value)));
  };
  const percent = Math.round(at * 100);

  return (
    <View style={[{ flex: 1 }, style]}>
      <div
        className="relative size-full touch-none overflow-hidden select-none"
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          follow(event);
        }}
        onPointerMove={(event) => event.buttons && follow(event)}
        ref={frame}
      >
        <img
          alt={right.label}
          className="absolute inset-0 size-full object-contain"
          src={right.src}
        />
        <img
          alt={left.label}
          className="absolute inset-0 size-full object-contain"
          src={left.src}
          style={{ clipPath: `inset(0 ${100 - percent}% 0 0)` }}
        />
        <Corner side={left} />
        <Corner end side={right} />
        <div
          aria-label={`${left.label} and ${right.label}`}
          aria-valuemax={100}
          aria-valuemin={0}
          aria-valuenow={percent}
          aria-valuetext={`${percent}% ${left.label}`}
          className="absolute inset-y-0 -ml-px w-0.5 cursor-ew-resize bg-white shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-primary"
          onKeyDown={key}
          role="slider"
          style={{ left: `${percent}%` }}
          tabIndex={0}
        >
          <span className="absolute top-1/2 left-1/2 size-8 -translate-1/2 rounded-full border border-black/20 bg-white shadow-md" />
        </div>
      </div>
    </View>
  );
}
