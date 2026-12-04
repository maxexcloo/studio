import type { CSSProperties } from "react";
import { createPortal } from "react-dom";

import { Button } from "@/kit";

import styles from "./Radial.module.css";

export type RadialAction = { destructive?: boolean; id: string; label: string };

type RadialProps = {
  actions: RadialAction[];
  at: { x: number; y: number };
  onAction: (id: string) => void;
  onDismiss: () => void;
};

/** Actions fanned around the long-pressed point; any tap outside dismisses. */
export function Radial({ actions, at, onAction, onDismiss }: RadialProps) {
  const step = 360 / actions.length;
  return createPortal(
    <div className={styles.scrim} onPointerDown={onDismiss} role="presentation">
      <div
        aria-label="Item Actions"
        className={styles.ring}
        onPointerDown={(event) => event.stopPropagation()}
        role="group"
        style={{ "--x": `${at.x}px`, "--y": `${at.y}px` } as CSSProperties}
      >
        <span aria-hidden="true" className={styles.centre} />
        {actions.map((action, position) => (
          <span
            className={styles.slot}
            data-destructive={action.destructive || undefined}
            key={action.id}
            style={
              { "--angle": `${position * step - 90}deg`, "--order": position } as CSSProperties
            }
          >
            <Button
              onPress={() => {
                onDismiss();
                onAction(action.id);
              }}
              variant={action.destructive ? "danger" : "secondary"}
            >
              {action.label}
            </Button>
          </span>
        ))}
      </div>
    </div>,
    document.body,
  );
}
