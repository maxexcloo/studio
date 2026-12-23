import { Show } from "solid-js";

import type { GalleryStatus } from "../../../api/types.gen";
import { timeLabel } from "../../../lib/format";
import { useCatchUp, useUpkeep } from "../../../queries/admin";
import { Button } from "../../../ui/button";
import { Group } from "../../../ui/group";
import { Row } from "../../../ui/row";
import { Placed } from "./configuration";
import Metadata from "./metadata";

/** What still waits: captions and vectors only count while their pass is on. */
const left = (u: GalleryStatus) =>
  Math.max(u.captionsOn ? u.captions : 0, u.vectorsOn ? u.vectors : 0) + u.failed;
const n = (v: number) => v.toLocaleString("en-AU");

/** Upkeep: the background captions and search vectors that keep search working, the settings that pace them, and metadata left naming what is gone. */
export default function Upkeep() {
  const upkeep = useUpkeep();
  const catchUp = useCatchUp();
  return (
    <>
      <Show when={upkeep.data}>
        {(u) => (
          <Group title="Background Work">
            <Show when={u().captions}>
              <Row
                label="Captions"
                hint={u().captionsOn ? "Results still waiting for a description." : "Off"}
              >
                <span class="text-sm text-muted tabular-nums">{n(u().captions)}</span>
              </Row>
            </Show>
            <Show when={u().failed}>
              <Row
                label="Couldn't Describe"
                hint="Results a description failed for. Catch Up tries them again."
              >
                <span class="text-sm text-muted tabular-nums">{n(u().failed)}</span>
              </Row>
            </Show>
            <Show when={u().vectors}>
              <Row
                label="Search Vectors"
                hint={
                  u().vectorsOn ? "Results still waiting to be searchable by description." : "Off"
                }
              >
                <span class="text-sm text-muted tabular-nums">{n(u().vectors)}</span>
              </Row>
            </Show>
            <Row
              label="Catch Up"
              hint={`Processes what's left now and retries failures.${
                u().nextRun ? ` Next run at ${timeLabel(Date.parse(u().nextRun!))}.` : ""
              }`}
            >
              <Button
                size="sm"
                variant="secondary"
                aria-label="Run Catch Up"
                pending={catchUp.isPending}
                disabled={!left(u())}
                onClick={() => catchUp.mutate()}
              >
                Run
              </Button>
            </Row>
          </Group>
        )}
      </Show>
      <Placed section="upkeep" titled />
      <Metadata />
    </>
  );
}
