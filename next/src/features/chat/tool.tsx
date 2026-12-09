import { useNavigate } from "@solidjs/router";
import { Images, RotateCcw } from "lucide";
import { For, Show } from "solid-js";
import type { ChatMessage } from "studio-web/types";

import { api } from "../../api/client";
import { thumbUrl } from "../../api/media";
import { count } from "../../lib/format";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Progress } from "../../ui/progress";
import { recreate } from "../composer/draft";
import { viewerPath } from "../viewer/link";

/** A generate_image call: its job's progress, then the results with their actions. */
export function ToolResult(props: { message: ChatMessage }) {
  const navigate = useNavigate();
  const result = () =>
    JSON.parse(props.message.content || "{}") as {
      status?: string;
      progress?: number;
      count?: number;
    };
  const done = () => result().status === "done";
  const again = async (id: number) => {
    recreate(await api.request("GET /api/media/{id}", { params: { id: String(id) } }));
    navigate("/create");
  };
  return (
    <div class="max-w-md space-y-2 rounded-lg border border-border bg-surface p-3">
      <p class="text-sm">
        {done()
          ? `Generated ${count(result().count ?? 0, "image")}`
          : `Generating ${count(result().count ?? 2, "image")}…`}
      </p>
      <Show when={!done()}>
        <Progress value={(result().progress ?? 0) * 100} label="Generating" />
      </Show>
      <Show when={props.message.images?.length}>
        <div class="grid grid-cols-2 gap-1">
          <For each={props.message.images}>
            {(id) => (
              <button
                type="button"
                aria-label="Open Image"
                onClick={() => navigate(viewerPath({ id, kind: "image" }))}
                class="overflow-hidden rounded-md outline-none focus-visible:status-focused"
              >
                <img
                  src={thumbUrl({ id })}
                  alt=""
                  loading="lazy"
                  class="aspect-square w-full bg-default object-cover"
                />
              </button>
            )}
          </For>
        </div>
        <div class="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void again(props.message.images![0])}
          >
            <Icon of={RotateCcw} />
            Recreate in Composer
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => navigate(`/images?ids=${props.message.images!.join(",")}`)}
          >
            <Icon of={Images} />
            Show in Gallery
          </Button>
        </div>
      </Show>
    </div>
  );
}
