import { For, Show } from "solid-js";
import type { StorePushPreferences } from "studio-web/types";

import { dayLabel } from "../../../lib/format";
import {
  useDevices,
  useNotifications,
  usePushDevice,
  useSaveNotifications,
} from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { SwitchRow } from "../../../ui/switch";
import { Group, Row } from "../form";

const THIS = "this-browser";
const EVENTS: { key: keyof StorePushPreferences; label: string; hint: string }[] = [
  {
    key: "jobDone",
    label: "Finished",
    hint: "When a generation finishes while Studio is in the background.",
  },
  { key: "jobFailed", label: "Failed", hint: "When a generation fails after its retries." },
  { key: "dreamPaused", label: "Dream Paused", hint: "When Dream waits for your review." },
  { key: "dreamQuota", label: "Dream Quota Reached", hint: "When Dream reaches today's limit." },
];

/** "Chrome on Linux" from the user agent, as Studio names push devices. */
function deviceName() {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Firefox\//.test(ua)
      ? "Firefox"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Safari\//.test(ua)
          ? "Safari"
          : "This Browser";
  const os = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua)
      ? "iPad"
      : /Android/.test(ua)
        ? "Android"
        : /Mac OS/.test(ua)
          ? "Mac"
          : /Windows/.test(ua)
            ? "Windows"
            : "Linux";
  return `${browser} on ${os}`;
}
const iPhoneBrowser =
  /iPhone|iPad/.test(navigator.userAgent) && !matchMedia("(display-mode: standalone)").matches;

/** Notifications: which devices get Web Push, and for which events. */
export default function Notifications() {
  const prefs = useNotifications();
  const save = useSaveNotifications();
  const devices = useDevices();
  const device = usePushDevice();
  const subscribed = () => !!devices.data?.some((d) => d.id === THIS);
  return (
    <>
      <Group
        title="Devices"
        hint={
          iPhoneBrowser
            ? "On iPhone and iPad, notifications need Studio installed: Share, then Add to Home Screen."
            : undefined
        }
      >
        <SwitchRow
          label={deviceName()}
          hint="This browser"
          checked={subscribed()}
          disabled={iPhoneBrowser}
          onChange={(on) => device.mutate(on ? { id: THIS, label: deviceName() } : { id: THIS })}
        />
        <For each={devices.data?.filter((d) => d.id !== THIS)}>
          {(d) => (
            <Row label={d.label} hint={`Since ${dayLabel(d.subscribedAt)}`}>
              <Button size="sm" variant="secondary" onClick={() => device.mutate({ id: d.id })}>
                Remove
              </Button>
            </Row>
          )}
        </For>
      </Group>
      <Show when={prefs.data}>
        {(p) => (
          <Group title="Events">
            <For each={EVENTS}>
              {(e) => (
                <SwitchRow
                  label={e.label}
                  hint={e.hint}
                  checked={p()[e.key]}
                  onChange={(on) => save.mutate({ [e.key]: on })}
                />
              )}
            </For>
          </Group>
        )}
      </Show>
    </>
  );
}
