import { Show } from "solid-js";

import { useDeployment, useMe } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { CopyButton, Group, Row } from "../form";

/** About: version, diagnostics without prompts or images, the deployment and credits. */
export default function About() {
  const me = useMe();
  const deployment = useDeployment();
  const diagnostics = () =>
    [
      `Studio ${me.data?.version}`,
      `Browser: ${navigator.userAgent}`,
      `Screen: ${innerWidth}×${innerHeight} @${devicePixelRatio}x`,
      `Installed: ${matchMedia("(display-mode: standalone)").matches ? "yes" : "no"}`,
      `Sign-in: ${deployment.data?.signIn}`,
      `Plugins: ${deployment.data?.plugins?.join(", ")}`,
    ].join("\n");
  return (
    <>
      <Group title="Studio">
        <Row label="Version">
          <span class="text-sm text-muted tabular-nums">{me.data?.version}</span>
        </Row>
        <Row label="Diagnostics" hint="For a bug report: no prompts, images or names.">
          <CopyButton text={diagnostics()} label="Copy Diagnostics" />
        </Row>
        <Row label="Troubleshooting" hint="Loads the newest Studio and clears this page's state.">
          <Button size="sm" variant="secondary" onClick={() => location.reload()}>
            Reload Studio
          </Button>
        </Row>
      </Group>
      <Show when={deployment.data}>
        {(d) => (
          <Group title="Deployment">
            <Row label="Address">
              <span class="truncate text-sm text-muted">{d().publicUrl}</span>
            </Row>
            <Row label="Radiance">
              <span class="truncate text-sm text-muted">{d().radianceUrl}</span>
            </Row>
            <Row label="Sign-In">
              <span class="text-sm text-muted">
                {d().singleUser
                  ? "Single user"
                  : d().signIn === "oidc"
                    ? "Single sign-on"
                    : "Studio passwords"}
              </span>
            </Row>
            <Row label="studio-agent" hint="Manages Radiance's files.">
              <span class="text-sm text-muted">{d().agent ? "Connected" : "Not set up"}</span>
            </Row>
          </Group>
        )}
      </Show>
      <Group title="Credits">
        <Row label="Radiance" hint="Runs the image, video and text models." />
        <Row
          label="Solid, Kobalte, HeroUI, TanStack Query, PhotoSwipe, Motion and Lucide"
          hint="The interface's open-source parts."
        />
      </Group>
      <p class="text-center text-xs text-muted">AGPL-3.0</p>
    </>
  );
}
