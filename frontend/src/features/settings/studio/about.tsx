import { useQuery } from "@tanstack/solid-query";
import { ExternalLink } from "lucide";
import { Show } from "solid-js";

import { settingsQueries } from "../../../data/cache/settings";
import { standalone } from "../../../lib/screen/viewport";
import { update } from "../../../pwa/register";
import { isAdmin, useDeployment, useMe } from "../../../queries/account/settings";
import { Button } from "../../../ui/buttons/button";
import { Icon } from "../../../ui/marks/icon";
import { CopyButton } from "../../../ui/notices/copy-button";
import { Group } from "../../../ui/rows/group";
import { Row } from "../../../ui/rows/row";
import { keyTitle } from "../../config/key-title";
import { release, releaseNotes, REPOSITORY } from "./release";

const Link = (props: { href: string; children: string }) => (
  <a
    class="inline-flex items-center gap-1 text-sm text-muted pointer-coarse:min-h-11 hover:text-foreground"
    href={props.href}
    target="_blank"
    rel="noreferrer"
  >
    {props.children} <Icon of={ExternalLink} />
  </a>
);

/** About: the release, diagnostics without prompts or images, the deployment and credits. */
export default function About() {
  const me = useMe();
  const deployment = useDeployment();
  // Read ahead so copying stays inside the tap, which Safari requires for the clipboard.
  const diagnostics = useQuery(() => settingsQueries.diagnostics());
  const text = () =>
    JSON.stringify(
      {
        version: me.data?.version,
        browser: navigator.userAgent,
        screen: `${innerWidth}×${innerHeight} @${devicePixelRatio}x`,
        installed: standalone,
        ...diagnostics.data,
      },
      null,
      2,
    );
  const build = () => release(me.data?.version);
  return (
    <>
      <Group title="Credits">
        <Row label="HEISS UI">
          <Link href="https://github.com/tristmeister/HEISS-UI">GitHub</Link>
        </Row>
        <Row label="J-AI Studio">
          <Link href="https://github.com/jasperdevs/J-AI-Studio">GitHub</Link>
        </Row>
        <Row label="Mona Sans">
          <Link href="https://github.com/github/mona-sans">GitHub</Link>
        </Row>
        <Row label="Radiance" hint="Runs the image, video and text models.">
          <Link href="https://codeberg.org/StillDeadcode/radiance">Codeberg</Link>
        </Row>
        <Row label="VCTK Corpus" hint="The starter voices, under CC BY 4.0, converted to MP3.">
          <Link href="https://datashare.ed.ac.uk/handle/10283/3443">Edinburgh</Link>
        </Row>
        <Row label="Web Libraries" hint="Solid, Kobalte, TanStack Query, PhotoSwipe and Lucide." />
      </Group>
      <Show when={deployment.data}>
        {(d) => (
          <Group title="Deployment">
            <Row label="Address">
              <span class="truncate text-sm text-muted">{d().publicUrl}</span>
            </Row>
            <Row
              label="Plugins"
              hint={(me.data?.enabledPlugins ?? []).map((p) => keyTitle([p])).join(", ") || "None"}
            />
            <Row label="Sign-In">
              <span class="text-sm text-muted">
                {d().singleUser
                  ? "Single User"
                  : d().signIn === "oidc"
                    ? "Single Sign-On"
                    : "Studio Passwords"}
              </span>
            </Row>
            <Show when={isAdmin(me) && d().agent}>
              <Row label="Studio Agent" hint="Manages Radiance's files.">
                <span class="text-sm text-muted">Connected</span>
              </Row>
            </Show>
          </Group>
        )}
      </Show>
      <Group title="Studio">
        <Show when={build()}>
          {(r) => (
            <Row label="Commit">
              <Link href={`${REPOSITORY}/commit/${r().commit}`}>{r().commit}</Link>
            </Row>
          )}
        </Show>
        <Row label="Help">
          <Link href={`${REPOSITORY}/blob/${build()?.tag ?? "main"}/docs/troubleshooting.md`}>
            Troubleshooting
          </Link>
        </Row>
        <Row label="Licence">
          <Link href={`${REPOSITORY}/blob/main/LICENSE`}>AGPL-3.0</Link>
        </Row>
        <Row label="Releases">
          <Link href={`${REPOSITORY}/releases`}>GitHub</Link>
        </Row>
        <Row label="Source">
          <Link href={REPOSITORY}>GitHub</Link>
        </Row>
        <Row label="Version">
          <Show
            when={build()}
            fallback={<span class="text-sm text-muted">{me.data?.version}</span>}
          >
            {(r) => <Link href={releaseNotes(r().tag)}>{r().tag}</Link>}
          </Show>
        </Row>
      </Group>
      <Group title="Support">
        <Row label="Copy Diagnostics" hint="No prompts, images or names.">
          <CopyButton text={diagnostics.data ? text() : ""} variant="secondary">
            Copy
          </CopyButton>
        </Row>
        <Row label="Reload Studio" hint="Loads the newest version.">
          <Button size="sm" variant="secondary" onClick={() => void update()}>
            Reload
          </Button>
        </Row>
      </Group>
    </>
  );
}
