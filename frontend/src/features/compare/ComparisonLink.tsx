import { Anchor } from "@mantine/core";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link, useLocation } from "react-router";
import { compareQueries } from "studio-web/compare";
import type { StoreMedia } from "studio-web/types";

import { usePlugin } from "../auth/AccountGate";
import type { CompareState } from "./CompareHeader";

/**
 * Details' Open Comparison for a compared result: the comparison that made it, else the newest
 * holding it. Its page's Back returns to the result.
 */
export function ComparisonLink({ item }: { item: StoreMedia }) {
  const { pathname } = useLocation();
  const own = item.origin === "compare" ? Number(item.originRef) || undefined : undefined;
  const found = useInfiniteQuery({
    ...compareQueries.list({ media: String(item.id) }),
    enabled: usePlugin("compare") && !own && Boolean(item.compared),
  });
  const id = own ?? found.data?.pages[0]?.comparisons?.[0]?.id;
  const to = `/compare/${id}`;
  if (!id || !item.compared || pathname === to) return null;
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
