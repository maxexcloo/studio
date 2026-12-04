import { useState } from "react";

import { Composer } from "@/core";
import { BottomBar, Button, Stage, Surface, TopBar } from "@/kit";
import { catalogue } from "@/media/catalogue";

/** Placeholder space: the current creation, stepping vertically through its iterations. */
export default function ImagineSpace() {
  const [index, setIndex] = useState(0);
  const [pending, setPending] = useState(false);
  const item = catalogue[index];

  const generate = () => {
    setPending(true);
    window.setTimeout(() => setPending(false), 1200);
  };

  return (
    <Surface
      bottom={
        <BottomBar tone="media">
          <Composer
            label="Prompt"
            onSubmit={generate}
            options={
              <>
                <Button>Image</Button>
                <Button>Square</Button>
                <Button>4 Variations</Button>
              </>
            }
            pending={pending}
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
