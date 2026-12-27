import { useNavigate } from "@solidjs/router";
import { createSignal, Show } from "solid-js";

import { api } from "../../../api/client";
import type { GalleryStatus, GalleryTask, UpdaterStatus } from "../../../api/types.gen";
import { dayLabel, timeLabel } from "../../../lib/format";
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
import { Row } from "../../../ui/row";
import { TextLink } from "../../../ui/text-link";
import Metadata from "./metadata";
import { Placed } from "./plugins";

const n = (v: number) => v.toLocaleString("en-AU");
/** What Catch Up has to run. */
const left = (u: GalleryStatus) =>
  (u.tasks ?? []).reduce((sum, t) => sum + t.waiting, 0) + u.failed;

/** The box each of Upkeep's settings sits in: its tasks by what they work on, then the hours they share. */
const BOXES: Record<string, string> = {
  captions: "Titles & Captions",
  "captions-window": "Titles & Captions",
  "dream-proposals": "Dream",
  "dream-reviews": "Dream",
  "dream-reviews-window": "Dream",
  embeddings: "Search",
  "embeddings-window": "Search",
  titles: "Titles & Captions",
};
const boxOf = (key: string) =>
  key.startsWith("background.") ? BOXES[key.slice("background.".length)] : undefined;

/** Why a task's work waits. */
const waitsFor = (t: GalleryTask) => {
  switch (t.state) {
    case "hours":
      return `until ${timeLabel(Date.parse(t.nextRun!))}, or until Studio is idle`;
    case "people":
      return "for people's work";
    case "dream":
      return "for Dream's current run";
    case "unavailable":
      return "for Radiance to offer its model";
    default:
      return "for its next turn";
  }
};
/** How a task stands: what it does or waits for, then when it last ran and runs next. */
const standing = (t: GalleryTask) => {
  const ran = () => {
    const at = Date.parse(t.lastRun!);
    return `Last ran ${dayLabel(at) === "Today" ? "" : `${dayLabel(at)}, `}${timeLabel(at)}.`;
  };
  return [
    !t.state
      ? "Runs as results arrive."
      : t.state === "running"
        ? `Running now, ${n(t.waiting)} left.`
        : t.state === "done"
          ? "Nothing waiting."
          : `${n(t.waiting)} waiting ${waitsFor(t)}.`,
    t.lastRun ? ran() : "",
    t.state === "done" && t.nextRun ? `Next at ${timeLabel(Date.parse(t.nextRun))}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
};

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

/** Upkeep: its tasks by what they work on, each with its hours and how it stands, the hours they share, metadata left naming what is gone, and the setup steps and Restart Studio. */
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
  /** How the task a switch turns on stands, while it is on. */
  const note = (key: string, value: unknown) => {
    const task = upkeep.data?.tasks?.find((t) => `background.${t.id}` === key);
    if (!task || value !== true) return undefined;
    const refusal = task.id === "embeddings" ? upkeep.data?.refusal : undefined;
    return refusal ? (refusal.endsWith(".") ? refusal : `${refusal}.`) : standing(task);
  };
  const trail = () => ({
    Schedule: () => (
      <Show when={upkeep.data}>
        {(u) => (
          <>
            <Show when={u().failed}>
              <Row label="Couldn't Describe" hint="Catch Up tries these again.">
                <span class="text-sm text-muted tabular-nums">{n(u().failed)}</span>
              </Row>
            </Show>
            <Row label="Catch Up" hint="Runs what's left now, before Dream.">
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
          </>
        )}
      </Show>
    ),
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
      <Placed section="upkeep" groupOf={boxOf} note={note} trail={trail()} />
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
