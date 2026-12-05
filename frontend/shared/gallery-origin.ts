/** Filter choices for how a gallery result originated. */
export const galleryOrigins = [
  { value: "chat", label: "Chat" },
  { value: "dream", label: "Dream" },
  { value: "other", label: "Neither" },
];

export function galleryOrigin(item: {
  chat?: { conversationId?: string };
  dream?: unknown;
  resultSet?: { source?: string };
}) {
  if (item.dream || item.resultSet?.source === "dream") return "dream";
  if (item.chat?.conversationId) return "chat";
  return "other";
}
