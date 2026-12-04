import { Suspense, useState } from "react";

import { Button, FormGroup, FormRow, Sheet, Stack, State } from "@/kit";

import { renderContribution, useRegistry } from "./registry";

type SettingsSheetProps = { isOpen: boolean; onOpenChange: (open: boolean) => void };

/** Settings: every plugin's sections, one step away from any space. */
export function SettingsSheet({ isOpen, onOpenChange }: SettingsSheetProps) {
  const { settings } = useRegistry();
  const [open, setOpen] = useState<string>();
  const section = settings.find((candidate) => candidate.id === open);

  return (
    <Sheet
      isOpen={isOpen}
      onOpenChange={(next) => {
        if (!next) setOpen(undefined);
        onOpenChange(next);
      }}
      title={section?.title ?? "Settings"}
    >
      {section ? (
        <Stack gap={4}>
          <div>
            <Button icon="back" onPress={() => setOpen(undefined)} variant="plain">
              Settings
            </Button>
          </div>
          <Suspense
            fallback={<State description="Loading this section." kind="loading" title="Opening" />}
          >
            {renderContribution(section)}
          </Suspense>
        </Stack>
      ) : (
        <FormGroup>
          {settings.map((candidate) => (
            <FormRow
              key={candidate.id}
              label={candidate.title}
              onPress={() => setOpen(candidate.id)}
            />
          ))}
        </FormGroup>
      )}
    </Sheet>
  );
}
