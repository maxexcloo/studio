// Stroke icons on a 24-unit grid; sized by --icon and coloured by currentColor.
const paths = {
  attach:
    "M16.5 6.5 8.4 14.6a2 2 0 1 0 2.8 2.8l8.1-8.1a4 4 0 0 0-5.7-5.7l-8.1 8.1a6 6 0 0 0 8.5 8.5L21 13",
  back: "M15 4 7 12l8 8",
  chat: "M4 5h16v11H9l-5 4z",
  check: "m5 12.5 4.5 4.5L19 7.5",
  chevron: "m9 5 7 7-7 7",
  close: "M6 6l12 12M18 6 6 18",
  compare: "M12 3v18M4 6h5v12H4zM15 6h5v12h-5z",
  dislike:
    "M17 4v10M17 4H7.4a2 2 0 0 0-2 1.7L4.3 12A2 2 0 0 0 6.3 14.5H10v4a2 2 0 0 0 2 2l5-6.5M17 4h3v10h-3",
  download: "M12 4v11m-5-5 5 5 5-5M5 20h14",
  dream: "M12 3c.6 4.4 2.6 6.4 7 7-4.4.6-6.4 2.6-7 7-.6-4.4-2.6-6.4-7-7 4.4-.6 6.4-2.6 7-7z",
  edit: "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4",
  expand: "M8 4H4v4M16 4h4v4M8 20H4v-4M16 20h4v-4",
  gallery: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  heart: "M12 20s-7.5-4.6-7.5-10A4.5 4.5 0 0 1 12 7.2 4.5 4.5 0 0 1 19.5 10c0 5.4-7.5 10-7.5 10z",
  imagine: "M4 17 9 11l4 4 3-3 4 5M4 4h16v16H4zM15.5 8.5h.01",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5M12 8h.01",
  library: "M5 4h3v16H5zM10 4h3v16h-3zM15.5 4.8l2.9-.8 3.6 15.3-2.9.7z",
  like: "M7 20V10M7 20h9.6a2 2 0 0 0 2-1.7l1.1-6.3a2 2 0 0 0-2-2.5H14V5.5a2 2 0 0 0-2-2L7 10M7 20H4V10h3",
  list: "M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  muted: "M4 9v6h4l5 4V5L8 9zM17 9l4 6M21 9l-4 6",
  offline:
    "M3 3l18 18M8.5 16.5a5 5 0 0 1 7 0M5 13a10 10 0 0 1 4.2-2.5M12 20h.01M2 8.8a15 15 0 0 1 4.2-2.6M14.8 10.3A10 10 0 0 1 19 13M22 8.8a15 15 0 0 0-11.2-3.6",
  pause: "M8 5v14M16 5v14",
  person: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0",
  play: "M7 4.5v15l12-7.5z",
  plus: "M12 5v14M5 12h14",
  retry: "M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4",
  send: "M12 19V5m-6 6 6-6 6 6",
  settings: "M4 7h10M18 7h2M4 17h4M12 17h8M14 5v4M8 15v4",
  share: "M12 3v12M7 8l5-5 5 5M5 13v7h14v-7",
  sound: "M4 9v6h4l5 4V5L8 9zM16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12",
  sparkle:
    "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z",
  trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
  undo: "M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3",
  upscale: "M4 14v6h6M4 20l7-7M14 4h6v6M20 4l-7 7",
  warning: "M12 4 2.5 20h19zM12 10v4M12 17h.01",
} as const;

export type IconName = keyof typeof paths;

export function Icon({ name, size = "regular" }: { name: IconName; size?: "regular" | "small" }) {
  const length = size === "small" ? "var(--icon-small)" : "var(--icon)";
  return (
    <svg
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={1.8}
      style={{ blockSize: length, flex: "none", inlineSize: length }}
      viewBox="0 0 24 24"
    >
      <path d={paths[name]} />
    </svg>
  );
}
