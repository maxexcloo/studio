import { useQuery } from "@tanstack/solid-query";

import { api, StudioError } from "../../../api/client";
import type { ChatRead } from "../../../api/types.gen";
import { hasPlugin, patchCached, useMe } from "../../../queries/account/settings";
import { queryClient, shared } from "../../../queries/client/client";
import { chatKeys, chatQueries, type Reads } from "../conversation/cache";
import { sent } from "../conversation/sending";

/** How far each chat was read on any of the account's devices; none for an account without Chat. */
export const useReads = shared(() => {
  const me = useMe();
  return useQuery(
    () => ({ ...chatQueries.reads(), enabled: !me.isSuccess || hasPlugin(me, "chat") }),
    () => queryClient,
  );
});
/**
 * Saves how far a chat was read, which every list shows at once. A plain change to the cache rather
 * than `useMutation`: it is saved from an effect as a chat is left, where the transaction Solid Query
 * opens would hold everything that leaving wrote, text just typed included, until Studio answers.
 */
export const saveRead = (id: string, read: ChatRead) => {
  const { rollBack } = patchCached<Reads>(chatKeys.reads, (reads) => ({ ...reads, [id]: read }));
  const save = queryClient.getMutationCache().build(queryClient, {
    mutationFn: async () => {
      // A chat just started has somewhere to keep it once Studio has made it.
      await sent(id);
      try {
        await api.request("PUT /api/plugins/chat/conversations/{id}/read", {
          params: { id },
          body: read,
          // The last is saved as the reader leaves.
          keepalive: true,
        });
      } catch (error) {
        // A deleted chat has nothing left to mark.
        if (!(error instanceof StudioError && error.status === 404)) throw error;
      }
    },
  });
  // The shared notice reports a failure.
  void save.execute(undefined).catch(rollBack);
};
