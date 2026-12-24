import type { JSX } from "@solidjs/web";
import { Errored, onCleanup } from "solid-js";

import { StudioError } from "../api/client";
import { chunkFailed, reloadForChunk, update } from "../pwa/register";
import { refetchFailed } from "../queries/client";
import { Button } from "./button";
import { Empty } from "./empty";

/**
 * What a boundary shows for code a newer deploy removed: it reloads onto the new build, at most once
 * a minute, and otherwise offers the update; undefined for any other failure.
 */
export function newBuild(
  error: unknown,
  props: { bare?: boolean; class?: string; compact?: boolean } = {},
) {
  if (!chunkFailed(error) || reloadForChunk()) return chunkFailed(error) ? null : undefined;
  const button = (
    <Button
      size={props.compact || props.bare ? "sm" : undefined}
      class={["shrink-0 whitespace-nowrap", props.bare && props.class]}
      onClick={() => void update()}
    >
      Update
    </Button>
  );
  if (props.bare) return button;
  return props.compact ? (
    <p
      data-failed
      class={[
        "flex min-w-0 flex-wrap items-center justify-between gap-2 text-xs text-muted",
        props.class,
      ]}
    >
      A new version of Studio is ready.
      {button}
    </p>
  ) : (
    <Empty class={props.class} action={button}>
      A new version of Studio is ready.
    </Empty>
  );
}

/**
 * Catches a failed query below it with a line and Try Again, which refetches what failed; `compact`
 * is one small line for toolbars and footers, `bare` Try Again alone where a line beside it has no
 * room, and `gone` what a 404 shows instead.
 */
export function Guard(props: {
  what: string;
  bare?: boolean;
  class?: string;
  compact?: boolean;
  gone?: JSX.Element;
  children: JSX.Element;
}) {
  return (
    <Errored
      fallback={(error, reset) => {
        // The one place a caught failure is named, for a person's console and a test's trace.
        // oxlint-disable-next-line no-console
        console.error(error());
        if (props.gone && error() instanceof StudioError && (error() as StudioError).status === 404)
          return props.gone;
        const stale = newBuild(error(), props);
        if (stale !== undefined) return stale;
        const again = () => {
          refetchFailed();
          reset();
        };
        // Back online, it tries again by itself.
        window.addEventListener("online", again, { once: true });
        onCleanup(() => window.removeEventListener("online", again));
        const retry = (
          <Button
            size={props.compact || props.bare ? "sm" : undefined}
            variant="secondary"
            class={["shrink-0 whitespace-nowrap", props.bare && props.class]}
            onClick={again}
          >
            Try Again
          </Button>
        );
        if (props.bare) return retry;
        return props.compact ? (
          <p
            data-failed
            class={[
              "flex min-w-0 flex-wrap items-center justify-between gap-2 text-xs text-muted",
              props.class,
            ]}
          >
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
