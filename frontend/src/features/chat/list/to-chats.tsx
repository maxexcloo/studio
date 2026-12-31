import { useNavigate } from "@solidjs/router";
import { ArrowLeft } from "lucide";

import { setHandover } from "../../../app/openers/handover";
import { leave } from "../../../lib/history/back";
import { Button } from "../../../ui/buttons/button";
import { Icon } from "../../../ui/marks/icon";

/** Goes back to the list from what is open, as its Back and a phone's left swipe do. */
export function useToChats() {
  const navigate = useNavigate();
  return () => {
    setHandover(undefined);
    leave(() => navigate("/chat", { replace: true, scroll: false }), "fromChats");
  };
}

/** Back to the list, by the page's name, from an open chat or session, where the list doesn't show beside it. */
export function ToChats() {
  const toChats = useToChats();
  return (
    <Button variant="ghost" class="-ml-3 shrink-0 lg:hidden" onClick={toChats}>
      <Icon of={ArrowLeft} />
      Chat
    </Button>
  );
}
