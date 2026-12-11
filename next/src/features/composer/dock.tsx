import { useLocation, useNavigate } from "@solidjs/router";
import { ArrowUp, Check, ChevronDown } from "lucide";
import { createEffect, createSignal, lazy, Loading, onCleanup, Show } from "solid-js";
import type { StoreMedia } from "studio-web/types";

import { thumbUrl } from "../../api/media";
import { desktop } from "../../lib/viewport";
import { useUpload } from "../../queries/composer";
import { fetchItem } from "../../queries/media";
import { Button } from "../../ui/button";
import { LoadingState, Spinner } from "../../ui/empty";
import { Guard } from "../../ui/guard";
import { Icon } from "../../ui/icon";
import { TextArea } from "../../ui/text-field";
import { choices, selecting } from "../gallery/state";
import { page } from "../shell/pages";
import { viewerPath } from "../viewer/link";
import { addReference, composer, draft, recreate, switchKind, updateDraft } from "./draft";
import { ComposerDrawer } from "./drawer";
import { PromptMentions } from "./mentions";
import { PromptTools } from "./prompt-tools";
import { busy, proposal, settleProposal, stopAssistance, undoProposal } from "./proposal";
import { sent, useGenerate } from "./submit";

const load = () => import("./panel");
const Panel = lazy(load);

/** Layers above the dock (popovers, menus, sheets) don't count as leaving it. */
const above = (el: Element | null) =>
  !!el?.closest(".popover, [role=dialog], [role=menu], [role=listbox], [data-sonner-toaster]");
/** A gallery item dragged onto the dock, from a tile's link or Studio's own drag type. */
const dropped = (data: DataTransfer) =>
  Number(
    data.getData("application/x-studio-media") ||
      (data.getData("text/uri-list") || data.getData("text/plain")).match(
        /(?:images|videos)\/(\d+)/,
      )?.[1],
  );

/** The compact bar's round send: generates at once when nothing blocks it, otherwise, or when it fails, opens the composer. */
function Send(props: { expand: () => void }) {
  const gen = useGenerate();
  const blocked = () => gen.reasons().length > 0;
  return (
    <button
      type="button"
      data-send
      aria-label={blocked() ? "Open the Composer" : sent() ? "Sent" : "Generate"}
      disabled={gen.pending()}
      onClick={async () => {
        if (blocked() || !(await gen.run())) props.expand();
      }}
      class="button button--primary button--md button--icon-only button--brand mr-0.5 shrink-0 rounded-full"
    >
      <Icon of={sent() ? Check : ArrowUp} />
    </button>
  );
}

/**
 * The composer docked at the bottom of Images and Videos. The same prompt field stays in place as
 * it expands, so nothing typed during the change is lost. `/create` expands it, and
 * `/create/<id>` expands it prefilled from an item (Recreate in Composer), closing back to it.
 */
export function Dock() {
  const location = useLocation();
  const navigate = useNavigate();
  const upload = useUpload();
  const [dragging, setDragging] = createSignal(false);
  const open = () => location.pathname.startsWith("/create");
  // Phones open the composer as a drawer above the compact bar; desktops expand the dock itself.
  const expanded = () => open() && desktop();
  const source = () => Number(location.pathname.match(/^\/create\/(\d+)/)?.[1]) || 0;
  let prompt!: HTMLTextAreaElement,
    from: StoreMedia | undefined,
    popupOpen = false;
  const close = (refocus = true) => {
    navigate(from ? viewerPath(from) : `/${page()}`);
    from = undefined;
    // Desktops get the compact prompt back; phones drop focus so the keyboard closes.
    requestAnimationFrame(() =>
      desktop() && refocus ? prompt.focus({ preventScroll: true }) : prompt.blur(),
    );
  };
  let form!: HTMLFormElement;
  // A press outside collapses the dock, unless a popup from inside it is open (that press only dismisses the popup).
  const onPointerDown = (e: PointerEvent) => {
    const target = e.target as Element;
    if (!expanded() || form.contains(target) || above(target)) return;
    if (form.querySelector("[aria-expanded='true']")) return;
    close(false);
    // The press that collapses the dock does nothing else, such as opening the tile under it; one that ends without a click (a scroll) leaves the next gesture its click.
    const swallow = (click: Event) => {
      click.preventDefault();
      click.stopPropagation();
    };
    document.addEventListener("click", swallow, { capture: true, once: true });
    document.addEventListener(
      "pointerdown",
      () => document.removeEventListener("click", swallow, true),
      { capture: true, once: true },
    );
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
    const id = e.dataTransfer && dropped(e.dataTransfer);
    if (id) {
      addReference(id);
      if (!open()) navigate("/create");
    }
  };
  // Escape steps back: an assistant proposal first, then an open popup (which handles its own), then the dock.
  const onKeyDown = (e: KeyboardEvent) => {
    // Keys from portalled popups bubble here through Solid's delegation; those popups handle their own Escape.
    if (!form.contains(e.target as Node)) return;
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      form.querySelector<HTMLElement>("[data-send]")?.click();
      return;
    }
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
      <div class="pointer-events-none absolute inset-x-0 bottom-0 z-30 flex max-h-[75%] flex-col px-2 pb-[max(0.5rem,calc(env(safe-area-inset-bottom)-var(--kb)))] md:px-4 md:pb-4">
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
            "pointer-events-auto mx-auto flex min-h-0 w-full max-w-[820px] flex-col rounded-xl border bg-overlay p-1.5 shadow-overlay transition-[border-color]",
            dragging() ? "border-foreground" : "border-border",
          ]}
        >
          <Show when={expanded()}>
            <PromptMentions field={() => prompt} />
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
              class={`border-0! bg-transparent! text-base! shadow-none! focus:ring-0! ${expanded() ? "max-h-[min(30vh,12rem)] min-h-14" : "max-h-11 min-h-11 overflow-hidden"}`}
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
