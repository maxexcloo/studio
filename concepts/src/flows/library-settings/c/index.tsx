import { useState } from "react";

import { Spaces } from "@/core";
import {
  BottomBar,
  Button,
  Grid,
  IconButton,
  SearchField,
  Surface,
  Toolbar,
  TopBar,
  useRoute,
} from "@/kit";
import { catalogue } from "@/media/catalogue";
import { setParams } from "@/plugins/library/frame";

import { managed } from "../plugins";
import { SectionPane, useGroups } from "../sections";
import { Results } from "./Results";

const TABS = [
  { icon: "library", id: "library", title: "Library" },
  { icon: "settings", id: "settings", title: "Settings" },
] as const;

/** A workspace that replaces the pager while you manage things, with its own tabs and search. */
function Workspace() {
  const groups = useGroups();
  const { params } = useRoute();
  const [open, setOpen] = useState(true);
  const [query, setQuery] = useState("");
  const tab = TABS.find((candidate) => candidate.id === params.get("tab")) ?? TABS[0];
  const sections = [...groups.library, ...groups.settings].flatMap((group) => group.sections);

  if (!open)
    return (
      <Surface
        label="Gallery"
        top={
          <TopBar
            actions={
              <IconButton
                icon="library"
                label="Library & Settings"
                onPress={() => setOpen(true)}
                tone="glass"
              />
            }
            title="Gallery"
          />
        }
      >
        <Grid items={catalogue} label="Gallery" />
      </Surface>
    );

  const select = (section: string, record?: string) => {
    const owner = groups.settings.some((group) => group.sections.some(({ id }) => id === section))
      ? "settings"
      : "library";
    setQuery("");
    setParams({ section, tab: owner, ...(record && { [section]: record }) });
  };

  return (
    <SectionPane
      bottom={
        <BottomBar>
          <Toolbar label="Workspace">
            {TABS.map((candidate) => (
              <Button
                icon={candidate.icon}
                key={candidate.id}
                onPress={() => setParams({ section: undefined, tab: candidate.id })}
                variant={candidate.id === tab.id ? "secondary" : "plain"}
              >
                {candidate.title}
              </Button>
            ))}
          </Toolbar>
        </BottomBar>
      }
      groups={groups[tab.id]}
      header={
        <SearchField
          label="Search Library & Settings"
          onChange={setQuery}
          placeholder="Search Library & Settings"
          value={query}
        />
      }
      leading={
        <Button
          onPress={() => {
            setOpen(false);
            setParams({ section: undefined, tab: undefined });
          }}
          variant="plain"
        >
          Done
        </Button>
      }
      list={
        query.trim() ? <Results onSelect={select} query={query} sections={sections} /> : undefined
      }
      param="section"
      title={tab.title}
    />
  );
}

const plugins = managed(
  [
    {
      component: async () => ({ default: Workspace }),
      icon: "library",
      id: "workspace",
      order: 0,
      title: "Library & Settings",
    },
  ],
  { standalone: true },
);

export default function WorkspaceConcept() {
  return <Spaces initial="workspace" off={["cloud"]} plugins={plugins} />;
}
