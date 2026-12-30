// The downloads Activity lists beside its jobs, and stopping one.
import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../api/client";
import { libraryQueries } from "../../data/library/library";
import { libraryKeys } from "../../data/library/library-keys";
import { isAdmin, useDeployment, useMe } from "../../queries/account/settings";
import { queryClient, ready } from "../../queries/client/client";
import { gated } from "../../queries/client/gate";

/** Only the downloads in flight, which Activity shows, without the files listing's matching. Administrators with studio-agent only. */
export const useDownloads = () => {
  const me = useMe();
  const deployment = useDeployment();
  return useQuery(() =>
    gated(libraryQueries.downloads(), isAdmin(me) && !!ready(deployment)?.agent, null),
  );
};

/** Stops a running download, keeping its partial file; on a stopped, failed or finished one, discards or clears it. */
export const useStopDownload = () =>
  useMutation(() => ({
    mutationFn: (id: string) =>
      api.request("DELETE /api/library/downloads/{id}", { params: { id } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: libraryKeys.files }),
  }));
