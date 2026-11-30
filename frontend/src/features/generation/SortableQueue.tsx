import { DragDropProvider } from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import type { ReactNode, Ref } from "react";

import { useMotionDuration } from "../../ui/Appearance";
import { feedbackAt } from "../../ui/SortableOrderedItems";
import type { QueueEntry } from "./Queue";

export type QueueRowDrag = {
  elementRef: Ref<HTMLDivElement>;
  handleRef: Ref<HTMLButtonElement>;
  isDragging: boolean;
};
type Row = (entry: QueueEntry, drag?: QueueRowDrag) => ReactNode;

function SortableRow({
  entry,
  group,
  index,
  duration,
  row,
}: {
  entry: QueueEntry;
  group: string;
  index: number;
  duration: number;
  row: Row;
}) {
  const { ref, handleRef, isDragging } = useSortable({
    id: entry.id,
    index,
    group,
    type: group,
    accept: group,
    transition: { duration },
  });
  return row(entry, { elementRef: ref, handleRef, isDragging });
}

/**
 * The queue's rows (a job, or a set's group), its waiting ones dragged by their handles (pointer,
 * touch or keyboard) to a new place among the waiting ones.
 */
export default function SortableQueue({
  entries,
  groups,
  groupByEntry,
  row,
  onMove,
}: {
  entries: QueueEntry[];
  groups: Map<string, QueueEntry[]>;
  groupByEntry: Map<QueueEntry, { group: string; index: number }>;
  row: Row;
  onMove: (entry: QueueEntry, destination: QueueEntry, after: boolean) => void;
}) {
  const duration = useMotionDuration();
  return (
    <DragDropProvider
      plugins={feedbackAt(duration)}
      onDragEnd={(event) => {
        if (event.canceled) return;
        const { source } = event.operation;
        if (
          !isSortable(source) ||
          typeof source.group !== "string" ||
          source.index === source.initialIndex
        )
          return;
        const members = groups.get(source.group);
        const entry = members?.[source.initialIndex];
        const destination = members?.[source.index];
        if (entry?.id === source.id && destination)
          onMove(entry, destination, source.index > source.initialIndex);
      }}
    >
      {entries.map((entry) => {
        const position = groupByEntry.get(entry);
        return !position || !groups.has(position.group) ? (
          row(entry)
        ) : (
          <SortableRow
            key={entry.id}
            entry={entry}
            group={position.group}
            index={position.index}
            duration={duration}
            row={row}
          />
        );
      })}
    </DragDropProvider>
  );
}
