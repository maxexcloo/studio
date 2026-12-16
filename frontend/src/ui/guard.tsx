import type { JSX } from "@solidjs/web";
import { Errored } from "solid-js";

import { refetchFailed } from "../queries/client";
import { Button } from "./button";
import { Empty } from "./empty";

/** Catches a failed query below it with a line and Try Again, which refetches what failed; `compact` is one small line for toolbars and footers. */
export function Guard(props: {
  what: string;
  class?: string;
  compact?: boolean;
  children: JSX.Element;
}) {
  return (
    <Errored
      fallback={(error, reset) => {
        // The one place a caught failure is named, for a person's console and a test's trace.
        // oxlint-disable-next-line no-console
        console.error(error());
        const retry = (
          <Button
            size={props.compact ? "sm" : undefined}
            variant="secondary"
            onClick={() => {
              refetchFailed();
              reset();
            }}
          >
            Try Again
          </Button>
        );
        return props.compact ? (
          <p class="flex items-center gap-2 text-xs text-muted">
            {`Couldn't load ${props.what}.`}
            {retry}
          </p>
        ) : (
          <Empty class={props.class} action={retry}>
            {`Couldn't load ${props.what}.`}
          </Empty>
        );
      }}
    >
      {props.children}
    </Errored>
  );
}
