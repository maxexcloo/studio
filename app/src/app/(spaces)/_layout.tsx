import { Spaces } from "@/ui/Spaces";
import type { Space } from "@/ui/types";

export const unstable_settings = { initialRouteName: "create" };

// The four spaces swipe in the owner's order; Chats leads the bar and Library and Settings trail
// it, each a pushed page.
const SPACES: Space[] = [
  { icon: "chats", name: "chats", place: "lead", title: "Chats" },
  { icon: "chat", name: "chat", place: "main", title: "Chat" },
  { icon: "create", name: "create", place: "main", title: "Create" },
  { icon: "gallery", name: "gallery", place: "main", title: "Gallery" },
  { icon: "dream", name: "dream", place: "main", title: "Dream" },
  { icon: "library", name: "library", place: "trail", title: "Library" },
  { icon: "settings", name: "settings", place: "trail", title: "Settings" },
];

export default function SpacesLayout() {
  return <Spaces spaces={SPACES} />;
}
