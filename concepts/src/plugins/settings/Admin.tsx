// Administration pages that are not lists, and About.
import { useState } from "react";

import { useHost } from "@/core";
import { Button, FormGroup, FormRow, navigate, Slider, Switch } from "@/kit";
import { Frame } from "@/plugins/library/frame";

/** Always on: Settings keeps this list reachable and Library holds what everything else uses. */
const CORE = new Set(["library", "settings"]);

export function Plugins() {
  const { plugins, setPluginEnabled } = useHost();
  return (
    <Frame title="Plugins">
      <FormGroup
        footer="Applies immediately for everyone. A plugin's spaces, Library sections and settings appear or disappear with it."
        title="Optional"
      >
        {plugins
          .filter((plugin) => !CORE.has(plugin.id))
          .map((plugin) => (
            <Switch
              description={plugin.description}
              isSelected={plugin.enabled}
              key={plugin.id}
              label={plugin.title}
              onChange={(enabled) => setPluginEnabled(plugin.id, enabled)}
            />
          ))}
      </FormGroup>
      <FormGroup footer="Always on." title="Core">
        {plugins
          .filter((plugin) => CORE.has(plugin.id))
          .map((plugin) => (
            <FormRow detail={plugin.description} key={plugin.id} label={plugin.title} />
          ))}
      </FormGroup>
    </Frame>
  );
}

export function DreamPolicy() {
  const [saved, setSaved] = useState(40);
  const [limit, setLimit] = useState(saved);
  const [shared, setShared] = useState(false);
  return (
    <Frame
      actions={
        limit !== saved && (
          <Button onPress={() => setSaved(limit)} variant="primary">
            Save
          </Button>
        )
      }
      title="Dream Policy"
    >
      <Slider label="Dream Pieces a Night" maxValue={200} onChange={setLimit} value={limit} />
      <FormGroup footer="The nightly limit is per person; Dream pauses when it is reached.">
        <Switch isSelected={shared} label="Share Dream Results With Group" onChange={setShared} />
      </FormGroup>
    </Frame>
  );
}

export function Deployment() {
  return (
    <Frame title="Studio">
      <FormGroup footer="Set in studio.yaml; restart Studio to change them." title="Deployment">
        <FormRow label="Radiance">http://radiance:8080</FormRow>
        <FormRow label="Sign-In">OIDC</FormRow>
        <FormRow label="Data">/data/studio</FormRow>
        <FormRow label="Hostname">next.studio.excloo.com</FormRow>
      </FormGroup>
    </Frame>
  );
}

export function About() {
  return (
    <Frame title="About">
      <FormGroup title="Studio">
        <FormRow label="Version">2026.12.5</FormRow>
        <FormRow label="Radiance">Connected · 2 GPUs</FormRow>
        <FormRow label="Diagnostics">All services ready</FormRow>
        <FormRow label="Licence">AGPL-3.0</FormRow>
      </FormGroup>
      <FormGroup footer="MIT licences, shipped in NOTICE." title="Credits">
        <FormRow label="HEISS UI" />
        <FormRow label="J-AI Studio" />
        <FormRow label="MantineHub" />
      </FormGroup>
      <FormGroup title="Prototype">
        <FormRow label="All Concepts" onPress={() => navigate("/concepts")} />
        <FormRow label="Compare" onPress={() => navigate("/compare")} />
      </FormGroup>
    </Frame>
  );
}
