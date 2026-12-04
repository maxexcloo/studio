// Every Library and Settings section, grouped by place. Core sections are always present;
// plugin sections follow Administration › Plugins. Real plugins' settings contributions (Chat,
// Gallery) come straight from their manifests, so the shell handles any number of sections.
import { type ComponentType, lazy, type ReactNode, Suspense } from "react";

import type { StudioPlugin } from "@/core";
import { State } from "@/kit";
import chat from "@/plugins/chat/plugin";
import gallery from "@/plugins/gallery/plugin";

import { About, Deployment, DreamPolicy, Plugins } from "./Admin";
import { Browse } from "./Browse";
import { Frame, Page } from "./frame";
import { Account, Appearance, Dream, Notifications, Shortcuts, Taste } from "./Personal";
import { Records } from "./Records";
import { usePlugins } from "./store";

export type Place = "about" | "admin" | "library" | "personal" | "sources";

export const PLACES: { id: Place; title?: string }[] = [
  { id: "library", title: "Library" },
  { id: "sources", title: "Sources" },
  { id: "personal", title: "Settings" },
  { id: "admin", title: "Administration" },
  { id: "about" },
];

export type Section = {
  /** A browsing source with its own media grid rather than a form. */
  browse?: boolean;
  id: string;
  /** The record list behind the section, for counts and search. */
  list?: string;
  place: Place;
  /** The plugin that contributes it; core sections have none. */
  plugin?: string;
  render: (open?: string) => ReactNode;
  title: string;
};

const list = (id: string, title: string, place: Place = "library"): Section => ({
  id,
  list: id,
  place,
  render: (open) => <Records list={id} open={open} />,
  title,
});
const page = (
  id: string,
  title: string,
  place: Place,
  Component: ComponentType,
  plugin?: string,
): Section => ({
  id,
  place,
  plugin,
  render: () => <Component />,
  title,
});

/** A plugin's settings contribution, framed like every other section. */
function Contributed({ Component, title }: { Component: ComponentType; title: string }) {
  return (
    <Frame title={title}>
      <Page>
        <Suspense
          fallback={<State description="Loading this section." kind="loading" title="Opening" />}
        >
          <Component />
        </Suspense>
      </Page>
    </Frame>
  );
}

const contributed = (plugin: StudioPlugin): Section[] =>
  (plugin.settings ?? []).map((section) => {
    const Component = lazy(section.component);
    return {
      id: section.id,
      place: "personal",
      plugin: plugin.id,
      render: () => <Contributed Component={Component} title={section.title} />,
      title: section.title,
    };
  });

const SECTIONS: Section[] = [
  list("inbox", "Inbox"),
  list("models", "Models"),
  list("loras", "LoRAs"),
  list("styles", "Prompt Styles"),
  list("guides", "Prompting Guides"),
  list("instructions", "Writer Instructions"),
  list("templates", "Templates"),
  list("people", "People"),
  list("imports", "Imports"),
  ...["civitai", "reddit"].map((id) => ({
    browse: true,
    id,
    place: "sources" as const,
    plugin: id,
    render: () => <Browse source={id} />,
    title: id === "civitai" ? "Civitai" : "Reddit",
  })),
  page("account", "Account", "personal", Account),
  page("appearance", "Appearance", "personal", Appearance),
  page("notifications", "Notifications", "personal", Notifications),
  page("taste", "Taste", "personal", Taste),
  page("dream", "Dream", "personal", Dream, "dream"),
  ...contributed(chat),
  ...contributed(gallery),
  page("shortcuts", "Keyboard Shortcuts", "personal", Shortcuts),
  list("accounts", "Accounts", "admin"),
  list("groups", "Groups", "admin"),
  list("limits", "Usage Limits", "admin"),
  page("plugins", "Plugins", "admin", Plugins),
  page("dream-policy", "Dream Policy", "admin", DreamPolicy, "dream"),
  page("studio", "Studio", "admin", Deployment),
  page("about", "About", "about", About),
];

/** Sections whose plugin is on, in place order. */
export function useSections() {
  const enabled = usePlugins();
  return SECTIONS.filter((section) => !section.plugin || enabled.has(section.plugin));
}
