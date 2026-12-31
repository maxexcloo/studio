import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, Errored, Match, onCleanup, Switch } from "solid-js";

import { StudioError } from "../../api/client";
import { chunkFailed, reloadForChunk, update } from "../../pwa/register";
import { refetchFailed } from "../../queries/client/client";
import { Button } from "../../ui/buttons/button";
import { Empty } from "../../ui/marks/empty";

/**
 * How a boundary recovers: `again` tries what failed once more, by itself too once back online, and
 * `show` is what it shows meanwhile. Code that failed to load comes back with a reload, at most once a
 * minute and then as an offered update, and shows the boundary's own `failure` only while Studio
 * doesn't answer.
 */
export function recovery(error: unknown, reset: () => void) {
  const code = chunkFailed(error);
  const [offer, setOffer] = createSignal<"retry" | "update" | undefined>(
    code ? undefined : "retry",
  );
  let shown = true;
  const again = () => {
    if (code)
      return void reloadForChunk(() => shown).then((next) => {
        if (shown) setOffer(next);
      });
    refetchFailed();
    reset();
  };
  if (code) again();
  window.addEventListener("online", again);
  onCleanup(() => {
    shown = false;
    window.removeEventListener("online", again);
  });
  return {
    again,
    code,
    show: (failure: JSX.Element, look?: Look) => (
      <Switch>
        <Match when={offer() === "retry"}>{failure}</Match>
        <Match when={offer() === "update"}>{newBuild(look)}</Match>
      </Switch>
    ),
  };
}

type Look = { bare?: boolean; class?: string; compact?: boolean };

/** The offer of a newer build, in the boundary's own look. */
function newBuild(look: Look = {}) {
  const button = (
    <Button
      size={look.compact || look.bare ? "sm" : undefined}
      class={["shrink-0 whitespace-nowrap", look.bare && look.class]}
      onClick={() => void update()}
    >
      Update
    </Button>
  );
  if (look.bare) return button;
  return look.compact ? (
    <p
      data-failed
      class={[
        "flex min-w-0 flex-wrap items-center justify-between gap-2 text-xs text-muted",
        look.class,
      ]}
    >
      A new version of Studio is ready.
      {button}
    </p>
  ) : (
    <Empty class={look.class} action={button}>
      A new version of Studio is ready.
    </Empty>
  );
}

/**
 * Catches a failed query below it with a line and Try Again, which refetches what failed; `compact`
 * is one small line for toolbars and footers, `bare` Try Again alone where a line beside it has no
 * room, `gone` what a 404 shows instead, `of` which one is shown, where another may take its place in
 * the same boundary, and `head` what stays above any of them, such as a phone's way back.
 */
export function Guard(props: {
  what: string;
  bare?: boolean;
  class?: string;
  compact?: boolean;
  gone?: JSX.Element;
  head?: JSX.Element;
  of?: string;
  children: JSX.Element;
}) {
  return (
    <Errored
      fallback={(error, reset) => {
        // The one place a caught failure is named, for a person's console and a test's trace.
        // oxlint-disable-next-line no-console
        console.error(error());
        createEffect(
          () => props.of,
          (_now, was) => {
            if (was !== undefined) reset();
          },
        );
        if (props.gone && error() instanceof StudioError && (error() as StudioError).status === 404)
          return (
            <>
              {props.head}
              {props.gone}
            </>
          );
        const { again, show } = recovery(error(), reset);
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
        const failure = props.bare ? (
          retry
        ) : props.compact ? (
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
        return (
          <>
            {props.head}
            {show(failure, props)}
          </>
        );
      }}
    >
      {props.children}
    </Errored>
  );
}
