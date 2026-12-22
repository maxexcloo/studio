import type { JSX } from "@solidjs/web";

/** What dropping a file here does, over the region that takes it while a file is dragged over. */
export const DropHint = (props: { class?: string; children: JSX.Element }) => (
  <div
    class={[
      "pointer-events-none absolute z-(--layer-raised) grid place-items-center border-2 border-dashed border-foreground/40 bg-background/70 text-sm font-medium",
      props.class,
    ]}
  >
    {props.children}
  </div>
);
