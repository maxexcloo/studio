import { useNavigate } from "@solidjs/router";
import { useQuery } from "@tanstack/solid-query";

import { settingsQueries } from "../../data/core";
import { useModels } from "../../queries/models";
import { isAdmin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";

/** An empty gallery with nothing narrowing it: Radiance's gap when that is why, otherwise a prompt to write one. */
export function NothingYet(props: { noun: string }) {
  const navigate = useNavigate();
  const models = useModels(),
    me = useMe();
  // Only an administrator may read the address Radiance is configured at.
  const address = useQuery(() => ({
    ...settingsQueries.configuration(),
    enabled: isAdmin(me) && models.isError,
    select: (list) => list?.find((s) => s.key === "radiance.url")?.value,
  }));
  const gap = () =>
    models.isError
      ? {
          message:
            address.isSuccess && address.data
              ? `Radiance isn't answering at ${String(address.data)}.`
              : "Radiance isn't answering.",
          to: "/settings/configuration",
          label: "Open Configuration",
        }
      : models.isSuccess && !models.data?.length
        ? { message: "Radiance serves no models.", to: "/library/files", label: "Open Files" }
        : undefined;
  return (
    <Empty
      action={
        gap() && (
          <Button variant="secondary" disabled={!isAdmin(me)} onClick={() => navigate(gap()!.to)}>
            {gap()!.label}
          </Button>
        )
      }
    >
      {gap()?.message ??
        // Studio makes no audio yet, and imports list under Uploads.
        (props.noun === "audio"
          ? "No audio yet. Imported audio shows under Uploads."
          : `No ${props.noun} yet. Write a prompt below to make one.`)}
    </Empty>
  );
}
