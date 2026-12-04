import { Anchor, Group, Stack, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";

import { homepage as repository } from "../../../../package.json";
import { plural } from "../../../../shared/plural";
import { api } from "../../api";
import { CopyButton } from "../../ui/CopyButton";
import { icons } from "../../ui/icons";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { StudioLogo } from "../../ui/StudioLogo";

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
    name: "ComfyUI",
    what: "Renders every local image and video.",
    url: "https://github.com/comfyanonymous/ComfyUI",
  },
  {
    name: "Radiance",
    what: "The fast runtime behind the Radiance models.",
    url: "https://hub.docker.com/r/stilldeadcode/radiance",
  },
];
const link = (href: string, label: string) => (
  <Anchor href={href} target="_blank" rel="noopener noreferrer" size="sm">
    <Group gap={4} wrap="nowrap" component="span">
      {label}
      <icons.external size={14} aria-hidden />
    </Group>
  </Anchor>
);

/** Bug-report help. */
function Help() {
  // Read ahead so copying stays inside the tap, which Safari requires for the clipboard.
  const diagnostics = useQuery({
    queryKey: ["diagnostics"],
    queryFn: () => api<{ text: string }>("/api/diagnostics"),
    staleTime: 60_000,
  });
  return (
    <SettingGroup title="Help">
      <SettingRow
        label="Copy Diagnostics"
        description="Versions, system and GPU for a bug report; no prompts, images or file names."
      >
        <CopyButton
          size="compact-sm"
          text={diagnostics.data?.text || ""}
          disabled={diagnostics.isPending}
        />
      </SettingRow>
      <SettingRow label="Troubleshooting" description="Common errors and how to fix them.">
        {link(`${repository}/blob/main/CONFIGURATION.md#troubleshooting`, "Troubleshooting")}
      </SettingRow>
    </SettingGroup>
  );
}

/** Settings › About: the running release and commit, licences, help and credits. */
export function AboutStudio() {
  const stats = useQuery({
    queryKey: ["stats"],
    queryFn: () =>
      api<{ stats?: { outputs?: number }; version: string; releaseVersion?: string }>("/api/stats"),
  });
  const outputs = stats.data?.stats?.outputs;
  const commit = stats.data?.version;
  const release = stats.data?.releaseVersion;
  return (
    <Stack gap="lg">
      <Stack align="center" gap={6} py="md">
        <StudioLogo order={2} />
        <Text size="sm" c="dimmed" ta="center">
          An image and video studio for your own models.
          {outputs ? ` ${plural(outputs, "result")} made here.` : ""}
        </Text>
      </Stack>
      <SettingGroup title="Credits">
        {credits.map((credit) => (
          <SettingRow key={credit.name} label={credit.name} description={credit.what}>
            {link(credit.url, credit.name)}
          </SettingRow>
        ))}
      </SettingGroup>
      <Help />
      <SettingGroup title="Release">
        {release && (
          <SettingRow label="Version" description="The release running here.">
            {link(`${repository}/releases/tag/${release}`, release)}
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
