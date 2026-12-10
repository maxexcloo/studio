import { Anchor } from "@mantine/core";
import { Link, useLocation } from "react-router";
import type { StoreMedia } from "studio-web/types";

import type { CompareState } from "./CompareHeader";

/**
 * Details' Open Comparison for a compared result: the comparison that made it, else the newest
 * holding it. Its page's Back returns to the result.
 */
export function ComparisonLink({ item }: { item: StoreMedia }) {
  const { pathname } = useLocation();
  const own = item.origin === "compare" ? Number(item.originRef) || undefined : undefined;
  const id = own ?? item.comparisonId;
  const to = `/compare/${id}`;
  if (!id || pathname === to) return null;
  return (
    <Anchor
      component={Link}
      to={to}
      state={{ fromResult: pathname } satisfies CompareState}
      size="sm"
    >
      Open Comparison
    </Anchor>
  );
}
