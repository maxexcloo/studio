import { queries } from "../../../data/cache/queries";
import { useObserved } from "../../../queries/client/observed";
import { cachedMedia } from "../../../queries/media/media";

/**
 * An item for one of many rows on a page, such as a chat's results: `useItem`'s read as plain signals,
 * which costs a row far less to make than Solid Query's hook. Its `data` never suspends.
 */
export const useShownItem = (id: () => number, enabled: () => boolean) =>
  useObserved(() => ({
    ...queries.item(id()),
    enabled: enabled(),
    initialData: () => cachedMedia(id()),
  }));
