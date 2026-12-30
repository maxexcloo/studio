import { useQuery } from "@tanstack/solid-query";

import { settingsQueries } from "../../../data/cache/settings";
import { isAdmin, useMe } from "../../../queries/account/settings";
import { unanswered, useModels } from "../../../queries/models/models";
import { Button } from "../../../ui/buttons/button";
import { Empty } from "../../../ui/marks/empty";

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
  // What serves the models, and where, is an administrator's to know.
  const gap = () =>
    !isAdmin(me)
      ? unanswered(models) || (models.isSuccess && !models.data?.length)
        ? "Nothing can be made right now."
        : undefined
      : unanswered(models)
        ? address.isSuccess && address.data
          ? `Radiance isn't answering at ${String(address.data)}.`
          : "Radiance isn't answering."
        : models.isSuccess && !models.data?.length
          ? "Radiance has no models."
          : undefined;
  return (
    <Empty
      action={
        isAdmin(me) && unanswered(models) ? (
          <Button as="a" variant="secondary" href="/setup/radiance">
            Connect Radiance
          </Button>
        ) : undefined
      }
    >
      {gap() ?? `No ${props.label}`}
    </Empty>
  );
}
