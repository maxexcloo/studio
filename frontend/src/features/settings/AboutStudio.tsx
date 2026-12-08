import { Anchor, Group, Stack, Switch, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { queries, settingsQueries } from "studio-web";

import { iconSizes } from "../../theme";
import { CopyButton } from "../../ui/CopyButton";
import { icons } from "../../ui/icons";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { StudioLogo } from "../../ui/StudioLogo";
import { useAccount, useIsAdmin } from "../auth/AccountGate";
import { usePerformanceProbeSetting } from "./usePerformanceProbe";

const signInNames: Record<string, string> = {
  local: "Studio Accounts",
  oidc: "Single Sign-On",
  "single-user": "Single User",
};

const repository = "https://github.com/maxexcloo/studio";

// Studio's lineage first, then what it runs on.
const credits = [
  {
    name: "HEISS UI",
    what: "Studio is a hard fork of HEISS UI, which built much of its foundation (MIT).",
    url: "https://github.com/tristmeister/HEISS-UI",
  },
  {
    name: "J-AI Studio",
    what: "HEISS UI began as a fork of Jasper's J-AI Studio and its prompt-first idea (MIT).",
    url: "https://github.com/jasperdevs/J-AI-Studio",
  },
  {
    name: "MantineHub",
    what: "The theme is adapted from RubixCube Innovations' MantineHub (MIT).",
    url: "https://mantinehub.com",
  },
  {
    name: "Radiance",
    what: "Runs every image, video and text model Studio uses.",
    url: "https://github.com/maxexcloo/radiance",
  },
];
const link = (href: string, label: string) => (
  <Anchor href={href} target="_blank" rel="noopener noreferrer" size="sm">
    <Group gap="2xs" wrap="nowrap" component="span">
      {label}
      <icons.external size={iconSizes.sm} aria-hidden />
    </Group>
  </Anchor>
);

/** "2026.12.4.44 (abc1234)" from the build, or "dev" from a local one. */
function release(version = "") {
  const [, tag, commit] = /^(\S+) \((\w+)\)$/.exec(version) ?? [];
  return { commit, tag };
}

/** Bug-report help, and for administrators the performance probe. */
function Help({ version, admin }: { version?: string; admin: boolean }) {
  const [probe, setProbe] = usePerformanceProbeSetting();
  // Read ahead so copying stays inside the tap, which Safari requires for the clipboard.
  const diagnostics = useQuery(settingsQueries.diagnostics());
  const text =
    diagnostics.data &&
    JSON.stringify({ version, browser: navigator.userAgent, ...diagnostics.data }, null, 2);
  return (
    <SettingGroup title="Help">
      <SettingRow
        label="Copy Diagnostics"
        description="Version, browser, plugins and queue counts for a bug report; no prompts, images or file names."
      >
        <CopyButton size="compact-sm" text={text ?? ""} disabled={!text} />
      </SettingRow>
      {admin && (
        <SettingRow
          label="Performance Probe"
          description="Measures scrolling and taps on this device and sends the numbers to Studio, for finding slowdowns."
        >
          <Switch
            aria-label="Performance Probe"
            checked={probe}
            onChange={(event) => setProbe(event.currentTarget.checked)}
          />
        </SettingRow>
      )}
      <SettingRow label="Troubleshooting" description="Common errors and how to fix them.">
        {link(`${repository}/blob/main/CONFIGURATION.md#troubleshooting`, "Troubleshooting")}
      </SettingRow>
    </SettingGroup>
  );
}

/** How this Studio is deployed, for administrators; Configuration changes it. */
function Deployment() {
  const deployment = useQuery(queries.deployment()).data;
  return (
    <SettingGroup title="Deployment">
      <SettingRow label="Address" description="Where people and MCP clients reach Studio." wide>
        <Text size="sm" style={{ wordBreak: "break-all" }}>
          {deployment?.publicUrl}
        </Text>
      </SettingRow>
      <SettingRow
        label="Plugins"
        description="Running now; Configuration turns them on and off."
        wide
      >
        <Text size="sm">{deployment?.plugins?.join(", ") || "None"}</Text>
      </SettingRow>
      <SettingRow label="Sign-In">
        <Text size="sm">{deployment && signInNames[deployment.signIn]}</Text>
      </SettingRow>
    </SettingGroup>
  );
}

/** Settings › About: credits, how this Studio is deployed for administrators, help and the running release. */
export function AboutStudio() {
  const version = useAccount().data?.version;
  const admin = useIsAdmin();
  const { commit, tag } = release(version);
  return (
    <Stack gap="lg">
      <Stack align="center" gap="xs" py="md">
        <StudioLogo order={2} />
        <Text size="sm" c="dimmed" ta="center">
          An image and video studio for your own models.
        </Text>
      </Stack>
      <SettingGroup title="Credits">
        {credits.map((credit) => (
          <SettingRow key={credit.name} label={credit.name} description={credit.what}>
            {link(credit.url, credit.name)}
          </SettingRow>
        ))}
      </SettingGroup>
      {admin && <Deployment />}
      <Help version={version} admin={admin} />
      <SettingGroup title="Release">
        {tag && (
          <SettingRow label="Version" description="The release running here.">
            {link(`${repository}/releases/tag/v${tag}`, tag)}
          </SettingRow>
        )}
        <SettingRow label="Commit" description="The commit running here.">
          {commit ? (
            link(`${repository}/commit/${commit}`, commit)
          ) : (
            <Text size="sm" fw={500}>
              Development
            </Text>
          )}
        </SettingRow>
        <SettingRow
          label="Licence"
          description="AGPL-3.0, keeping the HEISS UI, J-AI Studio and MantineHub MIT notices."
        >
          {link(`${repository}/blob/main/LICENSE`, "Licence")}
        </SettingRow>
        <SettingRow label="Releases" description="What changed in each release.">
          {link(`${repository}/releases`, "Releases")}
        </SettingRow>
        <SettingRow label="Source" description="Studio's code on GitHub.">
          {link(repository, "GitHub")}
        </SettingRow>
      </SettingGroup>
    </Stack>
  );
}
