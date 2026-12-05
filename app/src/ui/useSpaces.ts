import type { Space } from "./types";

/** The spaces by place: Chats leads the bar, the four main ones switch, the rest trail it. */
export const useSpaces = (all: Space[]) => ({
  lead: all.filter((space) => space.place === "lead"),
  main: all.filter((space) => space.place === "main"),
  trail: all.filter((space) => space.place === "trail"),
});
