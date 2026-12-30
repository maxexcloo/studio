import { useNavigate } from "@solidjs/router";

import { setHandover } from "../../../app/openers/handover";

/** Opens a chat at its address, dropping any draft handed over for a new one. */
export function useOpenChat() {
  const navigate = useNavigate();
  return (id: string) => {
    setHandover(undefined);
    navigate(`/chat/${id}`, {
      scroll: false,
      state: location.pathname === "/chat" ? { fromChats: true } : undefined,
    });
  };
}
