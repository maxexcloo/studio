import { mutationOptions, useMutation } from "@tanstack/react-query";

import { api } from "./api/client.ts";
import { disablePush } from "./pwa/push.ts";

export function useSignOut() {
  return useMutation(
    mutationOptions({
      // The session cookie is HttpOnly, so only Studio can end it; Push removal is best effort.
      mutationFn: async () => {
        await disablePush().catch(() => {});
        await api.request("POST /api/auth/logout");
        location.assign("/?sign-in=signed-out");
      },
    }),
  );
}
