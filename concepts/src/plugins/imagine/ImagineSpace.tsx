import { useState } from "react";

import { Composer } from "@/core";
import { BottomBar, Button, Stage, Surface, TopBar } from "@/kit";
import { catalogue } from "@/media/catalogue";
import { submitJob, useJobs } from "@/media/jobs";

/** Placeholder space: the current creation, stepping vertically through its iterations. */
export default function ImagineSpace() {
  const [index, setIndex] = useState(0);
  const [sent, setSent] = useState<string>();
  const status = useJobs().find((job) => job.id === sent)?.status;
  const item = catalogue[index];

  return (
    <Surface
      bottom={
        <BottomBar tone="media">
          <Composer
            label="Prompt"
            onSubmit={(prompt) => setSent(submitJob(prompt))}
            options={
              <>
                <Button>Image</Button>
                <Button>Square</Button>
                <Button>4 Variations</Button>
              </>
            }
            pending={status !== undefined && status !== "done" && status !== "failed"}
            placeholder="Describe what to make"
          />
        </BottomBar>
      }
      edgeToEdge
      label="Imagine"
      top={<TopBar title={item?.title ?? "Imagine"} tone="media" />}
    >
      <Stage axis="y" index={index} items={catalogue} label="Iterations" onIndexChange={setIndex} />
    </Surface>
  );
}
