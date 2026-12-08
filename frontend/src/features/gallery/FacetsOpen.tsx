import { type ReactNode, useEffect } from "react";

/** Reads the facet counts while the Filter popup shows its panel. */
export function FacetsOpen({
  onOpen,
  children,
}: {
  onOpen: (open: boolean) => void;
  children: ReactNode;
}) {
  useEffect(() => onOpen(true), [onOpen]);
  useEffect(() => () => onOpen(false), [onOpen]);
  return children;
}
