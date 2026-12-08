import { Button } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { queries, settingsQueries } from "studio-web";

import { EmptyState } from "../../ui/EmptyState";
import { useIsAdmin } from "../auth/AccountGate";

/**
 * What an empty gallery says when Radiance is why: it isn't answering, or serves no models, with
 * the administrator's way to fix it. Undefined while Radiance is fine or still loading.
 */
function useRadianceGap(): { message: string; action?: ReactNode } | undefined {
  const admin = useIsAdmin();
  const location = useLocation();
  const models = useQuery(queries.models());
  const address = useQuery({
    ...settingsQueries.configuration(),
    enabled: admin && models.isError,
  }).data?.find((setting) => setting.key === "radiance.url")?.value;
  const link = (to: string, label: string) =>
    admin ? (
      <Button component={Link} to={to} state={{ backgroundLocation: location }} variant="default">
        {label}
      </Button>
    ) : (
      <Button disabled variant="default">
        {label}
      </Button>
    );
  if (models.isError)
    return {
      message: address ? `Radiance isn't answering at ${address}.` : "Radiance isn't answering.",
      action: link("/settings#configuration", "Open Configuration"),
    };
  if (models.data && !models.data.data?.length)
    return {
      message: "Radiance serves no models.",
      action: link("/library#files", "Open Files"),
    };
}

/** The gallery's empty state: Clear Filters when filters hide everything, else Radiance's gap. */
export function GalleryEmpty({
  children,
  bare,
  onClear,
}: {
  children: string;
  /** Nothing narrows the list, so an empty gallery may be Radiance's doing. */
  bare: boolean;
  /** Clears the filters when they hide everything; unset when none do. */
  onClear?: () => void;
}) {
  const gap = useRadianceGap();
  return (
    <EmptyState
      fill
      action={
        onClear ? (
          <Button variant="default" onClick={onClear}>
            Clear Filters
          </Button>
        ) : (
          bare && gap?.action
        )
      }
    >
      {(bare && gap?.message) || children}
    </EmptyState>
  );
}
