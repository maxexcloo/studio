import type { JSX } from "@solidjs/web";

/** A screen's content on the shared inset: full width for media pages, a reading width for chat, settings and the library. */
export const Page = (props: {
  width?: "full" | "reading";
  class?: string;
  children: JSX.Element;
}) => (
  <div
    class={[
      "mx-auto w-full px-(--page-inset)",
      { "max-w-3xl": props.width === "reading" },
      props.class,
    ]}
  >
    {props.children}
  </div>
);
