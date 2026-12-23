import { useQuery } from "@tanstack/solid-query";

import { settingsQueries } from "../../data/core";
import { unanswered, useModels } from "../../queries/models";
import { isAdmin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";

/** An empty gallery with nothing narrowing it: Radiance's gap when that is why, otherwise the page's one line. */
export function NothingYet(props: { label: string }) {
  const models = useModels(),
    me = useMe();
  // Only an administrator may read the address Radiance is configured at.
  const address = useQuery(() => ({
    ...settingsQueries.configuration(),
    enabled: isAdmin(me) && unanswered(models),
    select: (list) => list?.find((s) => s.key === "radiance.url")?.value,
  }));
  const gap = () =>
    unanswered(models)
      ? {
          message:
            address.isSuccess && address.data
              ? `Radiance isn't answering at ${String(address.data)}.`
              : "Radiance isn't answering.",
          to: "/settings/workers",
          label: "Open Workers",
        }
      : models.isSuccess && !models.data?.length
        ? { message: "Radiance has no models.", to: "/library/files", label: "Open Files" }
        : undefined;
  return (
    <Empty
      action={
        gap() &&
        isAdmin(me) && (
          <Button as="a" href={gap()!.to} variant="secondary">
            {gap()!.label}
          </Button>
        )
      }
    >
      {gap()?.message ?? `No ${props.label}`}
    </Empty>
  );
}
