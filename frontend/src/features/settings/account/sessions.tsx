import { createSignal } from "solid-js";

import { deviceName } from "../../../lib/values/device";
import { dateTime } from "../../../lib/values/format";
import { signOut as signOutHere } from "../../../queries/account/settings";
import { Button } from "../../../ui/buttons/button";
import { Confirm } from "../../../ui/dialogs/confirm";
import { Group, Preview } from "../../../ui/rows/group";
import { Row } from "../../../ui/rows/row";
import { useSessions, useSignOutSession } from "./queries";

/** Where this account was signed in most recently, each named by its browser, this device first; Sign Out Others ends the rest. */
export function Sessions() {
  const sessions = useSessions();
  const signOut = useSignOutSession();
  // The session being signed out, or "others" for every one but this.
  const [ending, setEnding] = createSignal<string>();
  const sorted = () =>
    [...(sessions.data ?? [])].sort(
      (a, b) => Number(b.current) - Number(a.current) || b.usedAt - a.usedAt,
    );
  // Sessions from before Studio kept the browser have no name.
  const device = (s: { userAgent: string }) => s.userAgent && deviceName(s.userAgent);
  const others = () => sorted().filter((s) => !s.current).length;
  return (
    <>
      <Group title="Sessions">
        <Preview
          items={sorted()}
          action={
            others() ? (
              <Button size="sm" variant="secondary" onClick={() => setEnding("others")}>
                Sign Out Others
              </Button>
            ) : undefined
          }
        >
          {(s) => (
            <Row
              label={s.current ? "This Device" : device(s) || `Signed in ${dateTime(s.createdAt)}`}
              hint={[
                s.current && device(s),
                (s.current || device(s)) && `Signed in ${dateTime(s.createdAt)}`,
              ]
                .filter(Boolean)
                .join(" · ")}
            >
              <Button
                size="sm"
                variant="secondary"
                onClick={() => (s.current ? void signOutHere() : setEnding(s.id))}
              >
                Sign Out
              </Button>
            </Row>
          )}
        </Preview>
      </Group>
      <Confirm
        open={ending()}
        onOpenChange={(open) => !open && setEnding(undefined)}
        title={ending() === "others" ? "Sign Out Others" : "Sign Out Session"}
        action={ending() === "others" ? "Sign Out Others" : "Sign Out"}
        danger
        onConfirm={(session) => signOut.mutate(session === "others" ? undefined : session)}
      >
        <p>
          {ending() === "others"
            ? "Every other device signs out now. This one stays signed in."
            : "That device signs out now."}
        </p>
      </Confirm>
    </>
  );
}
