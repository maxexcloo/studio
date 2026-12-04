declare const __STUDIO_REDESIGN__: boolean;

export const redesign =
  __STUDIO_REDESIGN__ &&
  typeof window !== "undefined" &&
  ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
