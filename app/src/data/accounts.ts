// Each account's gallery size and recent usage, and the administrator's Delete Gallery and Reset
// Taste. Only the account editor uses these, so they load with it and not with Settings' pages.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "studio-web";

const owners = ["admin", "owners"];

/** Every account's gallery size and its last 30 days. */
export const useOwners = (enabled = true) =>
  useQuery({
    enabled,
    queryFn: ({ signal }) => api.request("GET /api/gallery/owners", { signal }),
    queryKey: owners,
  });

export function useAccountData() {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: owners });
  const deleteGallery = useMutation({
    mutationFn: (id: number) =>
      api.request("DELETE /api/admin/accounts/{id}/gallery", { params: { id: String(id) } }),
    onSettled: refresh,
  });
  const resetTaste = useMutation({
    mutationFn: (id: number) =>
      api.request("POST /api/plugins/taste/accounts/{id}/reset", { params: { id: String(id) } }),
  });
  return { deleteGallery, resetTaste };
}
