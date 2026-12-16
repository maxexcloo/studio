import { useLocation, useNavigate } from "@solidjs/router";
import { createEffect } from "solid-js";

import { fetchItem } from "../../queries/media";
import { toast } from "../../ui/toast";
import { addItemReference } from "./draft";

/** A picture shared to the installed app arrives as `?shared=<id>`, or `?shareFailed=1`: it becomes a reference. */
export function useSharedImage() {
  const location = useLocation();
  const navigate = useNavigate();
  createEffect(
    () => [location.query.shared, location.query.shareFailed] as const,
    ([shared, failed]) => {
      if (!shared && !failed) return;
      navigate("/create", { replace: true });
      if (failed) return void toast.error("The shared picture could not be added.");
      void fetchItem(Number(shared))
        .then(addItemReference)
        .catch(() => toast.error("The shared picture could not be added."));
    },
  );
}
