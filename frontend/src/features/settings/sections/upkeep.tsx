import { Show } from "solid-js";

import type { GalleryStatus } from "../../../api/types.gen";
import { timeLabel } from "../../../lib/format";
import { useCatchUp, useUpkeep } from "../../../queries/admin";
import { Button } from "../../../ui/button";
import { Group } from "../../../ui/group";
import { Row } from "../../../ui/row";
import { Placed } from "./configuration";

/** What still waits: captions and vectors only count while their pass is on. */
const left = (u: GalleryStatus) =>
  Math.max(u.captionsOn ? u.captions : 0, u.vectorsOn ? u.vectors : 0) + u.failed;
const n = (v: number) => v.toLocaleString("en-AU");

/** Gallery Upkeep: the background captions and search vectors that keep search working, then the settings that pace them and the models they use. */
export default function Upkeep() {
  const upkeep = useUpkeep();
  const catchUp = useCatchUp();
  return (
    <>
      <Show when={upkeep.data}>
        {(u) => (
          <Group
            title="Background Work"
            hint={`Catch Up processes what's left now and retries failures.${
              u().nextRun ? ` Next run at ${timeLabel(Date.parse(u().nextRun!))}.` : ""
            }`}
            action={
              <Button
                size="sm"
                variant="secondary"
                disabled={catchUp.isPending || !left(u())}
                onClick={() => catchUp.mutate()}
              >
                Catch Up
              </Button>
            }
          >
            <Row
              label="Captions"
              hint={u().captionsOn ? "Results still waiting for a description." : "Off"}
            >
              <span class="text-sm text-muted tabular-nums">{n(u().captions)}</span>
            </Row>
            <Row
              label="Couldn't Describe"
              hint="Results a description failed for. Catch Up tries them again."
            >
              <span class="text-sm text-muted tabular-nums">{n(u().failed)}</span>
            </Row>
            <Row
              label="Search Vectors"
              hint={
                u().vectorsOn ? "Results still waiting to be searchable by description." : "Off"
              }
            >
              <span class="text-sm text-muted tabular-nums">{n(u().vectors)}</span>
            </Row>
          </Group>
        )}
      </Show>
      <Placed section="upkeep" titled />
    </>
  );
}
