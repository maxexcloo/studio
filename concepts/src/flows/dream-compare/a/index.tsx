import { definePlugin, Spaces } from "@/core";
import chat from "@/plugins/chat/plugin";
import gallery from "@/plugins/gallery/plugin";
import imagine from "@/plugins/imagine/plugin";
import settings from "@/plugins/settings/plugin";

const dream = definePlugin({
  id: "dream",
  spaces: [
    {
      component: () => import("./DreamSpace"),
      icon: "dream",
      id: "dream",
      order: 50,
      title: "Dream",
    },
  ],
  title: "Dream",
});

/** Chats, Chat, Imagine, Gallery, then Dream; opens on Dream. */
export default function DreamSpaceConcept() {
  return <Spaces initial="dream" plugins={[chat, imagine, gallery, dream, settings]} />;
}
