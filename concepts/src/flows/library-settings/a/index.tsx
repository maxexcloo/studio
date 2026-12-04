import { Spaces } from "@/core";
import chat from "@/plugins/chat/plugin";
import gallery from "@/plugins/gallery/plugin";
import imagine from "@/plugins/imagine/plugin";

import { dream, managed } from "../plugins";
import { SectionPane, useGroups } from "../sections";

function LibrarySpace() {
  return <SectionPane groups={useGroups().library} param="library" title="Library" />;
}

function SettingsSpace() {
  return <SectionPane groups={useGroups().settings} param="settings" title="Settings" />;
}

// Library and Settings join the pager as its last two spaces, after Gallery and Dream.
const plugins = [
  chat,
  imagine,
  gallery,
  dream,
  ...managed([
    {
      component: async () => ({ default: LibrarySpace }),
      icon: "library",
      id: "library",
      order: 60,
      title: "Library",
    },
    {
      component: async () => ({ default: SettingsSpace }),
      icon: "settings",
      id: "settings",
      order: 70,
      title: "Settings",
    },
  ]),
];

export default function SpacesConcept() {
  return <Spaces initial="library" off={["cloud"]} plugins={plugins} />;
}
