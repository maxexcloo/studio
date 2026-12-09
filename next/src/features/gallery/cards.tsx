import { useNavigate } from "@solidjs/router";
import { Trophy } from "lucide";
// The Runs and Comparisons views: a card per run or comparison, with its cover and a count.
import { createMemo, For, Show } from "solid-js";

import { placeholder, thumbUrl, type Media } from "../../api/media";
import { ago, count } from "../../lib/format";
import { useComparisons } from "../../queries/compare";
import { useMediaList } from "../../queries/media";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { setTransient, type Kind } from "./state";

const ORIGINS: Record<string, string> = {
  composer: "Composer",
  dream: "Dream",
  chat: "Chat",
  mcp: "MCP",
  upload: "Uploads",
};
const grid =
  "grid grid-cols-2 gap-3 px-2 md:grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] md:px-0";

function Cover(props: { items: Media[] }) {
  return (
    <div class="grid aspect-4/3 grid-flow-col gap-0.5 overflow-hidden rounded-md bg-default">
      <For each={props.items.slice(0, 3)}>
        {(m) => (
          <img
            src={thumbUrl(m)}
            alt=""
            loading="lazy"
            class="size-full bg-cover object-cover"
            style={{ "background-image": `url(${placeholder(m)})` }}
          />
        )}
      </For>
    </div>
  );
}

export function Runs(props: { kind: Kind }) {
  const navigate = useNavigate();
  const list = useMediaList(() => ({ kind: props.kind, sort: "newest", "exclude-disliked": "1" }));
  const runs = createMemo(() => {
    const by = new Map<string, Media[]>();
    for (const m of list.data?.pages.flatMap((p) => p.items ?? []) ?? [])
      if (m.setId) by.set(m.setId, [...(by.get(m.setId) ?? []), m]);
    return [...by].map(([id, items]) => ({ id, items }));
  });
  const open = (id: string, title: string) => {
    setTransient(props.kind, { set: { id, title } });
    navigate(props.kind === "video" ? "/videos" : "/images");
  };
  return (
    <Show
      when={runs().length}
      fallback={<Empty>No runs yet. Runs gather the results of one generation.</Empty>}
    >
      <div class={grid}>
        <For each={runs()}>
          {(r) => (
            <button
              type="button"
              onClick={() => open(r.id, r.items[0].setTitle || r.items[0].title)}
              class="group space-y-2 text-left"
            >
              <Cover items={r.items} />
              <div class="px-0.5">
                <p class="truncate text-sm font-medium group-hover:underline">
                  {r.items[0].setTitle || r.items[0].title}
                </p>
                <p class="truncate text-xs text-muted">
                  {count(r.items.length, "Result")} ·{" "}
                  {ORIGINS[r.items[0].origin] ?? r.items[0].origin}
                  {r.items[0].originDetail ? `: ${r.items[0].originDetail}` : ""} ·{" "}
                  {ago(r.items[0].createdAt)}
                </p>
              </div>
            </button>
          )}
        </For>
      </div>
    </Show>
  );
}

export function Comparisons(props: { kind: Kind }) {
  const navigate = useNavigate();
  const comparisons = useComparisons();
  const mine = () =>
    (comparisons.data ?? []).filter((c) => c.variants?.some((v) => v.kind === props.kind));
  const covers = useMediaList(() => ({
    ids:
      mine()
        .flatMap((c) => (c.variants ?? []).flatMap((v) => v.mediaIds ?? []))
        .join(",") || "0",
  }));
  const byId = createMemo(
    () => new Map((covers.data?.pages.flatMap((p) => p.items ?? []) ?? []).map((m) => [m.id, m])),
  );
  const media = (ids: number[]) => ids.map((id) => byId().get(id)).filter((m): m is Media => !!m);
  return (
    <Show
      when={mine().length}
      fallback={
        <Empty>
          No comparisons yet. Compare from the composer's Compare chip or an item's Recreate menu.
        </Empty>
      }
    >
      <div class={grid}>
        <For each={mine()}>
          {(c) => {
            const winnerFirst = () =>
              [...(c.variants ?? [])]
                .sort(
                  (a, b) =>
                    Number(b.mediaIds?.includes(c.winnerId ?? -1)) -
                    Number(a.mediaIds?.includes(c.winnerId ?? -1)),
                )
                .flatMap((v) => v.mediaIds ?? []);
            return (
              <button
                type="button"
                onClick={() => navigate(`/compare/${c.id}`)}
                class="group space-y-2 text-left"
              >
                <Cover items={media(winnerFirst())} />
                <div class="px-0.5">
                  <p class="flex items-center gap-1.5 truncate text-sm font-medium group-hover:underline">
                    <Show when={c.winnerId}>
                      <Icon of={Trophy} class="size-3.5 shrink-0 text-muted" />
                    </Show>
                    {c.title}
                  </p>
                  <p class="truncate text-xs text-muted">
                    {count(c.variants?.length ?? 0, "Variant")} ·{" "}
                    {c.status === "running"
                      ? "Running"
                      : c.status === "failed"
                        ? "Failed"
                        : ago(c.createdAt)}
                  </p>
                </div>
              </button>
            );
          }}
        </For>
      </div>
    </Show>
  );
}
