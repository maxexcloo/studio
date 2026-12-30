import type { DreamCard } from "../../../api/types.gen";
import { mediaOf } from "../../../queries/dream";
import { useEdited } from "../../../queries/media";

/**
 * Whether an edit is making a new version of one of a card's results, which its verdict waits for.
 * What else is made from a card, as Report's Fix & Run Again does, leaves it to be judged at once.
 */
export function useMaking() {
  const edited = useEdited();
  return (card?: DreamCard) => !!card && mediaOf(card).some(edited);
}
