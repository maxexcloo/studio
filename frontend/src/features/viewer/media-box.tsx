import type { JSX } from "@solidjs/web";

import { bars } from "./layout";

/**
 * The box PhotoSwipe fits a slide of this size into: centred between the bars, clear of `right`
 * (the details panel) and never past its own size. What sits on the media, as a video's controls
 * do, goes in it; `foot` keeps its bottom edge above what floats over the media's foot.
 */
export function MediaBox(props: {
  width: number;
  height: number;
  right: number;
  foot?: string;
  children: JSX.Element;
}) {
  return (
    <div
      class="pointer-events-none absolute left-0 [container-type:size]"
      style={{ top: `${bars().top}px`, bottom: `${bars().bottom}px`, right: `${props.right}px` }}
    >
      <div
        class="absolute inset-x-0 mx-auto"
        style={{
          "--w": `min(100cqw, 100cqh * ${props.width} / ${props.height}, ${props.width}px)`,
          "--gap": `calc((100cqh - var(--w) * ${props.height} / ${props.width}) / 2)`,
          width: "var(--w)",
          top: "var(--gap)",
          bottom: `max(var(--gap), ${props.foot ?? "0px"})`,
        }}
      >
        {props.children}
      </div>
    </div>
  );
}
