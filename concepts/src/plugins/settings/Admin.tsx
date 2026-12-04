// Administration pages that are not lists, and About.
import { useState } from "react";

import { Button, Field, FormGroup, FormRow, navigate, Switch } from "@/kit";
import { Frame, Page } from "@/plugins/library/frame";
import { setPlugin, usePlugins } from "@/plugins/library/store";

export const OPTIONAL_PLUGINS = [
  { detail: "Native chat with Radiance chat models", id: "chat", title: "Chat" },
  { detail: "Models, images and videos, imported into Library", id: "civitai", title: "Civitai" },
  { detail: "Grok and other cloud providers", id: "cloud", title: "Cloud" },
  { detail: "Automatic work from your taste", id: "dream", title: "Dream" },
  { detail: "Tools for agents, with personal tokens", id: "mcp", title: "MCP" },
  { detail: "Browse subreddits and recreate posts", id: "reddit", title: "Reddit" },
];

export function Plugins() {
  const enabled = usePlugins();
  return (
    <Frame title="Plugins">
      <Page>
        <FormGroup
          footer="Applies immediately for everyone. A plugin's spaces, Library sources and settings appear or disappear with it."
          title="Optional"
        >
          {OPTIONAL_PLUGINS.map((plugin) => (
            <Switch
              isSelected={enabled.has(plugin.id)}
              key={plugin.id}
              label={`${plugin.title}: ${plugin.detail}`}
              onChange={(on) => setPlugin(plugin.id, on)}
            />
          ))}
        </FormGroup>
        <FormGroup footer="Always on." title="Core">
          <FormRow
            detail="Models, LoRAs, styles, guides, templates, people, imports"
            label="Library"
          />
          <FormRow detail="Accounts, groups, share links" label="Accounts" />
        </FormGroup>
      </Page>
    </Frame>
  );
}

export function DreamPolicy() {
  const [saved, setSaved] = useState("40");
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
      <Page>
        <Field
          description="Per person; Dream pauses when it is reached."
          label="Dream Pieces a Night"
          onChange={setLimit}
          value={limit}
        />
        <FormGroup>
          <Switch isSelected={shared} label="Share Dream Results With Group" onChange={setShared} />
        </FormGroup>
      </Page>
    </Frame>
  );
}

export function Deployment() {
  return (
    <Frame title="Studio">
      <Page>
        <FormGroup footer="Set in studio.yaml; restart Studio to change them." title="Deployment">
          <FormRow label="Radiance">http://radiance:8080</FormRow>
          <FormRow label="Sign-In">OIDC</FormRow>
          <FormRow label="Data">/data/studio</FormRow>
          <FormRow label="Hostname">next.studio.excloo.com</FormRow>
        </FormGroup>
      </Page>
    </Frame>
  );
}

export function About() {
  return (
    <Frame title="About">
      <Page>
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
      </Page>
    </Frame>
  );
}
