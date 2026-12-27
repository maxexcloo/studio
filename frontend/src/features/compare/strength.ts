import type { CompareComparison } from "../../api/types.gen";
import { useLoraTitles, useSaveStrength } from "../../queries/library";
import { isAdmin, useMe } from "../../queries/settings";
import { confirmAction } from "../../ui/dialogs";
import { toast } from "../../ui/toast";
import { strengthOf } from "./sides";

/** Saves a winning side's strength as its LoRA's default, for an administrator; nothing for any other side. */
export function useSaveDefault() {
  const me = useMe(),
    titleOf = useLoraTitles(),
    save = useSaveStrength();
  return (c: CompareComparison, mediaId = c.winnerId) => {
    const won = strengthOf(c, mediaId),
      title = won && titleOf(won.name);
    if (!won || !title || !isAdmin(me)) return undefined;
    return () =>
      confirmAction({
        title: "Save Default Strength",
        action: "Save",
        body: `${title} starts at ${won.strength} for everyone wherever it is added.`,
        run: () =>
          void save.mutate(won).then(
            () => toast.success(`${title} now starts at ${won.strength}`),
            () => {},
          ),
      });
  };
}
