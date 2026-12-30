import { CheckCheck, Eye } from "lucide";
import { Show } from "solid-js";

import { api } from "../../../api/client";
import { galleryPage, narrowedWithEntry, type Kind } from "../../../app/gallery/gallery-state";
import { keys } from "../../../data/cache/queries";
import { noop, queryClient } from "../../../queries/client/client";
import { useBulk } from "../../../queries/media/media";
import { Button } from "../../../ui/buttons/button";
import { confirmAction } from "../../../ui/dialogs/dialogs";
import { Icon } from "../../../ui/marks/icon";
import { Menu, type MenuItem } from "../../../ui/menus/menu";
import { toast } from "../../../ui/notices/toast";
import { listFilter } from "../filters/filters";
import { reviewDrop, reviewTop } from "./deck-undo";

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
  // Undo makes every item unviewed again, so it is offered only where all of them were.
  const undoes = () => listFilter(props.kind).viewed === "false";
  const run = (opts: { until?: number; except?: number[] } = {}) =>
    mark({ ...opts, undo: undoes() });
  const markRest = () => {
    if (undoes()) return run();
    confirmAction({
      title: "Mark Rest Viewed",
      action: "Mark Viewed",
      body: "Every item left in this Review will be marked viewed and reviewed.",
      run,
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
                run({ until: shown.createdAt, except: [shown.id] });
              },
            },
          ]
        : []),
      {
        section: hasTop ? undefined : "Mark Older Viewed",
        label: "Older Than 1 Day",
        icon: <Icon of={Eye} />,
        onSelect: () => run({ until: Date.now() - DAY }),
      },
      {
        label: "Older Than 7 Days",
        icon: <Icon of={Eye} />,
        onSelect: () => run({ until: Date.now() - 7 * DAY }),
      },
      {
        label: "Older Than 30 Days",
        icon: <Icon of={Eye} />,
        onSelect: () => run({ until: Date.now() - 30 * DAY }),
      },
      {
        divider: true,
        label: "Mark All Viewed",
        icon: <Icon of={CheckCheck} />,
        onSelect: () => run(),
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
