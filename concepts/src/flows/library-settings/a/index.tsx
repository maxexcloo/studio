import { definePlugin, Spaces } from "@/core";
import chat from "@/plugins/chat/plugin";
import dream from "@/plugins/dream/plugin";
import gallery from "@/plugins/gallery/plugin";
import imagine from "@/plugins/imagine/plugin";

// Library and Settings join the pager as its last two spaces, after Gallery and Dream.
const manage = definePlugin({
  id: "manage",
  spaces: [
    {
      component: () => import("./LibrarySpace"),
      icon: "list",
      id: "library",
      order: 60,
      title: "Library",
    },
    {
      component: () => import("./SettingsSpace"),
      icon: "settings",
      id: "settings",
      order: 70,
      title: "Settings",
    },
  ],
  title: "Library & Settings",
});

export default function SpacesConcept() {
  return <Spaces initial="library" plugins={[chat, imagine, gallery, dream, manage]} />;
}
