import {
  createEffect,
  createSignal,
  createUniqueId,
  For,
  Match,
  Show,
  Switch,
  untrack,
} from "solid-js";

import { thumbUrl } from "../../api/media";
import type { StoreMedia } from "../../api/types.gen";
import { afterPaint } from "../../lib/screen/after-paint";
import { noop } from "../../queries/client/client";
import { Button } from "../../ui/buttons/button";
import { TextLink } from "../../ui/buttons/text-link";
import { Confirm } from "../../ui/dialogs/confirm";
import { SwitchRow } from "../../ui/fields/switch";
import { TextArea, TextField } from "../../ui/fields/text-field";
import { DialogFooter, Modal } from "../../ui/layers/modal";
import { EachOpening } from "../../ui/layers/opening";
import { Spinner } from "../../ui/marks/empty";
import { ErrorMessage } from "../../ui/marks/error-message";
import { posting, setPosting, useCivitaiPosts } from "./posting";
import { noticesOf, postOf } from "./posts";
import {
  useCivitaiPostCheck,
  useDeleteCivitaiPost,
  useMakeCivitaiDraft,
  usePublishCivitaiPost,
  useRefreshCivitaiPost,
} from "./queries";

/** Post to Civitai: a draft of the items chosen, then how it stands there. */
export function PostDialog() {
  return (
    <EachOpening of={posting()} onClose={() => setPosting(undefined)}>
      {(of, opening) => <Post {...opening} {...of} />}
    </EachOpening>
  );
}

const Pictures = (props: { items: StoreMedia[] }) => (
  <div class="flex gap-1 overflow-x-auto overscroll-x-contain no-scrollbar">
    <For each={props.items} keyed={(m) => m.id}>
      {(m) => (
        <img
          src={thumbUrl(m())}
          alt=""
          class="size-14 shrink-0 rounded-sm bg-default object-cover"
        />
      )}
    </For>
  </div>
);

/** What a post on Civitai, or on its way there, says of itself. */
const STANDS = {
  draft: "This is a draft on Civitai. Only you can see it.",
  published: "This is published on Civitai.",
  sending: "Sending to Civitai. It carries on if you close this.",
};

