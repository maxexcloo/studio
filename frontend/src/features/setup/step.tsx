import type { JSX } from "@solidjs/web";
import { onSettled, Show } from "solid-js";

import { Button } from "../../ui/buttons/button";
import { Page } from "../../ui/pages/page";

export type StepDirection = "forward" | "back";

export type StepProps = {
  /** Unset on the first step. */
  back?: () => void;
  next: () => void;
  /** Goes on by loading Studio afresh, the next step showing only then, so nothing typed in it is lost. */
  reloadNext: () => void;
  close: (to?: string) => Promise<void>;
  /** Direction of step transition for subtle slide + fade entry animation. */
  direction?: StepDirection;
};

/** One setup step: its title and line, its content, and Back, Skip and its one action held at the foot. */
export function Step(props: {
  title: string;
  hint: string;
  direction?: StepDirection;
  back?: () => void;
  action: string;
  /** The form the action submits, in place of `onAction`. */
  form?: string;
  onAction?: () => void;
  pending?: boolean;
  disabled?: boolean;
  /** Given while the action does more than move on. */
  onSkip?: () => void;
  children: JSX.Element;
}) {
  let title: HTMLElement | undefined;
  // The button that led here has gone, so the keyboard and screen readers start from the title.
  onSettled(() => title?.focus({ preventScroll: true }));
  return (
    <>
      <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <Page
          width="reading"
          class={`space-y-5 py-5 md:py-8 ${
            props.direction === "back" ? "animate-step-back" : "animate-step-forward"
          }`}
        >
          <div class="space-y-1">
            <h2 ref={(el) => (title = el)} tabindex="-1" class="text-lg font-medium outline-none">
              {props.title}
            </h2>
            <p class="text-sm text-muted">{props.hint}</p>
          </div>
          {props.children}
        </Page>
      </div>
      <footer class="shrink-0 border-t border-separator pt-3 pb-(--safe-bottom)">
        <Page width="reading" class="flex items-center gap-2">
          <Show when={props.back}>
            <Button variant="secondary" onClick={() => props.back!()}>
              Back
            </Button>
          </Show>
          <div class="ml-auto flex items-center gap-2">
            <Show when={props.onSkip}>
              <Button variant="ghost" disabled={props.pending} onClick={() => props.onSkip!()}>
                Skip
              </Button>
            </Show>
            <Button
              type={props.form ? "submit" : "button"}
              form={props.form}
              pending={props.pending}
              disabled={props.disabled}
              onClick={() => props.onAction?.()}
            >
              {props.action}
            </Button>
          </div>
        </Page>
      </footer>
    </>
  );
}
