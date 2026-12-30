// The Shares plugin's lists of links, which Chat reads too. One item's links are `keys.shares` in
// `cache/queries.ts`, under the item, so they refresh with it.
export const shareKeys = {
  chats: ["plugin", "shares", "chats"],
  links: ["plugin", "shares", "links"],
} as const;
