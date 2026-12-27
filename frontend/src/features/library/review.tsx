import { useNavigate } from "@solidjs/router";
import { createEffect, Show, untrack } from "solid-js";

import type { LibraryEntry } from "../../api/types.gen";
import { shortDate } from "../../lib/format";
import { useMarkReviewed } from "../../queries/library";
import { isAdmin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import type { FilterFacet } from "../../ui/filter-facets";
import { BulkButton } from "./selection";

/** A record no administrator has reviewed yet; what has no record has nothing to review. */
export const unreviewed = (e?: Pick<LibraryEntry, "version" | "reviewed">) =>
  !!e?.version && !e.reviewed;

/** A reviewed record a version was saved to since without review: a new file, or Chat's change. */
export const changed = (e?: Pick<LibraryEntry, "reviewed">) => !!e?.reviewed?.changed;

/** A record waiting for an administrator to read it: never reviewed, or changed since. */
export const waiting = (e?: Pick<LibraryEntry, "version" | "reviewed">) =>
  unreviewed(e) || changed(e);

/** The mark on a waiting record's row. */
export const reviewMark = (e?: Pick<LibraryEntry, "version" | "reviewed">) =>
  unreviewed(e) ? "Not Reviewed" : changed(e) ? "Changed" : "";

/** Who reviewed a record and when, for its editor. */
export const reviewedLine = (e: Pick<LibraryEntry, "reviewed">) =>
  e.reviewed
    ? `Reviewed${e.reviewed.by ? ` by ${e.reviewed.by}` : ""} ${shortDate(new Date(e.reviewed.at))}${e.reviewed.changed ? ", changed since" : ""}.`
    : "Not reviewed yet.";

/** Whether a record passes the Reviewed filter's choice. */
export const reviewMatches = (e: LibraryEntry | undefined, value: string) =>
  !value || (value === "changed" ? changed(e) : value === "no" ? unreviewed(e) : !waiting(e));

/** The Reviewed filter, for administrators, showing only states present in the list. */
export const reviewFacet = (
  records: (LibraryEntry | undefined)[],
  value: string,
  onChange: (value: string) => void,
): FilterFacet | undefined => {
  const reviewedCount = records.filter((e) => !waiting(e)).length;
  const changedCount = records.filter(changed).length;
  const unreviewedCount = records.filter(unreviewed).length;
  const options = [
    ...(reviewedCount > 0 || value === "yes" ? [{ value: "yes", label: "Reviewed" }] : []),
    ...(changedCount > 0 || value === "changed"
      ? [{ value: "changed", label: `${changedCount} Changed` }]
      : []),
    ...(unreviewedCount > 0 || value === "no"
      ? [{ value: "no", label: `${unreviewedCount} Not Reviewed` }]
      : []),
  ];
  if (options.length <= 1 && !value) return undefined;
  return { title: "Reviewed", value, options, onChange };
};

/** Filters a list already showing as a chooser's Not Reviewed asks, each time its address changes. */
export function useReviewedLink(asked: () => string | undefined, apply: (value: string) => void) {
  let was = untrack(asked);
  createEffect(asked, (now) => {
    if (now === was) return;
    was = now;
    if (now) apply(now);
  });
}

/** Mark Reviewed for a selection, while any of it waits. */
export function MarkReviewed(props: {
  records: (LibraryEntry | undefined)[];
  onDone?: () => void;
}) {
  const mark = useMarkReviewed();
  const waits = () => props.records.filter(waiting) as LibraryEntry[];
  return (
    <Show when={waits().length}>
      <BulkButton
        onClick={() => {
          for (const r of waits()) void mark.mutate(r).catch(() => {});
          props.onDone?.();
        }}
      >
        Mark Reviewed
      </BulkButton>
    </Show>
  );
}

/** At a chooser's foot, for administrators: how many it leaves out unreviewed, opening the Library on them. */
export function NotReviewed(props: { count: number; section: "loras" | "models" }) {
  const me = useMe();
  const navigate = useNavigate();
  return (
    <Show when={isAdmin(me) && props.count}>
      <Button
        variant="ghost"
        size="sm"
        class="self-start"
        onClick={() => navigate(`/administration/${props.section}?reviewed=no`)}
      >
        {props.count} Not Reviewed
      </Button>
    </Show>
  );
}
