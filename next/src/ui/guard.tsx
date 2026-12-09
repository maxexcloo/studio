import type { JSX } from "@solidjs/web";
import { Errored } from "solid-js";

import { queryClient } from "../queries/client";
import { Button } from "./button";
import { Empty } from "./empty";

/** Catches a failed query below it with a line and Try Again, which refetches what failed. */
export function Guard(props: { what: string; class?: string; children: JSX.Element }) {
  return (
    <Errored
      fallback={(_e, reset) => (
        <Empty
          class={props.class}
          action={
            <Button
              variant="secondary"
              onClick={() => {
                void queryClient.refetchQueries({ predicate: (q) => q.state.status === "error" });
                reset();
              }}
            >
              Try Again
            </Button>
          }
        >
          {`Couldn't load ${props.what}.`}
        </Empty>
      )}
    >
      {props.children}
    </Errored>
  );
}
