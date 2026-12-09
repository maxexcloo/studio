import { useNavigate } from "@solidjs/router";
import { createSignal, Show } from "solid-js";

import { dayLabel } from "../../../lib/format";
import { useSessions, useSignOutSession } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { Confirm } from "../../../ui/confirm";
import { Group, Preview, Row } from "../form";

/** Where this account is signed in; this device first. */
export default function Sessions() {
  const sessions = useSessions();
  const signOut = useSignOutSession();
  const navigate = useNavigate();
  const [confirming, setConfirming] = createSignal(false);
  const sorted = () =>
    [...(sessions.data ?? [])].sort(
      (a, b) => Number(b.current) - Number(a.current) || b.createdAt - a.createdAt,
    );
  const others = () => sorted().filter((s) => !s.current).length;
  return (
    <>
      <Group
        title="Signed In"
        action={
          <Show when={others()}>
            <Button size="sm" variant="tertiary" onClick={() => setConfirming(true)}>
              Sign Out Others
            </Button>
          </Show>
        }
      >
        <Preview items={sorted()}>
          {(s) => (
            <Row
              label={s.current ? "This Device" : `Signed in ${dayLabel(s.createdAt)}`}
              hint={`${s.current ? `Signed in ${dayLabel(s.createdAt)} · ` : ""}Ends ${dayLabel(s.expiresAt)}`}
            >
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  s.current ? navigate("/sign-in?signed-out=1") : signOut.mutate(s.id)
                }
              >
                Sign Out
              </Button>
            </Row>
          )}
        </Preview>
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
