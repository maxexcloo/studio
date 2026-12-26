import { CheckCheck, Eye } from "lucide";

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
import { galleryPage, type Kind } from "./state";

const DAY = 86_400_000;

/**
 * Gallery Review's Mark Viewed menu: marks older items in the current Review filter (or all
 * matching items) as viewed and reviewed in one bulk request.
 */
export function ReviewMoreMenu(props: { kind: Kind; disabled?: boolean }) {
  const bulk = useBulk();
  const page = () => galleryPage(props.kind);
  const top = () => reviewTop()[page()];

  const run = (opts: { title: string; body: string; until?: number; except?: number[] }) => {
    confirmAction({
      title: opts.title,
      action: "Mark Viewed",
      body: opts.body,
      run: () => {
        const filter = { ...listFilter(props.kind) };
        if (opts.until !== undefined) {
          const existing = filter.until && /^\d+$/.test(filter.until) ? Number(filter.until) : NaN;
          filter.until = String(
            Number.isFinite(existing) ? Math.min(existing, opts.until) : opts.until,
          );
        }
        const query = api.url("GET /api/media", { query: filter }).split("?")[1] ?? "";
        void bulk.mutate({ action: "viewed", query, except: opts.except }).then((results) => {
          const marked = new Set((results ?? []).filter((r) => !r.error).map((r) => r.id));
          if (!marked.size) {
            toast(opts.until !== undefined ? "No older items matched" : "No items matched");
            return;
          }
          reviewDrop()[page()]?.(marked);
          void queryClient.invalidateQueries({ queryKey: keys.pageCounts(props.kind) });
          void queryClient.invalidateQueries({ queryKey: keys.mediaLists });
          void queryClient.invalidateQueries({ queryKey: keys.timelines });
        }, noop);
      },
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
  );
}
