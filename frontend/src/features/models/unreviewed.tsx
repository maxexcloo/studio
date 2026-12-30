import { useNavigate } from "@solidjs/router";
import { Show, untrack } from "solid-js";

import { isAdmin, useMe } from "../../queries/account/settings";
import { Button } from "../../ui/buttons/button";

/** Opens the Library on a section's records no one has reviewed. */
const useOpenUnreviewed = (section: "loras" | "models") => {
  const navigate = useNavigate();
  return () => navigate(`/administration/${section}?reviewed=no`);
};

/** At a chooser's foot, for administrators: how many it leaves out unreviewed, opening the Library on them. */
export function NotReviewed(props: { count: number; section: "loras" | "models" }) {
  const me = useMe();
  const show = useOpenUnreviewed(untrack(() => props.section));
  return (
    <Show when={isAdmin(me) && props.count}>
      <Button variant="ghost" size="sm" class="self-start" onClick={show}>
        {props.count} Not Reviewed
      </Button>
    </Show>
  );
}

/** Beside a chooser's Not Reviewed heading, for administrators: the way to the Library's. */
export function CheckInLibrary(props: { section: "loras" | "models" }) {
  const me = useMe();
  const show = useOpenUnreviewed(untrack(() => props.section));
  return (
    <Show when={isAdmin(me)}>
      <Button variant="ghost" size="sm" onClick={show}>
        Show in Library
      </Button>
    </Show>
  );
}
