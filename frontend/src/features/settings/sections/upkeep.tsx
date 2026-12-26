import { useNavigate } from "@solidjs/router";
import { createSignal, Show } from "solid-js";

import { api } from "../../../api/client";
import type { GalleryStatus, UpdaterStatus } from "../../../api/types.gen";
import { timeLabel } from "../../../lib/format";
import { follow } from "../../../lib/link";
import {
  useApplyUpdate,
  useCatchUp,
  useCheckUpdate,
  useRestart,
  useUpdateStatus,
  useUpkeep,
} from "../../../queries/admin";
import { useDeployment } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { Confirm } from "../../../ui/confirm";
import { Group } from "../../../ui/group";
import { Row } from "../../../ui/row";
import { TextLink } from "../../../ui/text-link";
import Metadata from "./metadata";
import { Placed } from "./plugins";

/** What still waits: captions and vectors only count while their pass is on. */
const left = (u: GalleryStatus) =>
  Math.max(u.captionsOn ? u.captions : 0, u.vectorsOn ? u.vectors : 0) + u.failed;
const n = (v: number) => v.toLocaleString("en-AU");

const updateBusy = (s?: UpdaterStatus) =>
  s?.state === "checking" ||
  s?.state === "downloading" ||
  s?.state === "installing" ||
  s?.state === "restarting";

const updateHint = (s?: UpdaterStatus) => {
  if (!s) return "Checks GitHub Releases for a newer standalone binary.";
  switch (s.state) {
    case "checking":
      return "Checking GitHub Releases…";
    case "downloading":
      return "Downloading and verifying release…";
    case "installing":
      return "Verifying and replacing binary…";
    case "restarting":
      return "Restarting Studio with the new release…";
    case "error":
      return s.error ? (s.error.endsWith(".") ? s.error : `${s.error}.`) : "Update check failed.";
  }
  if (s.available && s.latest) return `Studio ${s.latest} is ready to install.`;
  if (s.dev)
    return s.latest
      ? `Running a development build · Latest release ${s.latest}.`
      : "Running a development build.";
  if (s.checkedAt) return `Up to date (${s.current}).`;
  return "Checks GitHub Releases for a newer standalone binary.";
};

/** Upkeep: the background captions and search vectors that keep search working, the settings that pace them, metadata left naming what is gone, and the setup steps and Restart Studio. */
export default function Upkeep() {
  const navigate = useNavigate();
  const deployment = useDeployment();
  const upkeep = useUpkeep();
  const catchUp = useCatchUp();
  const restart = useRestart();
  const updatesOn = () => !!deployment.data?.updates;
  const updateStatus = useUpdateStatus(updatesOn);
  const checkUpdate = useCheckUpdate();
  const applyUpdate = useApplyUpdate();
  const [restarting, setRestarting] = createSignal(false);
  const [updating, setUpdating] = createSignal(false);
  const trail = () => ({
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
    ...(updatesOn()
      ? {
          Updates: () => {
            const s = () => updateStatus.data;
            const busy = () => updateBusy(s()) || checkUpdate.isPending || applyUpdate.isPending;
            return (
              <>
                <Row label="Check for Updates" hint={updateHint(s())}>
                  <Button
                    size="sm"
                    variant="secondary"
                    aria-label="Check for Updates"
                    pending={checkUpdate.isPending || s()?.state === "checking"}
                    disabled={busy()}
                    onClick={() => checkUpdate.mutate()}
                  >
                    Check
                  </Button>
                </Row>
                <Show when={s()?.available && !s()?.dev}>
                  <Row
                    label="Install Update"
                    hint={
                      <>
                        Installs Studio {s()!.latest} and restarts Studio.
                        <Show when={s()?.releaseUrl}>
                          {(url) => (
                            <>
                              {" "}
                              <TextLink href={url()} target="_blank" rel="noreferrer">
                                Release Notes
                              </TextLink>
                            </>
                          )}
                        </Show>
                      </>
                    }
                  >
                    <Button
                      size="sm"
                      variant="secondary"
                      aria-label="Install Update"
                      pending={
                        applyUpdate.isPending ||
                        s()?.state === "downloading" ||
                        s()?.state === "installing" ||
                        s()?.state === "restarting"
                      }
                      disabled={busy()}
                      onClick={() => setUpdating(true)}
                    >
                      Update
                    </Button>
                  </Row>
                </Show>
              </>
            );
          },
        }
      : {}),
  });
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
                    ? u().refusal!.endsWith(".")
                      ? u().refusal
                      : `${u().refusal}.`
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
      <Placed section="upkeep" trail={trail()} />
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
      <Confirm
        open={updating()}
        onOpenChange={setUpdating}
        title="Update Studio"
        action="Update"
        onConfirm={() => applyUpdate.mutate()}
      >
        Studio downloads Studio {updateStatus.data?.latest}, verifies its SHA-256 checksum, replaces
        the binary and restarts. Unfinished work then resumes.
        <Show when={updateStatus.data?.releaseUrl}>
          {(url) => (
            <>
              {" "}
              <TextLink href={url()} target="_blank" rel="noreferrer">
                Release Notes
              </TextLink>
            </>
          )}
        </Show>
      </Confirm>
    </>
  );
}
