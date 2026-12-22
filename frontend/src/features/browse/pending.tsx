import { Show } from "solid-js";

import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";

/** A source still loading, or the line and Try Again once it failed, such as Redlib answering 502. */
export function Pending(props: {
  what: string;
  query: { isError: boolean; refetch: () => unknown };
}) {
  return (
    <Show when={props.query.isError} fallback={<LoadingState label={`Loading ${props.what}`} />}>
      <Empty
        action={
          <Button variant="secondary" onClick={() => void props.query.refetch()}>
            Try Again
          </Button>
        }
      >
        {`Couldn't load ${props.what}.`}
      </Empty>
    </Show>
  );
}
