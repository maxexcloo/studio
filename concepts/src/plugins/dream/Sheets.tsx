import { useState } from "react";

import { FormGroup, FormRow, Sheet, Stack, Switch } from "@/kit";

import { type Dream, WARM_UP } from "./engine";

export type SheetId = "settings" | "taste";

const LEARNT = [
  { detail: "Kept 9 of 11", label: "Warm, low sun" },
  { detail: "Kept 6 of 7", label: "Wide landscapes" },
  { detail: "Radiance XL won 5 of 6", label: "Prefers Radiance XL for detail" },
  { detail: "Passed 8 of 9", label: "Busy city scenes" },
];

type SheetsProps = {
  dream: Dream;
  onClose: () => void;
  open?: SheetId;
  /** The on switch's label and footer, where Dream lives inside another space. */
  toggle?: { footer: string; label: string };
};

/** Dream Settings and what Dream has learnt, one step away from the stream. */
export function Sheets({ dream, onClose, open, toggle }: SheetsProps) {
  const [videos, setVideos] = useState(true);
  const [images, setImages] = useState(true);
  const onOpenChange = (isOpen: boolean) => !isOpen && onClose();
  const running = dream.state !== "paused";

  return (
    <>
      <Sheet
        detents={[0.6, 1]}
        isOpen={open === "settings"}
        onOpenChange={onOpenChange}
        title="Dream Settings"
      >
        <Stack gap={6} padding={4}>
          <FormGroup
            footer={toggle?.footer ?? "Paused, Dream makes nothing and keeps what’s waiting."}
          >
            <Switch
              isSelected={running}
              label={toggle?.label ?? "Dreaming"}
              onChange={(on) => (on ? dream.resume() : dream.pause())}
            />
          </FormGroup>
          <FormGroup footer="Videos count as five pieces each." title="Makes">
            <Switch isSelected={images} label="Images" onChange={setImages} />
            <Switch isSelected={videos} label="Videos" onChange={setVideos} />
          </FormGroup>
          <FormGroup title="Daily Limit">
            <FormRow detail={`${dream.made} made today; resets at 4:00`} label="Pieces per Day">
              {dream.limit}
            </FormRow>
            <FormRow label="Raise by 20" onPress={dream.raiseLimit} />
          </FormGroup>
          <FormGroup
            footer="Balanced keeps most pieces close to what you keep and spends one in four on something new."
            title="Exploration"
          >
            <FormRow detail="Balanced" label="How Far to Wander" />
            <FormRow detail="Models chosen by Dream" label="Comparisons" />
          </FormGroup>
        </Stack>
      </Sheet>
      <Sheet
        detents={[0.6, 1]}
        isOpen={open === "taste"}
        onOpenChange={onOpenChange}
        title="Learnt From You"
      >
        <Stack gap={6} padding={4}>
          <FormGroup
            footer={
              dream.learnt < WARM_UP
                ? `Learning: ${WARM_UP - dream.learnt} more verdicts before Dream starts exploring.`
                : `${dream.phase}. Every verdict, winner and rating feeds this.`
            }
            title="Now"
          >
            <FormRow detail={`${dream.learnt} this session`} label="Verdicts" />
            <FormRow detail="Kept in Gallery" label={`${dream.kept.length} Kept`} />
          </FormGroup>
          <FormGroup footer="Tap a trait to see the pieces behind it." title="Taste">
            {LEARNT.map((trait) => (
              <FormRow
                detail={trait.detail}
                key={trait.label}
                label={trait.label}
                onPress={onClose}
              />
            ))}
          </FormGroup>
        </Stack>
      </Sheet>
    </>
  );
}
