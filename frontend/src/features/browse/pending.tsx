import { Show } from "solid-js";

import { StudioError } from "../../api/client";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";

/** A source still loading, or its error message and Try Again once it failed, such as Civitai rate-limiting or Redlib answering 502. */
export function Pending(props: {
  what: string;
  query: { isError: boolean; error?: unknown; refetch: () => unknown };
}) {
  const message = () => {
    const err = props.query.error;
    if (err instanceof StudioError && err.message) {
      const text = err.message.trim();
      return /[.!?]$/.test(text) ? text : `${text}.`;
    }
    return `Couldn't load ${props.what}.`;
  };
  return (
    <Show when={props.query.isError} fallback={<LoadingState label={`Loading ${props.what}`} />}>
      <Empty
        action={
          <Button variant="secondary" onClick={() => void props.query.refetch()}>
            Try Again
          </Button>
        }
      >
        {message()}
      </Empty>
    </Show>
  );
}
