import { ExternalLink } from "lucide";
import { createSignal, For, Show } from "solid-js";
import { toast } from "solid-sonner";
import type { RedditPost } from "studio-web/types";

import { ago } from "../../lib/format";
import { useRedditImport, useRedditPost } from "../../queries/browse";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Sheet } from "../../ui/sheet";
import { useImported, USES, type Use } from "./use";

/** A post's images and videos, each importable or usable in the composer, with comments on demand. */
export function Post(props: { post?: RedditPost; onClose: () => void }) {
  const [comments, setComments] = createSignal(false);
  const detail = useRedditPost(() => props.post?.id, comments);
  const importer = useRedditImport(),
    done = useImported();
  const [busy, setBusy] = createSignal("");
  const run = async (index: number, use: Use) => {
    const p = props.post!,
      m = p.media![index];
    setBusy(`${index}${use}`);
    try {
      done(
        await importer.mutate({
          id: p.id,
          subreddit: p.subreddit,
          title: p.title,
          author: p.author,
          path: m.path,
          kind: m.kind,
          index,
        }),
        use,
      );
    } finally {
      setBusy("");
    }
  };
  const importAll = async () => {
    setBusy("all");
    const p = props.post!;
    try {
      for (const [index, m] of p.media!.entries())
        await importer.mutate({
          id: p.id,
          subreddit: p.subreddit,
          title: p.title,
          author: p.author,
          path: m.path,
          kind: m.kind,
          index,
        });
      toast.success(`Imported ${p.media!.length} to Images`);
    } finally {
      setBusy("");
    }
  };
  return (
    <Sheet
      open={!!props.post}
      onOpenChange={(o) => {
        if (!o) {
          setComments(false);
          props.onClose();
        }
      }}
      title={props.post?.title ?? ""}
      placement="right"
      tall
    >
      <Show when={props.post}>
        {(p) => (
          <div class="flex flex-col gap-4 pb-4">
            <p class="text-sm text-muted">
              r/{p().subreddit} · u/{p().author} · {ago(p().created * 1000)}
            </p>
            <div class="-mx-4 flex snap-x snap-mandatory gap-2 overflow-x-auto px-4">
              <For each={p().media}>
                {(m, i) => (
                  <figure class="w-[85%] shrink-0 snap-center">
                    <img
                      src={m.file}
                      alt=""
                      class="max-h-[50vh] w-full rounded-md bg-default object-contain"
                    />
                    <div class="mt-2 flex flex-wrap gap-1.5">
                      <For each={USES}>
                        {(u) => (
                          <Button
                            size="sm"
                            variant={u.use === "import" ? "primary" : "tertiary"}
                            disabled={!!busy()}
                            onClick={() => run(i(), u.use)}
                          >
                            {busy() === `${i()}${u.use}` ? <Spinner /> : u.label}
                          </Button>
                        )}
                      </For>
                    </div>
                  </figure>
                )}
              </For>
            </div>
            <div class="flex flex-wrap gap-2">
              <Show when={(p().media?.length ?? 0) > 1}>
                <Button variant="secondary" disabled={!!busy()} onClick={importAll}>
                  {busy() === "all" ? <Spinner /> : `Import All ${p().media!.length} as a Run`}
                </Button>
              </Show>
              <Button variant="tertiary" onClick={() => setComments(true)} disabled={comments()}>
                Show Comments
              </Button>
              <a
                class="button button--ghost button--md"
                href={`https://www.reddit.com/r/${p().subreddit}/comments/${p().id.replace(/^t3_/, "")}`}
                target="_blank"
                rel="noreferrer"
              >
                Open on Reddit <Icon of={ExternalLink} class="size-4" />
              </a>
            </div>
            <Show when={comments()}>
              <Show when={detail.isSuccess && detail.data} fallback={<Spinner />}>
                <ul class="divide-y divide-separator text-sm">
                  <For each={detail.data!.comments ?? []}>
                    {(c) => (
                      <li class="py-2">
                        <p class="text-xs text-muted">
                          u/{c.author} · {ago(c.created * 1000)}
                        </p>
                        <p>{c.body}</p>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            </Show>
          </div>
        )}
      </Show>
    </Sheet>
  );
}
