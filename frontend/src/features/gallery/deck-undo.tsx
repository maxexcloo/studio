import { Undo2 } from "lucide";
import { createSignal } from "solid-js";

import { SHORTCUTS } from "../../lib/shortcuts";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import type { Page } from "../shell/pages";

/** What takes back each gallery's last Review verdict, while there is one. */
export const [reviewUndo, setReviewUndo] = createSignal<Partial<Record<Page, () => void>>>({});

/** Dream's and Review's Undo, in the toolbar after what the deck shows; greyed with nothing to undo. */
export const DeckUndo = (props: { run?: () => void }) => (
  <Button
    variant="ghost"
    label="Undo"
    keys={SHORTCUTS.Deck.undo.keys}
    disabled={!props.run}
    onClick={() => props.run?.()}
  >
    <Icon of={Undo2} />
  </Button>
);
