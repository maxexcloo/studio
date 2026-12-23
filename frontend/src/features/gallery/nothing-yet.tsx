import { useQuery } from "@tanstack/solid-query";

import { settingsQueries } from "../../data/core";
import { unanswered, useModels } from "../../queries/models";
import { isAdmin, useMe } from "../../queries/settings";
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
      ? address.isSuccess && address.data
        ? `Radiance isn't answering at ${String(address.data)}.`
        : "Radiance isn't answering."
      : models.isSuccess && !models.data?.length
        ? "Radiance has no models."
        : undefined;
  return <Empty>{gap() ?? `No ${props.label}`}</Empty>;
}
