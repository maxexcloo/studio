import { useNavigate } from "@solidjs/router";
import { Lightbulb } from "lucide";
import { Show } from "solid-js";

import { Button, CountBadge } from "../../ui/buttons/button";
import { Icon } from "../../ui/marks/icon";

/** Opens Suggestions from where some of them belong, with how many of those wait. */
export function SuggestionsButton(props: { count: number }) {
  const navigate = useNavigate();
  return (
    <Button
      variant="ghost"
      label="Suggestions"
      title={props.count ? `Suggestions · ${props.count}` : undefined}
      onClick={() => navigate("/dream-settings/suggestions")}
    >
      <Icon of={Lightbulb} />
      <Show when={props.count}>{(n) => <CountBadge count={n()} />}</Show>
    </Button>
  );
}
