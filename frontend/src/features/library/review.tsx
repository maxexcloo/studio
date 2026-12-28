import { useNavigate } from "@solidjs/router";
import { createEffect, Show, untrack } from "solid-js";

import type { LibraryEntry } from "../../api/types.gen";
import { shortDate } from "../../lib/format";
import { useMarkReviewed } from "../../queries/library";
import { isAdmin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import type { FilterFacet } from "../../ui/filter-facets";
import { BulkButton } from "./selection";

/** What no administrator has reviewed yet: a record, or a LoRA's file still without one. */
export const unreviewed = (e?: Pick<LibraryEntry, "installed" | "reviewed" | "version">) =>
  !!e && !e.reviewed && (e.version > 0 || !!e.installed);

/** A reviewed record a version was saved to since without review: a new file, or Chat's change. */
export const changed = (e?: Pick<LibraryEntry, "reviewed">) => !!e?.reviewed?.changed;

/** A record waiting for an administrator to read it: never reviewed, or changed since. */
export const waiting = (e?: Pick<LibraryEntry, "installed" | "reviewed" | "version">) =>
  unreviewed(e) || changed(e);

/** The mark on a waiting record's row. */
export const reviewMark = (e?: Pick<LibraryEntry, "installed" | "reviewed" | "version">) =>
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
  const waits = () => props.records.filter((e) => waiting(e) && e!.version > 0) as LibraryEntry[];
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

/** Opens the Library on a section's records no one has reviewed. */
const useOpenUnreviewed = (section: "loras" | "models") => {
  const navigate = useNavigate();
  return () => navigate(`/administration/${section}?reviewed=no`);
};

/** At a chooser's foot, for administrators: how many it leaves out unreviewed, opening the Library on them. */
export function NotReviewed(props: { count: number; section: "loras" | "models" }) {
  const me = useMe();
  const show = useOpenUnreviewed(untrack(() => props.section));
  return (
    <Show when={isAdmin(me) && props.count}>
      <Button variant="ghost" size="sm" class="self-start" onClick={show}>
        {props.count} Not Reviewed
      </Button>
    </Show>
  );
}

/** Beside a chooser's Not Reviewed heading, for administrators: the way to the Library's. */
export function CheckInLibrary(props: { section: "loras" | "models" }) {
  const me = useMe();
  const show = useOpenUnreviewed(untrack(() => props.section));
  return (
    <Show when={isAdmin(me)}>
      <Button variant="ghost" size="sm" onClick={show}>
        Show in Library
      </Button>
    </Show>
  );
}
