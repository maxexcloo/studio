import { definePlugin, Spaces } from "@/core";
import chat from "@/plugins/chat/plugin";
import gallery from "@/plugins/gallery/plugin";
import imagine from "@/plugins/imagine/plugin";
import settings from "@/plugins/settings/plugin";

/** Imagine with Dream built in as an auto mode; there is no separate Dream space. */
const imagineWithDream = definePlugin({
  ...imagine,
  spaces: [
    {
      component: () => import("./ImagineSpace"),
      icon: "imagine",
      id: "imagine",
      order: 30,
      title: "Imagine",
    },
  ],
});

/** Chats, Chat, Imagine, Gallery; opens on Imagine. */
export default function DreamInImagineConcept() {
  return <Spaces initial="imagine" plugins={[chat, imagineWithDream, gallery, settings]} />;
}
