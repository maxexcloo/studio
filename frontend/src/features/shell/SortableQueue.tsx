import { DragDropProvider } from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import type { ReactNode, Ref } from "react";

import { useMotionDuration } from "../../ui/Appearance";
import { feedbackAt } from "../../ui/SortableOrderedItems";
import type { QueueEntry } from "./queueModel";

export type QueueRowDrag = {
  elementRef: Ref<HTMLDivElement>;
  handleRef: Ref<HTMLButtonElement>;
  isDragging: boolean;
};
type Row = (entry: QueueEntry, drag?: QueueRowDrag) => ReactNode;

function SortableRow({
  entry,
  index,
  duration,
  row,
}: {
  entry: QueueEntry;
  index: number;
  duration: number;
  row: Row;
}) {
  const { ref, handleRef, isDragging } = useSortable({
    id: entry.id,
    index,
    transition: { duration },
  });
  return row(entry, { elementRef: ref, handleRef, isDragging });
}

/**
 * The queue's rows, its movable waiting ones dragged by their handles (pointer, touch or keyboard)
 * to a new place among each other. `onMove` receives the movable rows in their new order.
 */
export default function SortableQueue({
  entries,
  movable,
  row,
  onMove,
}: {
  entries: QueueEntry[];
  /** The rows that can move, in their current order. */
  movable: QueueEntry[];
  row: Row;
  onMove: (order: QueueEntry[]) => void;
}) {
  const duration = useMotionDuration();
  return (
    <DragDropProvider
      plugins={feedbackAt(duration)}
      onDragEnd={(event) => {
        if (event.canceled) return;
        const { source } = event.operation;
        if (!isSortable(source) || source.index === source.initialIndex) return;
        const order = movable.filter((_, index) => index !== source.initialIndex);
        order.splice(source.index, 0, movable[source.initialIndex]);
        onMove(order);
      }}
    >
      {entries.map((entry) => {
        const index = movable.indexOf(entry);
        return index === -1 ? (
          row(entry)
        ) : (
          <SortableRow key={entry.id} entry={entry} index={index} duration={duration} row={row} />
        );
      })}
    </DragDropProvider>
  );
}
