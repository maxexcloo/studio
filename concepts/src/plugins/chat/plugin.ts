import { definePlugin } from "@/core";
import { ACTIONS } from "@/kit";

export default definePlugin({
  description: "Native chat with Radiance chat models",
  composerTools: [
    {
      ...ACTIONS.enhance,
      id: "enhance",
      order: 10,
      run: () => import("./enhance"),
      title: ACTIONS.enhance.label,
    },
  ],
  id: "chat",
  settings: [
    {
      component: () => import("./ChatSettings"),
      group: "personal",
      icon: "chat",
      id: "chat",
      order: 20,
      title: "Chat",
    },
  ],
  spaces: [
    {
      component: () => import("./ChatsSpace"),
      icon: "list",
      id: "chats",
      order: 10,
      title: "Chats",
    },
    { component: () => import("./ChatSpace"), icon: "chat", id: "chat", order: 20, title: "Chat" },
  ],
  title: "Chat",
});
