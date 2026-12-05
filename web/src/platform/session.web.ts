// Web sign-in is a full-page OpenID Connect redirect that ends with Studio's session cookie.
import { mutationOptions, useMutation } from "@tanstack/react-query";

import { api } from "../api/client.ts";

export function useSignIn() {
  return useMutation(
    mutationOptions({ mutationFn: async () => location.assign("/api/auth/login") }),
  );
}

export function useSignOut() {
  return useMutation(
    mutationOptions({
      mutationFn: async () => {
        await api.request("POST /api/auth/logout");
        location.assign("/");
      },
    }),
  );
}
