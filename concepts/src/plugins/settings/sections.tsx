// Settings sections, and every section in place order for the shells. Core sections are always
// present; plugin sections follow Administration › Plugins. Real plugins' settings contributions
// (Chat, Gallery) come straight from their manifests, so the shell handles any number of them.
import { type ComponentType, lazy, Suspense } from "react";

import type { StudioPlugin } from "@/core";
import { State } from "@/kit";
import chat from "@/plugins/chat/plugin";
import gallery from "@/plugins/gallery/plugin";
import { Frame, Page } from "@/plugins/library/frame";
import {
  LIBRARY_SECTIONS,
  listSection,
  type Place,
  type Section,
} from "@/plugins/library/sections";
import { usePlugins } from "@/plugins/library/store";

import { About, Deployment, DreamPolicy, Plugins } from "./Admin";
import { ADMIN_KINDS, ADMIN_RECORDS } from "./admin-data";
import { Account, Appearance, Dream, Notifications, Shortcuts, Taste } from "./Personal";

const page = (
  id: string,
  title: string,
  place: Place,
  Component: ComponentType,
  plugin?: string,
): Section => ({ id, place, plugin, render: () => <Component />, title });

const admin = (id: string) => listSection(id, ADMIN_KINDS[id]!, "admin", ADMIN_RECORDS[id] ?? []);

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

const SETTINGS_SECTIONS: Section[] = [
  page("account", "Account", "personal", Account),
  page("appearance", "Appearance", "personal", Appearance),
  page("notifications", "Notifications", "personal", Notifications),
  page("taste", "Taste", "personal", Taste),
  page("dream", "Dream", "personal", Dream, "dream"),
  ...contributed(chat),
  ...contributed(gallery),
  page("shortcuts", "Keyboard Shortcuts", "personal", Shortcuts),
  admin("accounts"),
  admin("groups"),
  admin("limits"),
  page("plugins", "Plugins", "admin", Plugins),
  page("dream-policy", "Dream Policy", "admin", DreamPolicy, "dream"),
  page("studio", "Studio", "admin", Deployment),
  page("about", "About", "about", About),
];

const SECTIONS = [...LIBRARY_SECTIONS, ...SETTINGS_SECTIONS];

/** Library and Settings sections whose plugin is on, in place order. */
export function useSections() {
  const enabled = usePlugins();
  return SECTIONS.filter((section) => !section.plugin || enabled.has(section.plugin));
}
