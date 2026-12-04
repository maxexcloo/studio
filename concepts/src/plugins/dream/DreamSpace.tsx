import { useState } from "react";

import { Button, Grid, Stack, State, Surface, TopBar } from "@/kit";
import { catalogue } from "@/media/catalogue";

/** Placeholder space: an automatic feed that learns taste, shown as a single column. */
export default function DreamSpace() {
  const [paused, setPaused] = useState(true);
  return (
    <Surface label="Dream" top={<TopBar title="Dream" />}>
      <Stack gap={2} measure padding={2}>
        {paused && (
          <State
            action={
              <Button onPress={() => setPaused(false)} variant="primary">
                Resume
              </Button>
            }
            description="Dream makes new pieces from what you keep. Paused until you resume it."
            kind="paused"
            title="Dream Is Paused"
            variant="inline"
          />
        )}
        <Grid items={catalogue.toReversed()} label="Dream Feed" minColumnWidth={420} />
      </Stack>
    </Surface>
  );
}
