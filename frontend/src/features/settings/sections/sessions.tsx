import { createSignal } from "solid-js";

import { deviceName } from "../../../lib/device";
import { dateTime, dayLabel } from "../../../lib/format";
import { signOut as signOutHere, useSessions, useSignOutSession } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { Confirm } from "../../../ui/confirm";
import { Group, Preview } from "../../../ui/group";
import { Row } from "../../../ui/row";

/** Where this account was signed in most recently, each named by its browser, this device first; Sign Out Others ends the rest. */
export function Sessions() {
  const sessions = useSessions();
  const signOut = useSignOutSession();
  // The session being signed out, or "others" for every one but this.
  const [ending, setEnding] = createSignal<string>();
  const sorted = () =>
    [...(sessions.data ?? [])].sort(
      // A session's end moves out as it is used, so the latest end is the latest use.
      (a, b) => Number(b.current) - Number(a.current) || b.expiresAt - a.expiresAt,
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
                `Ends ${dayLabel(s.expiresAt * 1000)}`,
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
        open={!!ending()}
        onOpenChange={(open) => !open && setEnding(undefined)}
        title={ending() === "others" ? "Sign Out Others" : "Sign Out Session"}
        action={ending() === "others" ? "Sign Out Others" : "Sign Out"}
        danger
        onConfirm={() => signOut.mutate(ending() === "others" ? undefined : ending())}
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