// One dialog throughout, so going from the form to how the post stands neither closes nor moves it.
function Post(props: {
  items: StoreMedia[];
  done?: () => void;
  open: boolean;
  onClose: () => void;
}) {
  const form = createUniqueId();
  const ids = () => props.items.map((m) => m.id);
  const posts = useCivitaiPosts(() => true);
  const check = useCivitaiPostCheck(ids);
  const make = useMakeCivitaiDraft(),
    refresh = useRefreshCivitaiPost(),
    publish = usePublishCivitaiPost(),
    remove = useDeleteCivitaiPost();
  // Kept here, so what was typed is still there should the draft fail.
  const [title, setTitle] = createSignal("");
  const [description, setDescription] = createSignal("");
  const [prompts, setPrompts] = createSignal(true);
  // The form shows for items posted before once Post Again asks for it.
  const [again, setAgain] = createSignal(false);
  const [asking, setAsking] = createSignal<"publish" | "delete">();
  const [looked, setLooked] = createSignal(false);

  const last = () => postOf(posts.data ?? [], ids());
  const made = () => {
    const p = last();
    return p && p.state !== "failed" && !again() ? p : undefined;
  };
  const stands = () => made()?.state;
  const notices = () => (check.data ? noticesOf(check.data, props.items.length) : []);
  const busy = () => refresh.isPending || publish.isPending || remove.isPending;
  // A draft there as this opened may have been published or deleted on Civitai since; one that can't be
  // read stays as it was. Once, as looking has the posts read again, which runs this again.
  let opened = false;
  createEffect(
    () => posts.data && { draft: untrack(stands) === "draft" },
    (found) => {
      if (!found || opened) return;
      opened = true;
      if (found.draft) afterPaint(() => run(refresh));
    },
  );
  const run = (act: typeof refresh | typeof publish | typeof remove) => {
    const p = made();
    if (p) void (act.mutate(p.id) as Promise<unknown>).catch(noop);
  };
  const save = (e: Event) => {
    e.preventDefault();
    void make
      .mutate({
        // What was said above the button is what its press accepts.
        accepted: notices().length > 0,
        again: again(),
        description: description(),
        media: ids(),
        prompts: prompts(),
        title: title(),
      })
      .then(() => {
        setAgain(false);
        props.done?.();
      }, noop);
  };
  const error = () =>
    made()
      ? (publish.error?.message ??
        remove.error?.message ??
        (looked() ? refresh.error?.message : undefined))
      : (make.error?.message ??
        check.data?.problem ??
        check.error?.message ??
        posts.error?.message ??
        (last()?.state === "failed" ? last()!.problem : undefined));

  return (
    <>
      <Modal
        open={props.open}
        onOpenChange={(o) => !o && props.onClose()}
        title="Post to Civitai"
        size="lg"
        footer={
          <Switch>
            <Match when={!made()}>
              <DialogFooter>
                <Button variant="tertiary" onClick={() => props.onClose()}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  form={form}
                  pending={make.isPending}
                  disabled={!posts.data || !check.data || check.isFetching || !!check.data.problem}
                >
                  Make Draft
                </Button>
              </DialogFooter>
            </Match>
            <Match when={stands() === "draft"}>
              <DialogFooter
                leading={
                  <Button
                    variant="tertiary"
                    tone="danger"
                    disabled={busy()}
                    pending={remove.isPending}
                    onClick={() => setAsking("delete")}
                  >
                    Delete Draft
                  </Button>
                }
              >
                <Button variant="tertiary" disabled={busy()} onClick={() => setAgain(true)}>
                  Post Again
                </Button>
                <Button
                  disabled={busy()}
                  pending={publish.isPending}
                  onClick={() => setAsking("publish")}
                >
                  Publish
                </Button>
              </DialogFooter>
            </Match>
            <Match when={stands() === "published"}>
              <DialogFooter>
                <Button variant="secondary" onClick={() => setAgain(true)}>
                  Post Again
                </Button>
              </DialogFooter>
            </Match>
            <Match when={stands() === "unsure"}>
              <DialogFooter>
                <Button variant="tertiary" disabled={busy()} onClick={() => run(remove)}>
                  Remove
                </Button>
                <Button
                  disabled={busy()}
                  pending={refresh.isPending}
                  onClick={() => {
                    setLooked(true);
                    run(refresh);
                  }}
                >
                  Check Again
                </Button>
              </DialogFooter>
            </Match>
          </Switch>
        }
      >
        <div class="space-y-4 text-sm">
          <Pictures items={props.items} />
          <Show
            when={made()}
            fallback={
              <form id={form} onSubmit={save} class="space-y-4">
                <TextField label="Title" maxLength={255} value={title()} onChange={setTitle} />
                <TextArea
                  label="Description"
                  maxLength={10000}
                  value={description()}
                  onChange={setDescription}
                  rows={3}
                />
                <SwitchRow
                  label="Send Prompt & Settings"
                  hint="Civitai shows them with the post, with the model and LoRAs."
                  checked={prompts()}
                  onChange={setPrompts}
                />
                <Show when={notices().length}>
                  <ul class="space-y-1 text-warning">
                    <For each={notices()}>{(line) => <li>{line}</li>}</For>
                  </ul>
                </Show>
                <p class="text-xs text-muted">
                  Only you can see a draft. Publishing is a separate step.
                </p>
              </form>
            }
          >
            {(p) => (
              <>
                <Show when={p().title}>
                  <p class="font-medium wrap-break-word">{p().title}</p>
                </Show>
                <Show when={STANDS[p().state as keyof typeof STANDS]}>
                  {(words) => (
                    <p class="flex items-center gap-2 text-muted">
                      <Show when={p().state === "sending"}>
                        <Spinner />
                      </Show>
                      {words()}
                    </p>
                  )}
                </Show>
                <Show when={p().problem}>
                  <p class="text-warning">{p().problem}</p>
                </Show>
                <Show when={p().url}>
                  <p>
                    <TextLink href={p().url!} target="_blank" rel="noreferrer">
                      Open on Civitai
                    </TextLink>
                  </p>
                </Show>
              </>
            )}
          </Show>
          <Show when={error()}>{(e) => <ErrorMessage>{e()}</ErrorMessage>}</Show>
        </div>
      </Modal>
      <Confirm
        open={asking() === "publish"}
        onOpenChange={(open) => !open && setAsking(undefined)}
        title="Publish on Civitai"
        action="Publish"
        onConfirm={() => run(publish)}
      >
        Everyone on Civitai can see this post. Studio can't make it a draft again.
      </Confirm>
      <Confirm
        open={asking() === "delete"}
        onOpenChange={(open) => !open && setAsking(undefined)}
        title="Delete Draft"
        action="Delete"
        danger
        onConfirm={() => run(remove)}
      >
        This deletes the draft from Civitai. Your pictures and clips stay in Studio.
      </Confirm>
    </>
  );
}
