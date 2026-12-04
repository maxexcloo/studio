import { Spaces } from "@/core";
import chat from "@/plugins/chat/plugin";
import dream from "@/plugins/dream/plugin";
import gallery from "@/plugins/gallery/plugin";
import library from "@/plugins/library/plugin";
import settings from "@/plugins/settings/plugin";

import imagine from "./plugin";

export default function StreamConcept() {
  return <Spaces initial="imagine" plugins={[chat, imagine, gallery, dream, library, settings]} />;
}
