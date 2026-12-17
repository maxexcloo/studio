import { createSignal, For, Show } from "solid-js";

import { dayLabel } from "../../../lib/format";
import { signOut as signOutHere, useSessions, useSignOutSession } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { Confirm } from "../../../ui/confirm";
import { Group } from "../../../ui/group";
import { Row } from "../../../ui/row";

const SHOWN = 3;

/** Where this account was signed in most recently, this device first; Sign Out Others ends the rest. */
export default function Sessions() {
  const sessions = useSessions();
  const signOut = useSignOutSession();
  const [confirming, setConfirming] = createSignal(false);
  const sorted = () =>
    [...(sessions.data ?? [])].sort(
      // A session's end moves out as it is used, so the latest end is the latest use.
      (a, b) => Number(b.current) - Number(a.current) || b.expiresAt - a.expiresAt,
    );
  const hidden = () => sorted().length - SHOWN;
  const others = () => sorted().filter((s) => !s.current).length;
  return (
    <>
      <Group
        title="Signed In"
        hint={hidden() > 0 ? `And ${hidden()} more.` : undefined}
        action={
          <Show when={others()}>
            <Button size="sm" variant="secondary" onClick={() => setConfirming(true)}>
              Sign Out Others
            </Button>
          </Show>
        }
      >
        <For each={sorted().slice(0, SHOWN)} keyed={(s) => s.id}>
          {(s) => (
            <Row
              label={s().current ? "This Device" : `Signed in ${dayLabel(s().createdAt)}`}
              hint={`${s().current ? `Signed in ${dayLabel(s().createdAt)} · ` : ""}Ends ${dayLabel(s().expiresAt * 1000)}`}
            >
              <Button
                size="sm"
                variant="secondary"
                onClick={() => (s().current ? void signOutHere() : signOut.mutate(s().id))}
              >
                Sign Out
              </Button>
            </Row>
          )}
        </For>
      </Group>
      <Confirm
        open={confirming()}
        onOpenChange={setConfirming}
        title="Sign Out Others"
        action="Sign Out Others"
        danger
        onConfirm={() => signOut.mutate(undefined)}
      >
        <p>Every other device signs out now. This one stays signed in.</p>
      </Confirm>
    </>
  );
}
