import { useState } from "react";

import { ACTIONS, actionProps, BottomBar, Button, IconButton, Menu, Surface, TopBar } from "@/kit";

import { CardView } from "./CardView";
import { useDream } from "./engine";
import { dreamMenu, runDreamMenu } from "./menu";
import { Notice, RunButton, StateAction, summary } from "./Notice";
import { type SheetId, Sheets } from "./Sheets";

import styles from "./DreamSpace.module.css";

/**
 * Dream as its own space, right of Gallery: one full-screen card at a time, thrown up to keep
 * or down to pass. What Dream is doing, and the one thing to do about it, sit in the bottom bar
 * clear of the card.
 */
export default function DreamSpace() {
  const dream = useDream({ buffer: 3 });
  const [sheet, setSheet] = useState<SheetId>();
  const card = dream.stream.find((candidate) => !dream.verdicts[candidate.id]);

  return (
    <Surface
      bottom={
        <BottomBar tone="media">
          <div className={styles.footer}>
            <button className={styles.status} onClick={() => setSheet("taste")} type="button">
              <strong>{summary(dream)}</strong>
              <span>
                {dream.made} of {dream.limit} today · {dream.kept.length} kept
                {dream.making ? " · making the next one" : ""}
              </span>
            </button>
            {card && <StateAction dream={dream} />}
            <Button
              icon={ACTIONS.undo.icon}
              isDisabled={!dream.canUndo}
              onPress={() => dream.undo()}
              variant="plain"
            >
              {ACTIONS.undo.label}
            </Button>
          </div>
        </BottomBar>
      }
      edgeToEdge
      label="Dream"
      top={
        <TopBar
          actions={
            <Menu actions={dreamMenu} onAction={(id) => runDreamMenu(id, dream, setSheet)}>
              <IconButton {...actionProps("more")} tone="media" />
            </Menu>
          }
          leading={<RunButton dream={dream} tone="media" />}
          title="Dream"
          tone="media"
        />
      }
    >
      <div className={styles.page}>
        {card ? (
          <CardView
            active
            card={card}
            key={card.id}
            onVerdict={(outcome) => dream.verdict(card, outcome)}
            swipeable
          />
        ) : (
          <Notice dream={dream} />
        )}
      </div>
      <Sheets dream={dream} onClose={() => setSheet(undefined)} open={sheet} />
    </Surface>
  );
}
