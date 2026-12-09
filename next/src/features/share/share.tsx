import { useParams } from "@solidjs/router";
import { Download } from "lucide";
import { Errored, Loading, Show } from "solid-js";

import { api } from "../../api/client";
import { duration } from "../../lib/format";
import { useSharedItem } from "../../queries/media";
import { Button } from "../../ui/button";
import { Empty, Loading as Busy } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { save } from "../gallery/share";

/** A public share page: the item large, its title and Download, as Studio serves it at /share/:token. */
export default function Share() {
  const params = useParams();
  const shared = useSharedItem(() => params.token!);
  const part = (p: string) =>
    api.url("GET /api/shares/{token}/{part}", { params: { token: params.token!, part: p } });
  return (
    <main class="flex h-full flex-col bg-background text-foreground">
      <Errored fallback={<Empty>This link no longer works.</Empty>}>
        <Loading fallback={<Busy label="Loading" />}>
          <Show when={shared.data} fallback={<Empty>This link no longer works.</Empty>}>
            {(s) => (
              <>
                <div class="min-h-0 flex-1 bg-black p-2 md:p-6">
                  <Show
                    when={s().kind === "video"}
                    fallback={
                      <img src={part("file")} alt={s().title} class="size-full object-contain" />
                    }
                  >
                    <video
                      src={part("file")}
                      poster={part("thumbnail")}
                      controls
                      autoplay
                      muted
                      loop
                      playsinline
                      class="size-full object-contain"
                    />
                  </Show>
                </div>
                <footer class="mx-auto flex w-full max-w-5xl items-center gap-3 px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
                  <div class="min-w-0 flex-1">
                    <h1 class="truncate text-base font-medium">{s().title}</h1>
                    <p class="text-xs text-muted tabular-nums">
                      {s().width} × {s().height}
                      {s().duration ? ` · ${duration(s().duration)}` : ""} · Made with Studio
                    </p>
                  </div>
                  <Button
                    variant="secondary"
                    onClick={() =>
                      save(part("file"), `${s().title}.${s().kind === "video" ? "mp4" : "webp"}`)
                    }
                  >
                    <Icon of={Download} />
                    Download
                  </Button>
                </footer>
              </>
            )}
          </Show>
        </Loading>
      </Errored>
    </main>
  );
}
