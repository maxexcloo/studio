import { useLocation, useNavigate } from "@solidjs/router";
import { ChevronDown } from "lucide";
import { createEffect, createSignal, lazy, Loading, onCleanup, Show, untrack } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { leave } from "../../lib/back";
import { desktop } from "../../lib/viewport";
import { useUploadReferences } from "../../queries/composer";
import { fetchItem } from "../../queries/media";
import { swallowClick } from "../../ui/backdrop";
import { Button } from "../../ui/button";
import { LoadingState, Spinner } from "../../ui/empty";
import { Guard } from "../../ui/guard";
import { Icon } from "../../ui/icon";
import { TextArea } from "../../ui/text-field";
import { selecting } from "../gallery/selection-state";
import { choices } from "../gallery/state";
import { page } from "../shell/pages";
import { viewerPath } from "../viewer/link";
import {
  addReference,
  composer,
  draft,
  droppedId,
  droppedReference,
  recreate,
  switchKind,
  updateDraft,
} from "./draft";
import { ComposerDrawer } from "./drawer";
import { PromptMentions } from "./mentions";
import { PromptTools, sendKey } from "./prompt-tools";
import { busy, proposal, settleProposal, stopAssistance, undoProposal } from "./proposal";
import { Send } from "./send";
import { useSharedImage } from "./share";

const load = () => import("./panel");
const Panel = lazy(load);

/** Layers above the dock (popovers, menus, sheets) don't count as leaving it. */
const above = (el: Element | null) =>
  !!el?.closest(".popover, [role=dialog], [role=menu], [role=listbox], [data-sonner-toaster]");
/**
 * The composer docked at the bottom of Images and Videos. The same prompt field stays in place as
 * it expands, so nothing typed during the change is lost. `/create` expands it, and
 * `/create/<id>` expands it prefilled from an item (Recreate in Composer), closing back to it.
 */
