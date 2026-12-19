import { useLocation } from "@solidjs/router";
import { Portal } from "@solidjs/web";
import { Plus, X } from "lucide";
import { createEffect, createSignal, For, Show } from "solid-js";

import { count } from "../../lib/format";
import { desktop, standalone, touchOnly } from "../../lib/viewport";
import { useMe, useSubmitProblems } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { DialogFooter, Modal } from "../../ui/modal";
import { Popup } from "../../ui/popup";
import { Facts } from "../../ui/row";
import { TextArea, TextField } from "../../ui/text-field";
import { toast } from "../../ui/toast";
import {
  addMarkedProblem,
  captureContext,
  exitReviewMode,
  markedProblems,
  removeMarkedProblem,
  reportOpen,
  reviewMode,
  setReportOpen,
  startReviewMode,
} from "./problem-report";

const currentViewport = () => ({
  desktop: desktop(),
  dpr: window.devicePixelRatio,
  height: window.innerHeight,
  standalone,
  touchOnly,
  width: window.innerWidth,
});

/** Mounted lazily by the shell once Report Problem or Review Mode is opened. */
export function ProblemReportUI() {
  return (
    <>
      <ReportProblemModal />
      <Show when={reviewMode()}>
        <ReviewModeBar />
      </Show>
    </>
  );
}

function ReportProblemModal() {
  const location = useLocation();
  const me = useMe();
  const submit = useSubmitProblems();
  const [note, setNote] = createSignal("");
  const context = () =>
    captureContext(location.pathname, me.data?.version ?? "", currentViewport());

  createEffect(
    () => reportOpen(),
    (open) => {
      if (open) submit.reset();
    },
  );

  const send = async () => {
    const trimmed = note().trim();
    if (!trimmed || submit.isPending) return;
    try {
      await submit.mutate({ ...context(), note: trimmed });
      setNote("");
      setReportOpen(false);
      toast.success("Problem reported");
    } catch {
      // Displayed inline via submit.error.
    }
  };

  return (
    <Modal
      open={reportOpen()}
      onOpenChange={setReportOpen}
      title="Report Problem"
      size="md"
      footer={
        <DialogFooter
          leading={
            <Button variant="secondary" disabled={submit.isPending} onClick={startReviewMode}>
              Start Review Mode
            </Button>
          }
        >
          <Button variant="tertiary" onClick={() => setReportOpen(false)}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="report-problem-form"
            disabled={!note().trim() || submit.isPending}
          >
            Submit
          </Button>
        </DialogFooter>
      }
    >
      <form
        id="report-problem-form"
        class="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <div class="rounded-lg bg-(--card-surface) px-3 py-1.5">
          <Facts
            rows={[
              ["Screen", context().screen],
              ["Route", <span class="font-mono text-xs">{context().route}</span>],
              ["Target", context().target],
              ["Build", context().build],
              ["Device", context().device],
            ]}
          />
        </div>
        <TextArea
          label="Note"
          value={note()}
          onChange={setNote}
          rows={2}
          placeholder="Describe what went wrong…"
          ref={(el) => desktop() && requestAnimationFrame(() => el.focus())}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              void send();
            }
          }}
        />
        <Show when={submit.error}>
          {(err) => (
            <p role="alert" class="text-xs text-danger">
              {err().message}
            </p>
          )}
        </Show>
      </form>
    </Modal>
  );
}

