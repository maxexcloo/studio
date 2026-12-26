import { useNavigate } from "@solidjs/router";
import { createSignal, Show } from "solid-js";

import { api } from "../../../api/client";
import type { GalleryStatus } from "../../../api/types.gen";
import { timeLabel } from "../../../lib/format";
import { follow } from "../../../lib/link";
import { useCatchUp, useRestart, useUpkeep } from "../../../queries/admin";
import { Button } from "../../../ui/button";
import { Confirm } from "../../../ui/confirm";
import { Group } from "../../../ui/group";
import { Row } from "../../../ui/row";
import Metadata from "./metadata";
import { Placed } from "./plugins";

/** What still waits: captions and vectors only count while their pass is on. */
const left = (u: GalleryStatus) =>
  Math.max(u.captionsOn ? u.captions : 0, u.vectorsOn ? u.vectors : 0) + u.failed;
const n = (v: number) => v.toLocaleString("en-AU");

/** Upkeep: the background captions and search vectors that keep search working, the settings that pace them, metadata left naming what is gone, and the setup steps and Restart Studio. */
export default function Upkeep() {
  const navigate = useNavigate();
  const upkeep = useUpkeep();
  const catchUp = useCatchUp();
  const restart = useRestart();
  const [restarting, setRestarting] = createSignal(false);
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
              <Row label="Couldn't Describe" hint="Results a description failed for.">
                <span class="text-sm text-muted tabular-nums">{n(u().failed)}</span>
              </Row>
            </Show>
            <Show when={u().vectors || u().refusal}>
              <Row
                label="Embeddings"
                hint={
                  u().refusal
                    ? `${u().refusal}.`
                    : u().vectorsOn
                      ? "Results still waiting for an embedding."
                      : "Off"
                }
              >
                <span class="text-sm text-muted tabular-nums">{n(u().vectors)}</span>
              </Row>
            </Show>
            <Row
              label="Catch Up"
              hint={`Runs what's left now${
                u().nextRun ? `, before ${timeLabel(Date.parse(u().nextRun!))}` : ""
              }.`}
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
      <Placed
        section="upkeep"
        trail={{
          Server: () => (
            <>
              <Row
                label="Export Settings"
                hint="Downloads current settings as a YAML file, without secrets."
              >
                <Button
                  as="a"
                  size="sm"
                  variant="secondary"
                  href={api.url("GET /api/settings/export")}
                  download
                >
                  Export
                </Button>
              </Row>
              <Row label="Restart Studio" hint="Applies changed settings.">
                <Button
                  size="sm"
                  variant="secondary"
                  pending={restart.isPending}
                  onClick={() => setRestarting(true)}
                >
                  Restart
                </Button>
              </Row>
              <Row
                label="Set Up Studio"
                hint="Opens the setup steps again: account, Radiance, models and plugins."
              >
                <Button
                  as="a"
                  size="sm"
                  variant="secondary"
                  href="/setup"
                  onClick={(e: MouseEvent) => follow(e, () => navigate("/setup"))}
                >
                  Open
                </Button>
              </Row>
            </>
          ),
        }}
      />
      <Metadata />
      <Confirm
        open={restarting()}
        onOpenChange={setRestarting}
        title="Restart Studio"
        action="Restart"
        onConfirm={() => restart.mutate()}
      >
        Studio is back in a few seconds with the changed settings. Unfinished work then resumes.
      </Confirm>
    </>
  );
}
