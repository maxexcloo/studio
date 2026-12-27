import { CheckCheck, Eye } from "lucide";
import { Show } from "solid-js";

import { api } from "../../api/client";
import { keys } from "../../data/core";
import { noop, queryClient } from "../../queries/client";
import { useBulk } from "../../queries/media";
import { Button } from "../../ui/button";
import { confirmAction } from "../../ui/dialogs";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { toast } from "../../ui/toast";
import { reviewDrop, reviewTop } from "./deck-undo";
import { listFilter } from "./filters";
import { galleryPage, narrowedWithEntry, type Kind } from "./state";

const DAY = 86_400_000;

/**
 * Gallery Review's Mark Viewed menu: marks older items in the current Review filter (or all
 * matching items) as viewed and reviewed in one bulk request. Narrowed to a run or chat it is one
 * button, Mark Rest Viewed, which the deck's Undo takes back.
 */
export function ReviewMoreMenu(props: { kind: Kind; disabled?: boolean }) {
  const bulk = useBulk();
  const page = () => galleryPage(props.kind);
  const top = () => reviewTop()[page()];

  const mark = (opts: { until?: number; except?: number[]; undo?: boolean } = {}) => {
    const kind = props.kind;
    const filter = { ...listFilter(kind) };
    if (opts.until !== undefined) {
      const existing = filter.until && /^\d+$/.test(filter.until) ? Number(filter.until) : NaN;
      filter.until = String(
        Number.isFinite(existing) ? Math.min(existing, opts.until) : opts.until,
      );
    }
    const query = api.url("GET /api/media", { query: filter }).split("?")[1] ?? "";
    const refresh = () => {
      void queryClient.invalidateQueries({ queryKey: keys.pageCounts(kind) });
      void queryClient.invalidateQueries({ queryKey: keys.mediaLists });
      void queryClient.invalidateQueries({ queryKey: keys.timelines });
    };
    void bulk.mutate({ action: "viewed", query, except: opts.except }).then((results) => {
      const marked = new Set((results ?? []).filter((r) => !r.error).map((r) => r.id));
      if (!marked.size) {
        toast(opts.until !== undefined ? "No older items matched" : "No items matched");
        return;
      }
      const undo = () =>
        api
          .request("POST /api/media/bulk", {
            // As a query, which may name any number of items.
            body: { action: "unviewed", query: [...marked].map((id) => `id=${id}`).join("&") },
          })
          .then(refresh);
      reviewDrop()[galleryPage(kind)]?.(marked, opts.undo ? undo : undefined);
      refresh();
    }, noop);
  };
  const run = (opts: { title: string; body: string; until?: number; except?: number[] }) =>
    confirmAction({
      title: opts.title,
      action: "Mark Viewed",
      body: opts.body,
      run: () => mark(opts),
    });
  const markRest = () => {
    // Undo makes every item unviewed again, so it is offered only where all of them were.
    if (listFilter(props.kind).viewed === "false") return mark({ undo: true });
    run({
      title: "Mark Rest Viewed",
      body: "Every item left in this Review will be marked viewed and reviewed.",
    });
  };

  const items = (): MenuItem[] => {
    const hasTop = !!top();
    return [
      ...(hasTop
        ? [
            {
              section: "Mark Older Viewed",
              label: "Older Than Current Card",
              icon: <Icon of={Eye} />,
              onSelect: () => {
                const shown = top();
                if (!shown) return;
                run({
                  title: "Mark Older Viewed",
                  body: "Items older than this card in the current review filter will be marked viewed and reviewed.",
                  until: shown.createdAt,
                  except: [shown.id],
                });
              },
            },
          ]
        : []),
      {
        section: hasTop ? undefined : "Mark Older Viewed",
        label: "Older Than 1 Day",
        icon: <Icon of={Eye} />,
        onSelect: () =>
          run({
            title: "Mark Older Viewed",
            body: "Items older than 1 day in the current review filter will be marked viewed and reviewed.",
            until: Date.now() - DAY,
          }),
      },
      {
        label: "Older Than 7 Days",
        icon: <Icon of={Eye} />,
        onSelect: () =>
          run({
            title: "Mark Older Viewed",
            body: "Items older than 7 days in the current review filter will be marked viewed and reviewed.",
            until: Date.now() - 7 * DAY,
          }),
      },
      {
        label: "Older Than 30 Days",
        icon: <Icon of={Eye} />,
        onSelect: () =>
          run({
            title: "Mark Older Viewed",
            body: "Items older than 30 days in the current review filter will be marked viewed and reviewed.",
            until: Date.now() - 30 * DAY,
          }),
      },
      {
        divider: true,
        label: "Mark All Viewed",
        icon: <Icon of={CheckCheck} />,
        onSelect: () =>
          run({
            title: "Mark All Viewed",
            body: "All matching items in the current review filter will be marked viewed and reviewed.",
          }),
      },
    ];
  };

  return (
    <Show
      when={narrowedWithEntry(props.kind)}
      fallback={
        <Menu
          label="Mark Viewed"
          items={items}
          trigger={(p) => (
            <Button
              {...p}
              variant="ghost"
              label="Mark Viewed"
              disabled={props.disabled || bulk.isPending}
            >
              <Icon of={CheckCheck} />
            </Button>
          )}
        />
      }
    >
      <Button
        variant="ghost"
        label="Mark Rest Viewed"
        disabled={props.disabled || bulk.isPending}
        onClick={markRest}
      >
        <Icon of={CheckCheck} />
      </Button>
    </Show>
  );
}
