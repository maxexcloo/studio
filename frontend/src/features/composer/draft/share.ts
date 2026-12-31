import { useLocation, useNavigate } from "@solidjs/router";
import { createEffect } from "solid-js";

import { fetchItem } from "../../../queries/media/media";
import { toast } from "../../../ui/notices/toast";
import { addItemReference, composer } from "./draft";

/** A picture shared to the installed app arrives as `?shared=<id>`, or `?shareFailed=<why>`: it becomes a reference. */
export function useSharedImage() {
  const location = useLocation();
  const navigate = useNavigate();
  createEffect(
    () => [location.query.shared, location.query.shareFailed] as const,
    ([shared, failed]) => {
      if (!shared && !failed) return;
      navigate("/create", { replace: true });
      const fail = (why: string) => toast.error(`Couldn't add the shared picture: ${why}`);
      if (failed) return void fail(String(failed));
      const { kind } = composer;
      void fetchItem(Number(shared))
        .then((m) => addItemReference(m, undefined, kind))
        .catch((e: Error) => fail(e.message));
    },
  );
}
