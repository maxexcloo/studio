import { useState } from "react";

import { BottomBar, Button, IconButton, IconToggle, Menu, Surface, TopBar } from "@/kit";
import { CardView } from "@/plugins/dream/CardView";
import { useDream } from "@/plugins/dream/engine";
import { dreamMenu, runDreamMenu } from "@/plugins/dream/menu";
import { Notice } from "@/plugins/dream/Notice";
import { type SheetId, Sheets } from "@/plugins/dream/Sheets";

import styles from "./DreamSpace.module.css";

/**
 * Dream as its own space, right of Gallery: one full-screen card at a time. Throw a single right
 * to keep it or left to pass; pairs and sets take a tap.
 */
export default function DreamSpace() {
  const dream = useDream({ announce: true, buffer: 3 });
  const [sheet, setSheet] = useState<SheetId>();
  const card = dream.stream.find((candidate) => !dream.verdicts[candidate.id]);

  return (
    <Surface
      bottom={
        <BottomBar tone="media">
          <div className={styles.footer}>
            <button className={styles.status} onClick={() => setSheet("taste")} type="button">
              <strong>{dream.phase}</strong>
              <span>
                {dream.made} of {dream.limit} today · {dream.kept.length} kept
                {dream.making ? " · making the next one" : ""}
              </span>
            </button>
            <Button isDisabled={!dream.canUndo} onPress={() => dream.undo()} variant="plain">
              Undo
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
              <IconButton icon="more" label="Dream Menu" tone="media" />
            </Menu>
          }
          leading={
            <IconToggle
              icon="pause"
              isSelected={dream.state !== "paused"}
              label="Dreaming"
              onChange={(on) => (on ? dream.resume() : dream.pause())}
              selectedIcon="dream"
              tone="media"
            />
          }
          title="Dream"
          tone="media"
        />
      }
    >
      <div className={styles.stream}>
        {card ? (
          <div className={styles.card}>
            <CardView
              active
              card={card}
              key={card.id}
              onVerdict={(outcome) => dream.verdict(card, outcome)}
              swipeable
            />
          </div>
        ) : (
          <div className={styles.empty}>
            <Notice dream={dream} variant="page" />
          </div>
        )}
        {card && dream.state !== "dreaming" && (
          <div className={styles.notice}>
            <Notice dream={dream} variant="inline" />
          </div>
        )}
      </div>
      <Sheets dream={dream} onClose={() => setSheet(undefined)} open={sheet} />
    </Surface>
  );
}
