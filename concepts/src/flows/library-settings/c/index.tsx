import { useState } from "react";

import { BottomBar, Button, Field, Grid, IconButton, Surface, Toolbar, TopBar } from "@/kit";
import { catalogue } from "@/media/catalogue";
import type { Place } from "@/plugins/library/sections";
import { useSections } from "@/plugins/settings/sections";
import { type Selection, Split } from "@/plugins/settings/Split";

import { Results } from "./Results";

const TABS: { id: string; places: Place[]; title: string }[] = [
  { id: "library", places: ["library", "sources"], title: "Library" },
  { id: "settings", places: ["personal", "admin", "about"], title: "Settings" },
];

/** A workspace that replaces the pager while you manage things, with its own tabs and search. */
export default function WorkspaceConcept() {
  const sections = useSections();
  const [open, setOpen] = useState(true);
  const [tab, setTab] = useState(TABS[0]!);
  const [selection, setSelection] = useState<Selection>();
  const [query, setQuery] = useState("");

  if (!open)
    return (
      <Surface
        label="Gallery"
        top={
          <TopBar
            actions={
              <IconButton
                icon="list"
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

  const select = (next?: Selection) => {
    const place = sections.find((section) => section.id === next?.section)?.place;
    const owner = TABS.find((candidate) => place && candidate.places.includes(place));
    if (owner) setTab(owner);
    setQuery("");
    setSelection(next);
  };

  return (
    <Split
      bottom={
        <BottomBar>
          <Toolbar label="Workspace">
            {TABS.map((candidate) => (
              <Button
                icon={candidate.id === "library" ? "list" : "settings"}
                key={candidate.id}
                onPress={() => {
                  setTab(candidate);
                  setSelection(undefined);
                }}
                variant={candidate.id === tab.id ? "secondary" : "plain"}
              >
                {candidate.title}
              </Button>
            ))}
          </Toolbar>
        </BottomBar>
      }
      header={
        <Field
          label="Search"
          onChange={setQuery}
          placeholder="Search Library & Settings"
          type="search"
          value={query}
        />
      }
      leading={
        <Button onPress={() => setOpen(false)} variant="plain">
          Done
        </Button>
      }
      list={
        query.trim() ? <Results onSelect={select} query={query} sections={sections} /> : undefined
      }
      onSelect={select}
      places={tab.places}
      selection={selection}
      title={tab.title}
    />
  );
}
