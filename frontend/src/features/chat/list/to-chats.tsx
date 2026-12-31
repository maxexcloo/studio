import { useNavigate } from "@solidjs/router";
import { ArrowLeft } from "lucide";

import { setHandover } from "../../../app/openers/handover";
import { leave } from "../../../lib/history/back";
import { Button } from "../../../ui/buttons/button";
import { Icon } from "../../../ui/marks/icon";

/** Back to the list from an open chat, where the list doesn't show beside it. */
export function ToChats() {
  const navigate = useNavigate();
  return (
    <Button
      variant="ghost"
      class="-ml-3 shrink-0 lg:hidden"
      onClick={() => {
        setHandover(undefined);
        leave(() => navigate("/chat", { replace: true, scroll: false }), "fromChats");
      }}
    >
      <Icon of={ArrowLeft} />
      Chats
    </Button>
  );
}
