import {
  Cell,
  Column,
  Row,
  type SortDescriptor,
  Table as AriaTable,
  TableBody,
  TableHeader,
} from "react-aria-components";

import styles from "./Table.module.css";

export type TableColumn<T> = {
  align?: "end" | "start";
  id: keyof T & string;
  isRowHeader?: boolean;
  label: string;
};

type TableProps<T extends { id: string }> = {
  columns: TableColumn<T>[];
  label: string;
  onRowAction?: (id: string) => void;
  onSortChange?: (descriptor: SortDescriptor) => void;
  rows: T[];
  sortDescriptor?: SortDescriptor;
};

/** A data table; wide tables scroll horizontally inside their own container. */
export function Table<T extends { id: string }>({
  columns,
  label,
  onRowAction,
  onSortChange,
  rows,
  sortDescriptor,
}: TableProps<T>) {
  return (
    <div className={styles.frame}>
      <AriaTable
        aria-label={label}
        className={styles.table}
        onRowAction={onRowAction && ((key) => onRowAction(String(key)))}
        onSortChange={onSortChange}
        sortDescriptor={sortDescriptor}
      >
        <TableHeader>
          {columns.map((column) => (
            <Column
              allowsSorting={Boolean(onSortChange)}
              className={styles.column}
              data-align={column.align}
              id={column.id}
              isRowHeader={column.isRowHeader}
              key={column.id}
            >
              {({ sortDirection }) => (
                <span>
                  {column.label}
                  {sortDirection && (
                    <span aria-hidden="true">{sortDirection === "ascending" ? " ↑" : " ↓"}</span>
                  )}
                </span>
              )}
            </Column>
          ))}
        </TableHeader>
        <TableBody items={rows}>
          {(row) => (
            <Row className={styles.row} id={row.id}>
              {columns.map((column) => (
                <Cell className={styles.cell} data-align={column.align} key={column.id}>
                  {String(row[column.id])}
                </Cell>
              ))}
            </Row>
          )}
        </TableBody>
      </AriaTable>
    </div>
  );
}
