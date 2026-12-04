import { Spaces } from "@/core";
import chat from "@/plugins/chat/plugin";
import dream from "@/plugins/dream/plugin";
import gallery from "@/plugins/gallery/plugin";
import imagine from "@/plugins/imagine/plugin";
import settings from "@/plugins/settings/plugin";

/** Chats, Chat, Imagine, Gallery, then Dream's own space; opens on Dream. */
export default function DreamSpaceConcept() {
  return <Spaces initial="dream" plugins={[chat, imagine, gallery, dream, settings]} />;
}
