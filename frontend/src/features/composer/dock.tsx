import { useLocation, useNavigate } from "@solidjs/router";
import { SlidersHorizontal } from "lucide";
import {
  createEffect,
  createMemo,
  createSignal,
  flush,
  lazy,
  Loading,
  onCleanup,
  Show,
  untrack,
} from "solid-js";

import { thumbUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import {
  choices,
  choose,
  galleryOf,
  galleryPage,
  kindAt,
  output,
} from "../../app/gallery/gallery-state";
import { selecting } from "../../app/gallery/selected";
import { listing } from "../../app/openers/trails";
import { Guard } from "../../app/pages/guard";
import { barPage, front, page, showPage } from "../../app/pages/pages";
import { ahead } from "../../app/pages/warm";
import { composing, masking, setComposing, setMasking, useOverViewer } from "../../app/viewer/over";
import { viewerPath } from "../../app/viewer/viewer-link";
import { departing, leave } from "../../lib/history/back";
import { stand, type Stood } from "../../lib/screen/motion";
import { attached } from "../../lib/screen/ref";
import { desktop } from "../../lib/screen/viewport";
import { hasPlugin, useMe } from "../../queries/account/settings";
import { reportError } from "../../queries/client/client";
import { useUploadReferences } from "../../queries/jobs/references";
import { fetchItem } from "../../queries/media/media";
import { rereadModels, useMediaModels } from "../../queries/models/models";
import { Button } from "../../ui/buttons/button";
import { TextArea } from "../../ui/fields/text-field";
import { swallowClick } from "../../ui/layers/backdrop";
import { DropHint, Spinner } from "../../ui/marks/empty";
import { Icon } from "../../ui/marks/icon";
import { Fold } from "../../ui/rows/fold";
import { clipSlots, slots } from "../models/profile";
import {
  AssistStatus,
  changePrompt,
  EditStatus,
  PromptTools,
  sendKey,
  useEnterSends,
} from "./assistant/prompt-tools";
import { CurrentModel, readCurrent, useCurrent } from "./draft/current";
import {
  addItemReference,
  addReference,
  addVoices,
  composer,
  draft,
  droppedId,
  eitherKind,
  followKind,
  recreate,
  referenceFailed,
  switchKind,
  updateDraft,
  type Kind,
} from "./draft/draft";
import { useSharedImage } from "./draft/share";
import { undoKey } from "./draft/undo";
import { ComposerDrawer, ModelsGuard, ModelsLoading } from "./drawer";
import { undoProposal } from "./prompt/proposal";
import { recentKey, RecentChip } from "./prompt/recent";
import { iterating } from "./prompt/trail";
import { WriterChip } from "./prompt/writer";
import { ModelChip } from "./settings/model-chip";
import { Send } from "./submit/send";
import { usePromptText } from "./submit/submit";

const Panel = lazy(() => import("./panel"));
const MaskDialog = lazy(() => import("./mask/mask-dialog"));
const preloadPanel = () => void Panel.preload();

/** Layers above the dock (popovers, menus, sheets) and a notification's action don't count as leaving it. */
const above = (el: Element | null) =>
  !!el?.closest(
    ".popover, [role=dialog], [role=menu], [role=listbox], [role=status], [data-viewer]",
  );
/** The composer in its two places: docked under the pages, and over a viewer. */
export function Dock() {
  return (
    <>
      <Docked />
      <OverViewer />
    </>
  );
}

/** The composer, and the mask editor before it, over a viewer, which stays as it is beneath. */
function OverViewer() {
  // A send or a notification that moves on takes them along.
  createEffect(useOverViewer(), (over) => {
    if (over) return;
    setComposing(false);
    setMasking();
  });
  // Kept through its editor's exit, which would otherwise ask for a picture.
  const masked = createMemo<number | undefined>((was) => masking()?.id ?? was);
  return (
    <>
      <ComposerDrawer
        over
        open={composing()}
        panel={Panel}
        onClose={() => setComposing(false)}
        onSwitchKind={switchKind}
      />
      <Loading fallback={null}>
        <Show when={masked()}>
          <MaskDialog
            open={!!masking()}
            id={masked()}
            mask=""
            onCancel={() => setMasking()}
            onUse={(mask) => {
              const { use } = masking()!;
              setMasking();
              use(mask);
            }}
          />
        </Show>
      </Loading>
    </>
  );
}

/**
 * The composer docked at the bottom of Images and Videos, and held open under Iterate's steps,
 * where phones type in place too; a list of trails in their place goes without it. The same prompt
 * field stays in place as it expands, so nothing typed during the change is lost. `/create` expands
 * it, and `/create/<id>` expands it prefilled from an item (Recreate in Composer), closing back to it.
 */
function Docked() {
  const location = useLocation();
  const navigate = useNavigate();
  const upload = useUploadReferences();
  const me = useMe();
  const text = usePromptText();
  const enter = useEnterSends();
  const [dragging, setDragging] = createSignal(false);
  useSharedImage();
  // A draft's comparison outlives the Compare plugin: without it the draft generates as any other.
  createEffect(
    () => me.isSuccess && !hasPlugin(me, "compare") && !!draft().compare,
    (stale) => {
      if (stale) updateDraft({ compare: null });
    },
  );
  const open = () => location.pathname.startsWith("/create");
  const showing = () => open() && !departing();
  // Phones open the composer as a drawer above the compact bar; desktops expand the dock itself
  // and hold it open under Iterate.
  const held = () => desktop() && iterating() && !open();
  const expanded = () => (showing() && desktop()) || held();
  // Built once shown, or as pages warm ahead on desktop; preload the lazy Panel on phones too so
  // opening the phone drawer renders synchronously without jumping height mid-slide.
  const kept = createMemo<boolean>((was) => !!was || expanded() || (!!ahead()[0] && desktop()));
  createEffect(
    () => !!ahead()[0],
    (warm) => {
      if (warm) preloadPanel();
    },
  );
  // The composer opening reads the models' states again, which may have changed since, in a task
  // apart from the press that opens it.
  createEffect(
    () => open() || composing() || held(),
    (shown) => {
      if (shown) setTimeout(rereadModels);
    },
  );
  const source = () => Number(location.pathname.match(/^\/create\/(\d+)/)?.[1]) || 0;
  let prompt!: HTMLTextAreaElement,
    from: StoreMedia | undefined,
    switched = false,
    popupOpen = false,
    refocusing = false;
  const onSwitchKind = (kind: Kind) => {
    switchKind(kind);
    showPage(galleryPage(galleryOf(kind)));
    // What is made next shows where it lands: Videos listing one output alone turns to the other.
    if (kind !== "image" && output("video") && output("video") !== kind)
      choose("video", { view: choices("video").view, output: kind });
    from = undefined;
    switched = true;
  };
  const close = (refocus = true) => {
    // A send that moved on, as Compare's does, has left the composer before its drawer closes.
    if (!open()) return;
    const target = from ? viewerPath(from) : `/${page()}`;
    if (switched) navigate(target, { replace: true });
    else leave(() => navigate(target, { replace: true }));
    from = undefined;
    switched = false;
    // Desktops get the compact prompt back, without that focus reopening it; phones drop focus so the keyboard closes.
    requestAnimationFrame(() => {
      if (!desktop() || !refocus) return prompt.blur();
      refocusing = true;
      prompt.focus({ preventScroll: true });
      refocusing = false;
    });
  };
  let form!: HTMLFormElement, surface!: HTMLDivElement, content!: HTMLDivElement;
  // What last changed the dock's height: it opened or closed, or its output or controls did. A
  // prompt that wraps as it is typed grows it at once, as do a phone's bar and pages that slide.
  let stood = { open: false, kind: composer.kind, prompt: 0 };
  const moved = (): Stood => {
    const was = stood;
    stood = {
      open: untrack(expanded),
      kind: untrack(() => composer.kind),
      prompt: prompt.offsetHeight,
    };
    if (!untrack(desktop) || untrack(front)) return undefined;
    if (was.open !== stood.open) return "fold";
    return was.kind !== stood.kind || was.prompt === stood.prompt ? "swap" : undefined;
  };
  // Once it has opened, what takes another's place beside the prompt fades in.
  const opened = createMemo<boolean>((was) => !!was || expanded());
  // A press outside collapses the dock, unless a popup from inside it is open (that press only dismisses the popup).
  const onPointerDown = (e: PointerEvent) => {
    const target = e.target as Element;
    if (!expanded() || held() || form.contains(target) || above(target)) return;
    if (!form.querySelector("[aria-expanded='true']")) close(false);
    // The press that dismisses the popup or collapses the dock doesn't open the tile under it; header and toolbar controls still act.
    if (target.closest("[data-id]")) swallowClick();
  };
  // Captured, so it sees a popup still open, before the popup's own listener closes it.
  document.addEventListener("pointerdown", onPointerDown, true);
  onCleanup(() => document.removeEventListener("pointerdown", onPointerDown, true));

  // What the page shown makes, a gallery's kind or Iterate's images, which the composer makes too:
  // on Videos listing both, videos unless audio was chosen in the composer. Audio only once a model's
  // card says it makes audio. Each kind keeps its own draft.
  const models = useMediaModels();
  // A phone's page that loads on the composer, as a reload does, opens it once its controls can show,
  // or after a second, so it rises whole rather than changing height as they come.
  const landed = untrack(() => open() && !desktop());
  const [loaded, setLoaded] = createSignal(false);
  const [late, setLate] = createSignal(false);
  if (landed) {
    void Panel.preload().then(
      () => setLoaded(true),
      () => setLate(true),
    );
    const timer = setTimeout(() => setLate(true), 1000);
    onCleanup(() => clearTimeout(timer));
  }
  const ready = createMemo<boolean>(
    (was) => !!was || !landed || late() || (loaded() && models.settled()),
  );
  const gallery = () => {
    const kind = iterating() ? "image" : kindAt(`/${barPage()}`);
    if (kind !== "video") return kind;
    const only = output("video") || eitherKind();
    return only === "audio" && !models.list("audio").length ? undefined : only;
  };
  createEffect(
    () => (!open() && !composing() ? gallery() : undefined),
    (kind) => {
      if (kind) followKind(kind);
    },
  );
  createEffect(source, (id) => {
    if (!id) return;
    void (async () => {
      try {
        from = await fetchItem(id);
        recreate(from);
      } catch (e) {
        reportError(e);
      }
      // Staged once: a reload keeps the draft as edited since rather than recreating it again.
      if (untrack(source) === id) navigate("/create", { replace: true });
    })();
  });
  // The collapsed one-line prompt reads from its start, whatever the caret last scrolled to; while
  // the composer is open, phones type in the drawer, so it waits for the close. It resets only on a
  // close or new text, since setting scrollLeft forces a layout.
  let shown: string | false = untrack(() => !open() && draft().prompt);
  createEffect(
    () => !open() && draft().prompt,
    (text) => {
      if (text !== false && text !== shown && prompt) {
        prompt.scrollLeft = 0;
        prompt.scrollTop = 0;
      }
      shown = text;
    },
  );
  // Desktops type straight away, caret at the end; phones focus only on a tap, so the keyboard stays down.
  createEffect(open, (o) => {
    if (!o) switched = false;
    if (o && desktop())
      requestAnimationFrame(() => {
        prompt.focus({ preventScroll: true });
        prompt.setSelectionRange(prompt.value.length, prompt.value.length);
      });
  });

  // Audio dropped on or pasted into an audio draft is a voice, where its model clones one.
  const { current } = readCurrent(false);
  const clones = () => composer.kind === "audio" && !!current()?.caps.audioReferences;
  const addFiles = async (files: File[]) => {
    const voices = clones() && files.some((f) => f.type.startsWith("audio/"));
    // A file without a type is sent too, for Studio to tell what it is.
    const wanted = files.filter((f) => !f.type || f.type.startsWith(voices ? "audio/" : "image/"));
    if (!wanted.length) return false;
    const { kind } = composer;
    const results = (await upload.mutate(wanted)) ?? [];
    for (const { media } of results) {
      if (voices && media?.kind === "audio") addVoices([media]);
      else if (!voices && media?.kind === "image") addReference(media.id, kind);
      flush();
    }
    const failed = results.find((r) => r.error);
    if (failed) reportError(new Error(`${failed.name}: ${failed.error}`));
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
      const { kind } = composer,
        voices = clones();
      void (async () => {
        const m = await fetchItem(id);
        if (m.kind !== "audio") await addItemReference(m, undefined, kind);
        else if (voices) addVoices([m]);
      })().catch(referenceFailed);
      if (!open()) navigate("/create");
    }
  };
  // Escape steps back: an assistant proposal first, then an open popup (which handles its own), then the dock.
  const onKeyDown = (e: KeyboardEvent) => {
    // Keys from portalled popups bubble here through Solid's delegation; those popups handle their own Escape.
    if (!form.contains(e.target as Node)) return;
    if (sendKey(e, form, enter()) || undoKey(e) || recentKey(e, prompt, form)) return;
    if (e.key !== "Escape") return;
    if (undoProposal()) return e.preventDefault();
    if (!open() || held()) return;
    if (!popupOpen) close();
  };

  const wanted = () => {
    if (open()) return true;
    if (iterating()) return !listing();
    const kind = kindAt(`/${barPage()}`);
    if (!kind || (kind === "video" && output(kind) === "audio" && !models.list("audio").length))
      return false;
    return !selecting(kind) && choices(kind).view !== "review";
  };
  // As tall as the desktop panel's rows with the space above and between them, so what loads gives way
  // without a jump: two for an image or a video, whose chips have their own, and one for Audio and Iterate.
  const controls = () =>
    desktop() ? `${iterating() || composer.kind === "audio" ? "h-10" : "h-21"} py-0` : undefined;
  // Built before a swipe first needs it, and kept.
  const built = createMemo<boolean>((was) => !!was || wanted() || !!ahead()[0]);

  return (
    <Show when={built()}>
      <div
        // A phone types here under an open session, whose page doesn't scroll with the window.
        data-anchored={!desktop() && iterating() && !listing() ? "" : undefined}
        data-dock-hidden={!wanted() ? "" : undefined}
        // As pages slide it changes over with their own bars, at once.
        data-still={front() ? "" : undefined}
        aria-hidden={!wanted() ? "true" : undefined}
        class={[
          "composer-dock pointer-events-none absolute inset-x-0 bottom-0 z-(--layer-dock) flex max-h-[75%] flex-col px-(--dock-inset) pb-(--dock-bottom)",
          // Clear of Iterate's list of sessions (`features/chat/chat.tsx`), with Chat's side padding beside the sidebar.
          { "lg:left-80 lg:px-6": iterating() },
        ]}
      >
        <form
          aria-label="Composer"
          data-popup-anchor
          onPointerEnter={preloadPanel}
          onPointerDown={preloadPanel}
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
          // Phones open on a tap: the drawer hands focus back to this prompt as it closes.
          onFocusIn={(e) => {
            if (desktop() && !open() && !held() && !refocusing && e.target === prompt)
              navigate("/create");
          }}
          // The collapsed prompt may already have focus, so a click reopens it too; phone Iterate types in place.
          onClick={(e) => {
            if (
              !open() &&
              !held() &&
              !(!desktop() && iterating()) &&
              !(e.target as Element).closest("button, a")
            )
              navigate("/create");
          }}
          onFocusOut={(e) => {
            const to = e.relatedTarget as Element | null;
            if (expanded() && !held() && to && !e.currentTarget.contains(to) && !above(to)) close();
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
            "relative mx-auto flex isolate min-h-0 w-full max-w-(--composer-width) flex-col border border-transparent nest [--nest-inset:--spacing(1.5)] p-(--nest-inset) transition-[border-radius] duration-(--duration-base) ease-(--ease-out)",
            // Out of reach at once as it goes; its fade then ends hidden (`data-dock-hidden`), which also
            // keeps it from Tab and screen readers without `inert`'s restyle of everything in it.
            wanted() ? "pointer-events-auto" : "pointer-events-none",
            iterating()
              ? "[--nest-radius:var(--radius-xl)]"
              : expanded()
                ? "[--nest-radius:var(--radius-xl)]"
                : // A pill at one line's height, near enough the open radius to ease between them.
                  "[--nest-radius:2rem] has-data-failed:[--nest-radius:var(--radius-xl)]",
          ]}
        >
          {/* A layer of its own, so it stretches as the dock changes height and nothing in it does. */}
          <div
            ref={(el) => (surface = el)}
            aria-hidden="true"
            class={[
              "pointer-events-none absolute -inset-px -z-10 origin-bottom rounded-[inherit] border border-border shadow-raised",
              iterating() ? "bg-surface in-focus-within:border-foreground/30" : "bg-overlay",
            ]}
          />
          <Show when={dragging()}>
            <DropHint class="inset-0 rounded-[inherit]">Drop to Add Reference</DropHint>
          </Show>
          <div
            ref={attached((el: HTMLDivElement) => stand(el, () => ({ surface, content }), moved))}
            class="flex min-h-0 flex-col"
          >
            <div ref={(el) => (content = el)} class="flex min-h-0 flex-col">
              <EditStatus class="px-3 pt-1.5" />
              <Show when={expanded()}>
                <AssistStatus class="px-3 pt-1.5" />
              </Show>
              <div
                class={[
                  "flex shrink-0 flex-wrap gap-1",
                  "min-h-11",
                  expanded() ? "items-start" : "items-center",
                  !desktop() && !expanded() && !iterating() && "cursor-pointer",
                ]}
              >
                <TextArea
                  hideLabel
                  label={text().label}
                  ref={(el) => (prompt = el)}
                  value={draft().prompt}
                  onChange={changePrompt}
                  readOnly={!desktop() && !expanded() && !iterating()}
                  inputmode={!desktop() && !expanded() && !iterating() ? "none" : undefined}
                  rows={1}
                  placeholder={text().placeholder}
                  bare
                  class={`text-base! ${
                    expanded()
                      ? "max-h-[min(30vh,12rem)] min-h-14"
                      : // A phone types Iterate's next change here, so it wraps and grows as Chat's box does.
                        !desktop() && iterating()
                        ? "max-h-48 min-h-11"
                        : "h-[1lh] max-h-[1lh] min-h-0 overflow-hidden py-0 text-ellipsis whitespace-pre"
                  } ${!desktop() && !expanded() && !iterating() ? "cursor-pointer" : ""}`}
                />
                <Show when={expanded()}>
                  <div class="flex shrink-0 animate-view-enter">
                    <RecentChip />
                    <PromptTools />
                  </div>
                </Show>
                <Show when={!expanded() && !(!desktop() && iterating())}>
                  <div class={["flex shrink-0 items-center", { "animate-view-enter": opened() }]}>
                    <Loading
                      fallback={
                        <span class="mr-0.5 grid size-10 shrink-0 place-items-center pointer-coarse:min-h-11">
                          <Spinner />
                        </span>
                      }
                    >
                      {/* The open composer says what failed; the bar has room for Try Again alone. */}
                      <Guard bare what="the models" class="mr-1">
                        <FirstReference open={() => navigate("/create")} />
                        <Send expand={() => navigate("/create")} />
                      </Guard>
                    </Loading>
                  </div>
                </Show>
              </div>
              <Show when={!expanded() && !desktop() && iterating()}>
                <div class="flex items-center gap-1.5 p-1">
                  <Guard bare what="the models" class="ml-auto">
                    {/* One boundary, so Composer Options shows with the chips rather than moving aside for them. */}
                    <Loading fallback={null}>
                      <WriterChip bare />
                      <CurrentModel value={readCurrent()}>
                        <ModelChip shrink />
                      </CurrentModel>
                      <Button
                        variant="secondary"
                        size="sm"
                        label="Composer Options"
                        onClick={() => navigate("/create")}
                        class="shrink-0"
                      >
                        <Icon of={SlidersHorizontal} />
                      </Button>
                    </Loading>
                    <span class="ml-auto" />
                    <Loading
                      fallback={
                        <span class="mr-0.5 grid size-10 shrink-0 place-items-center pointer-coarse:min-h-11">
                          <Spinner />
                        </span>
                      }
                    >
                      <Send expand={() => navigate("/create")} />
                    </Loading>
                  </Guard>
                </div>
              </Show>
              <Show when={kept()}>
                <Fold open={expanded()}>
                  <Loading
                    fallback={
                      <Show when={expanded()}>
                        <ModelsLoading class={controls()} />
                      </Show>
                    }
                  >
                    <ModelsGuard class={controls()}>
                      <Panel
                        shown={expanded()}
                        flush={held() && !desktop()}
                        onSwitchKind={onSwitchKind}
                        onSent={() => {
                          if (!desktop() && !held()) close();
                        }}
                      />
                    </ModelsGuard>
                  </Loading>
                </Fold>
              </Show>
            </div>
          </div>
        </form>
      </div>
      <Show when={!desktop()}>
        <ComposerDrawer
          open={showing() && ready()}
          panel={Panel}
          onClose={() => close(false)}
          onSwitchKind={onSwitchKind}
        />
      </Show>
    </Show>
  );
}

/** The collapsed dock's first reference, beside Send, where the model takes one; it opens the composer. */
function FirstReference(props: { open: () => void }) {
  const { current } = useCurrent();
  const id = () => {
    const caps = current()?.caps ?? { kind: composer.kind };
    const d = draft();
    return (
      (slots(caps, d.videoMode).length && d.references.find(Boolean)) ||
      (clipSlots(caps, d.videoMode).pictures.length && d.pictures.find(Boolean)) ||
      (clipSlots(caps).voices.length && d.voices[0]) ||
      0
    );
  };
  return (
    <Show when={id()}>
      {(id) => (
        <button
          type="button"
          aria-label="References"
          onClick={() => props.open()}
          class="mr-0.5 shrink-0 cursor-pointer rounded-sm outline-none focus-visible:status-focused"
        >
          <img src={thumbUrl({ id: id() })} alt="" class="size-9 rounded-sm object-cover" />
        </button>
      )}
    </Show>
  );
}