function ReviewModeBar() {
  const location = useLocation();
  const me = useMe();
  const submit = useSubmitProblems();
  const [note, setNote] = createSignal("");
  const [reviewOpen, setReviewOpen] = createSignal(false);
  const [confirmExit, setConfirmExit] = createSignal(false);

  const context = () =>
    captureContext(location.pathname, me.data?.version ?? "", currentViewport());

  const submitAll = async () => {
    const items = markedProblems();
    if (!items.length || submit.isPending) return;
    try {
      await submit.mutate({
        items: items.map(({ build, device, note: text, route, screen, target }) => ({
          build,
          device,
          note: text,
          route,
          screen,
          ...(target ? { target } : {}),
        })),
      });
      setReviewOpen(false);
      exitReviewMode();
      toast.success(count(items.length, "problem reported", "problems reported"));
    } catch {
      // Displayed inline in the Review & Submit modal.
    }
  };

  return (
    <>
      <Portal>
        <div class="pointer-events-none fixed inset-0 z-(--layer-menu)">
          <div
            role="toolbar"
            aria-label="Review Mode"
            class="pointer-events-auto fixed inset-x-(--dock-inset) top-[calc(3.75rem+env(safe-area-inset-top))] flex animate-rise flex-wrap items-center gap-1.5 nest-bar border-border bg-overlay md:right-auto md:left-1/2 md:w-max md:max-w-[calc(100vw-2*var(--dock-inset))] md:-translate-x-1/2"
          >
            <Popup
              title="Mark Problem"
              placement="bottom-start"
              class="w-80"
              trigger={(p) => (
                <Button {...p} variant="secondary" size="sm" class="shrink-0">
                  <Icon of={Plus} />
                  Mark Here
                </Button>
              )}
            >
              {(close) => (
                <form
                  class="mt-3 space-y-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const trimmed = note().trim();
                    if (!trimmed) return;
                    addMarkedProblem(context(), trimmed);
                    setNote("");
                    close();
                  }}
                >
                  <p class="truncate text-xs text-muted">
                    {context().screen} · <span class="font-mono">{context().route}</span>
                    {context().target ? ` · ${context().target}` : ""}
                  </p>
                  <TextField
                    label="Note"
                    hideLabel
                    value={note()}
                    onChange={setNote}
                    placeholder="One-line note…"
                    autofocus={desktop()}
                  />
                  <div class="flex justify-end gap-2">
                    <Button size="sm" variant="tertiary" onClick={close}>
                      Cancel
                    </Button>
                    <Button type="submit" size="sm" disabled={!note().trim()}>
                      Add
                    </Button>
                  </div>
                </form>
              )}
            </Popup>
            <span class="shrink-0 px-1.5 text-sm font-medium text-muted tabular-nums">
              {markedProblems().length} Marked
            </span>
            <Button
              size="sm"
              variant={markedProblems().length ? "primary" : "secondary"}
              class="shrink-0"
              disabled={!markedProblems().length}
              onClick={() => {
                submit.reset();
                setReviewOpen(true);
              }}
            >
              Review &amp; Submit…
            </Button>
            <Button
              size="sm"
              variant="ghost"
              class="shrink-0"
              onClick={() => (markedProblems().length ? setConfirmExit(true) : exitReviewMode())}
            >
              Exit
            </Button>
          </div>
        </div>
      </Portal>

      <Modal
        open={reviewOpen()}
        onOpenChange={setReviewOpen}
        title="Review & Submit"
        size="lg"
        footer={
          <DialogFooter>
            <Button variant="tertiary" onClick={() => setReviewOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={!markedProblems().length || submit.isPending}
              onClick={() => void submitAll()}
            >
              Submit All
            </Button>
          </DialogFooter>
        }
      >
        <div class="space-y-3">
          <Show when={submit.error}>
            {(err) => (
              <p role="alert" class="text-xs text-danger">
                {err().message}
              </p>
            )}
          </Show>
          <Show
            when={markedProblems().length}
            fallback={
              <Empty compact title="Nothing Marked">
                Use Mark Here while browsing to add items to this batch.
              </Empty>
            }
          >
            <div class="divide-y divide-separator rounded-lg bg-(--card-surface) px-3">
              <For each={markedProblems()} keyed={(item) => item.id}>
                {(item) => (
                  <div class="flex items-start gap-2 py-2.5">
                    <div class="min-w-0 flex-1 space-y-0.5">
                      <p class="text-sm wrap-break-word">{item().note}</p>
                      <p class="truncate text-xs text-muted">
                        {item().screen} · <span class="font-mono">{item().route}</span>
                        {item().target ? ` · ${item().target}` : ""}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      label="Remove"
                      class="shrink-0"
                      onClick={() => removeMarkedProblem(item().id)}
                    >
                      <Icon of={X} />
                    </Button>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </div>
      </Modal>

      <Confirm
        open={confirmExit()}
        onOpenChange={setConfirmExit}
        title="Exit Review Mode"
        action="Discard"
        danger
        onConfirm={exitReviewMode}
      >
        <p>
          {count(markedProblems().length, "marked item hasn't", "marked items haven't")} been
          submitted yet.
        </p>
      </Confirm>
    </>
  );
}
