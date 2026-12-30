import type { JSX } from "@solidjs/web";

/** A form's inline error: a line of danger text, or `boxed` on a soft danger banner. */
export const ErrorMessage = (props: { children: JSX.Element; boxed?: boolean; class?: string }) => (
  <p
    role="alert"
    class={[
      props.boxed
        ? "rounded-field bg-danger-soft px-3 py-2 text-sm text-danger-soft-foreground"
        : "text-xs text-danger",
      props.class,
    ]}
  >
    {props.children}
  </p>
);