export function Dock() {
  const location = useLocation();
  const navigate = useNavigate();
  const upload = useUploadReferences();
  const [dragging, setDragging] = createSignal(false);
  useSharedImage();
  const open = () => location.pathname.startsWith("/create");
  // Phones open the composer as a drawer above the compact bar; desktops expand the dock itself.
  const expanded = () => open() && desktop();
  const source = () => Number(location.pathname.match(/^\/create\/(\d+)/)?.[1]) || 0;
  let prompt!: HTMLTextAreaElement,
    from: StoreMedia | undefined,
    popupOpen = false,
    refocusing = false;
  const close = (refocus = true) => {
    leave(() => navigate(from ? viewerPath(from) : `/${page()}`, { replace: true }));
    from = undefined;
    // Desktops get the compact prompt back, without that focus reopening it; phones drop focus so the keyboard closes.
    requestAnimationFrame(() => {
      if (!desktop() || !refocus) return prompt.blur();
      refocusing = true;
      prompt.focus({ preventScroll: true });
      refocusing = false;
    });
  };
  let form!: HTMLFormElement;
  // A press outside collapses the dock, unless a popup from inside it is open (that press only dismisses the popup).
  const onPointerDown = (e: PointerEvent) => {
    const target = e.target as Element;
    if (!expanded() || form.contains(target) || above(target)) return;
    if (form.querySelector("[aria-expanded='true']")) return;
    close(false);
    // The press that collapses the dock doesn't open the tile under it; header and toolbar controls still act.
    if (target.closest("[data-id]")) swallowClick();
  };
  document.addEventListener("pointerdown", onPointerDown);
  onCleanup(() => document.removeEventListener("pointerdown", onPointerDown));

  createEffect(page, (p) => {
    if (p === "images" || p === "videos") switchKind(p === "images" ? "image" : "video");
  });
  createEffect(source, (id) => {
    if (!id) return;
    void (async () => {
      from = await fetchItem(id);
      recreate(from);
    })();
  });
  // The collapsed one-line prompt reads from its start, whatever the caret last scrolled to; while
  // the composer is open, phones type in the drawer, so it waits for the close. It resets only on a
  // close or new text, since setting scrollLeft forces a layout.
  let shown: string | false = untrack(() => !open() && draft().prompt);
  createEffect(
    () => !open() && draft().prompt,
    (text) => {
      if (text !== false && text !== shown && prompt) prompt.scrollLeft = 0;
      shown = text;
    },
  );
  // Desktops type straight away, caret at the end; phones focus only on a tap, so the keyboard stays down.
  createEffect(open, (o) => {
    if (o && desktop())
      requestAnimationFrame(() => {
        prompt.focus({ preventScroll: true });
        prompt.setSelectionRange(prompt.value.length, prompt.value.length);
      });
  });

  const addFiles = async (files: File[]) => {
    const images = files.filter((f) => f.type.startsWith("image/"));
    if (!images.length) return false;
    for (const m of (await upload.mutate(images)) ?? []) addReference(m.id);
    if (!open()) navigate("/create");
    return true;
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length) return void addFiles(files);
    const id = e.dataTransfer && droppedId(e.dataTransfer);
    if (id) {
      void droppedReference(id).then(addReference);
      if (!open()) navigate("/create");
    }
  };
  // Escape steps back: an assistant proposal first, then an open popup (which handles its own), then the dock.
  const onKeyDown = (e: KeyboardEvent) => {
    // Keys from portalled popups bubble here through Solid's delegation; those popups handle their own Escape.
    if (!form.contains(e.target as Node)) return;
    if (sendKey(e, form)) return;
    if (e.key !== "Escape" || !open()) return;
    if (undoProposal()) return e.preventDefault();
    if (!popupOpen) close();
  };

  return (
    <Show
      when={
        open() ||
        ((page() === "images" || page() === "videos") &&
          !selecting(page() === "images" ? "image" : "video") &&
          choices(page() === "images" ? "image" : "video").view !== "review")
      }
    >
      <div class="composer-dock pointer-events-none absolute inset-x-0 bottom-0 z-(--layer-dock) flex max-h-[75%] flex-col px-(--dock-inset) pb-(--dock-bottom)">
        <form
          aria-label="Composer"
          onPointerEnter={load}
          onSubmit={(e) => e.preventDefault()}
          // A popup closes on Escape before the key reaches the form, so note whether one was open on the way down.
          ref={(el) => {
            form = el;
            el.addEventListener(
              "keydown",
              () => (popupOpen = !!el.querySelector("[aria-expanded='true']")),
              { capture: true },
            );
          }}
          onKeyDown={onKeyDown}
          onFocusIn={(e) => {
            if (!open() && !refocusing && e.target === prompt) navigate("/create");
          }}
          // The collapsed prompt may already have focus, so a click reopens it too.
          onClick={(e) => {
            if (!open() && e.target === prompt) navigate("/create");
          }}
          onFocusOut={(e) => {
            const to = e.relatedTarget as Element | null;
            if (expanded() && to && !e.currentTarget.contains(to) && !above(to)) close();
          }}
          onPaste={(e) => {
            const files = [...(e.clipboardData?.files ?? [])];
            if (files.length) {
              e.preventDefault();
              void addFiles(files);
            }
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
          }}
          onDrop={onDrop}
          class={[
            "pointer-events-auto mx-auto flex min-h-0 w-full max-w-[820px] flex-col border-border bg-(--dock-surface) shadow-(--dock-shadow) nest rounded-[min(var(--nest-radius),var(--dock-round))] [border-top-width:calc((1-var(--dock-outside))*1px)] [--nest-inset:--spacing(1.5)] p-(--nest-inset) pb-[calc(var(--nest-inset)+var(--dock-pad-bottom))] backdrop-(--dock-blur)",
            expanded() ? "[--nest-radius:var(--radius-xl)]" : "[--nest-radius:9999px]",
            { "outline-2 outline-foreground": dragging() },
          ]}
        >
          <Show when={expanded()}>
            <PromptMentions field={() => prompt} onChange={(prompt) => updateDraft({ prompt })} />
          </Show>
          <Show when={expanded() && (proposal() || busy())}>
            <p
              role="status"
              class="flex shrink-0 items-center gap-2 px-3 pt-1.5 text-xs text-muted"
            >
              <Show
                when={busy()}
                fallback={
                  <>
                    <span class="min-w-0 flex-1 truncate">{proposal()!.summary}</span>
                    <button
                      type="button"
                      onClick={undoProposal}
                      class="font-medium text-foreground"
                    >
                      Undo
                    </button>
                  </>
                }
              >
                <Spinner />
                <span class="min-w-0 flex-1 truncate">{busy()}</span>
                <button type="button" onClick={stopAssistance} class="font-medium text-foreground">
                  Stop
                </button>
              </Show>
            </p>
          </Show>
          <div class={["flex shrink-0 gap-1", expanded() ? "items-start" : "items-center"]}>
            <Show when={!expanded() && draft().references[0]}>
              {(id) => (
                <img
                  src={thumbUrl({ id: id() })}
                  alt="First reference"
                  class="ml-1 size-9 shrink-0 rounded-sm object-cover"
                />
              )}
            </Show>
            <TextArea
              label="Prompt"
              ref={(el) => (prompt = el)}
              value={draft().prompt}
              onChange={(text) => {
                if (proposal() && text !== proposal()!.after) settleProposal();
                updateDraft({ prompt: text });
              }}
              rows={1}
              placeholder={composer.kind === "video" ? "Describe a video…" : "Describe an image…"}
              class={`border-0! bg-transparent! text-base! shadow-none! focus:ring-0! ${expanded() ? "max-h-[min(30vh,12rem)] min-h-14" : "max-h-11 min-h-11 overflow-hidden text-ellipsis whitespace-pre"}`}
            />
            <Show when={expanded()}>
              <PromptTools />
              <Button
                variant="ghost"
                label="Collapse"
                onClick={() => close()}
                class="mr-0.5 shrink-0"
              >
                <Icon of={ChevronDown} />
              </Button>
            </Show>
            <Show when={!expanded()}>
              <Loading
                fallback={
                  <span class="mr-0.5 grid size-10 shrink-0 place-items-center">
                    <Spinner />
                  </span>
                }
              >
                <Guard compact what="models">
                  <Send expand={() => navigate("/create")} />
                </Guard>
              </Loading>
            </Show>
          </div>
          <Show when={expanded()}>
            <Loading fallback={<LoadingState compact label="Loading Models" />}>
              <Guard what="the composer">
                <Panel
                  onSent={() => {
                    if (!desktop()) close();
                  }}
                />
              </Guard>
            </Loading>
          </Show>
        </form>
      </div>
      <Show when={open() && !desktop()}>
        <ComposerDrawer onClose={() => close(false)} />
      </Show>
    </Show>
  );
}
