import { definePlugin, Spaces } from "@/core";
import chat from "@/plugins/chat/plugin";
import gallery from "@/plugins/gallery/plugin";
import imagine from "@/plugins/imagine/plugin";
import settings from "@/plugins/settings/plugin";

/** Gallery with a For You feed from Dream; there is no separate Dream space. */
const galleryWithDream = definePlugin({
  ...gallery,
  spaces: [
    {
      component: () => import("./GallerySpace"),
      icon: "gallery",
      id: "gallery",
      order: 40,
      title: "Gallery",
    },
  ],
});

/** Chats, Chat, Imagine, Gallery; opens on Gallery's For You. */
export default function DreamForYouConcept() {
  return <Spaces initial="gallery" plugins={[chat, imagine, galleryWithDream, settings]} />;
}
