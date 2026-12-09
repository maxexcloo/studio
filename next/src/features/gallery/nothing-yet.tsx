import { useNavigate } from "@solidjs/router";

import { useModels } from "../../queries/models";
import { isAdmin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";

/** An empty gallery with nothing narrowing it: Radiance's gap when that is why, otherwise a prompt to write one. */
export function NothingYet(props: { noun: string }) {
  const navigate = useNavigate();
  const models = useModels(),
    me = useMe();
  const gap = () =>
    models.isError
      ? {
          message: "Radiance isn't answering.",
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
      {gap()?.message ?? `No ${props.noun} yet. Write a prompt below to make one.`}
    </Empty>
  );
}
