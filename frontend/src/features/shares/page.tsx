// A shared chat's public page, an entry of its own: it reads only what the link shows and loads
// nothing of the signed-in app.
import "../../theme/index.css";
import { render } from "@solidjs/web";
import { createSignal, For, Match, Show, Switch } from "solid-js";

import { api, StudioError } from "../../api/client";
import type { SharesSharedChat, SharesSharedItem } from "../../api/types.gen";
import { Button } from "../../ui/buttons/button";
import { Empty, LoadingState } from "../../ui/marks/empty";
import { Markdown } from "../../ui/text/markdown";

const token = location.pathname.split("/").at(-1)!;
const [chat, setChat] = createSignal<SharesSharedChat>();
const [failed, setFailed] = createSignal("");
const load = () => {
  setFailed("");
  api
    .request("GET /api/shares/{token}/chat", { params: { token } })
    .then(setChat, (e: Error) =>
      setFailed(e instanceof StudioError ? e.message : "Couldn't load the chat."),
    );
};
load();

const address = (part: "file" | "thumb", item: SharesSharedItem) =>
  api.url("GET /api/shares/{token}/{part}/{media}", {
    params: { token, part, media: String(item.id) },
  });

const Item = (props: { item: SharesSharedItem }) => (
  <Switch
    fallback={
      <a
        href={address("file", props.item)}
        target="_blank"
        rel="noreferrer"
        aria-label="Open Image"
        class="rounded-md outline-none focus-visible:status-focused"
      >
        <img
          src={address("thumb", props.item)}
          alt=""
          loading="lazy"
          width={props.item.width || undefined}
          height={props.item.height || undefined}
          class="h-auto max-h-80 w-auto max-w-full rounded-md"
        />
      </a>
    }
  >
    <Match when={props.item.kind === "video"}>
      <video
        controls
        playsinline
        preload="none"
        poster={address("thumb", props.item)}
        src={address("file", props.item)}
        width={props.item.width || undefined}
        height={props.item.height || undefined}
        class="h-auto max-h-80 w-auto max-w-full rounded-md"
      />
    </Match>
    <Match when={props.item.kind === "audio"}>
      <audio controls preload="none" src={address("file", props.item)} class="max-w-full" />
    </Match>
  </Switch>
);

function SharedChat() {
  return (
    <main class="pane mx-auto flex h-full max-w-3xl flex-col gap-4 px-4 py-6">
      <Show
        when={chat()}
        fallback={
          <Show when={failed()} fallback={<LoadingState label="Loading Chat" />}>
            {(message) => (
              <Empty
                action={
                  <Button variant="secondary" onClick={load}>
                    Try Again
                  </Button>
                }
              >
                {message()}
              </Empty>
            )}
          </Show>
        }
      >
        {(shown) => (
          <>
            <h1 class="text-xl font-semibold select-text [overflow-wrap:anywhere]">
              {shown().title}
            </h1>
            <For each={shown().messages ?? []}>
              {(m) => (
                <article
                  aria-label={m.role === "user" ? "Message" : "Reply"}
                  class={["flex flex-col gap-2", { "items-end": m.role === "user" }]}
                >
                  <Show when={m.media?.length}>
                    <div class={["flex flex-wrap gap-1", { "order-last": m.role === "assistant" }]}>
                      <For each={m.media ?? []}>{(item) => <Item item={item} />}</For>
                    </div>
                  </Show>
                  <Show when={m.text}>
                    <Show when={m.role === "user"} fallback={<Markdown text={m.text} />}>
                      <p class="max-w-17/20 rounded-xl rounded-br-xs bg-default px-4 py-2 text-base whitespace-pre-wrap select-text [overflow-wrap:anywhere] md:text-sm">
                        {m.text}
                      </p>
                    </Show>
                  </Show>
                </article>
              )}
            </For>
          </>
        )}
      </Show>
    </main>
  );
}

render(() => <SharedChat />, document.getElementById("root")!);
