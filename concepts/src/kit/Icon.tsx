// Stroke icons on a 24-unit grid; sized by --icon and coloured by currentColor.
const paths = {
  animate: "M4 6h16v12H4zM8 6v12M16 6v12M4 10h4M4 14h4M16 10h4M16 14h4",
  attach:
    "M16.5 6.5 8.4 14.6a2 2 0 1 0 2.8 2.8l8.1-8.1a4 4 0 0 0-5.7-5.7l-8.1 8.1a6 6 0 0 0 8.5 8.5L21 13",
  back: "M15 4 7 12l8 8",
  bell: "M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0",
  book: "M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h11",
  bookmark: "M7 3h10v18l-5-4-5 4z",
  brush: "M14 4l6 6-8 8H6v-6zM4 20l2-2",
  chat: "M4 5h16v11H9l-5 4z",
  check: "m5 12.5 4.5 4.5L19 7.5",
  chevron: "m9 5 7 7-7 7",
  close: "M6 6l12 12M18 6 6 18",
  compare: "M12 3v18M4 6h5v12H4zM15 6h5v12h-5z",
  contrast: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 3v18",
  cube: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12 4 7.5",
  dislike:
    "M17 4v10M17 4H7.4a2 2 0 0 0-2 1.7L4.3 12A2 2 0 0 0 6.3 14.5H10v4a2 2 0 0 0 2 2l5-6.5M17 4h3v10h-3",
  download: "M12 4v11m-5-5 5 5 5-5M5 20h14",
  dream: "M12 3c.6 4.4 2.6 6.4 7 7-4.4.6-6.4 2.6-7 7-.6-4.4-2.6-6.4-7-7 4.4-.6 6.4-2.6 7-7z",
  edit: "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4",
  expand: "M8 4H4v4M16 4h4v4M8 20H4v-4M16 20h4v-4",
  extend: "M4 12h13M13 7l5 5-5 5M20 5v14",
  face: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9 10h.01M15 10h.01M8.5 14.5a5 5 0 0 0 7 0",
  flask: "M9 3h6M10 3v6l-5 9a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-9V3M7.5 14h9",
  folder: "M3 7V5h7l2 2h9v12H3z",
  gallery: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  gauge: "M4 16a8 8 0 1 1 16 0M12 16l4-5M12 16h.01",
  heart: "M12 20s-7.5-4.6-7.5-10A4.5 4.5 0 0 1 12 7.2 4.5 4.5 0 0 1 19.5 10c0 5.4-7.5 10-7.5 10z",
  history: "M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2",
  imagine: "M4 17 9 11l4 4 3-3 4 5M4 4h16v16H4zM15.5 8.5h.01",
  import: "M12 4v10m-4-4 4 4 4-4M4 15v5h16v-5",
  inbox: "M4 13l2.5-8h11L20 13v6H4zM4 13h5l1 2h4l1-2h5",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5M12 8h.01",
  keyboard: "M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M7 14h10",
  layers: "M12 3l9 5-9 5-9-5zM3 13l9 5 9-5",
  layout: "M4 4h16v16H4zM4 10h16M10 10v10",
  library: "M5 4h3v16H5zM10 4h3v16h-3zM15.5 4.8l2.9-.8 3.6 15.3-2.9.7z",
  like: "M7 20V10M7 20h9.6a2 2 0 0 0 2-1.7l1.1-6.3a2 2 0 0 0-2-2.5H14V5.5a2 2 0 0 0-2-2L7 10M7 20H4V10h3",
  list: "M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  muted: "M4 9v6h4l5 4V5L8 9zM17 9l4 6M21 9l-4 6",
  note: "M6 3h9l4 4v14H6zM15 3v4h4M9 12h7M9 16h7",
  offline:
    "M3 3l18 18M8.5 16.5a5 5 0 0 1 7 0M5 13a10 10 0 0 1 4.2-2.5M12 20h.01M2 8.8a15 15 0 0 1 4.2-2.6M14.8 10.3A10 10 0 0 1 19 13M22 8.8a15 15 0 0 0-11.2-3.6",
  palette:
    "M12 21a9 9 0 1 1 9-9c0 2-1.5 3-3.5 3H15a2 2 0 0 0-1.5 3.3A1.8 1.8 0 0 1 12 21zM7.5 11.5h.01M10 7.5h.01M14.5 7.5h.01",
  next: "M5 12h14M13 6l6 6-6 6",
  pause: "M8 5v14M16 5v14",
  people:
    "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14a6.5 6.5 0 0 1 3.5 6",
  person: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0",
  play: "M7 4.5v15l12-7.5z",
  plug: "M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4",
  plus: "M12 5v14M5 12h14",
  remix: "M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3M18 3v4h-4M6 21v-4h4",
  retry: "M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4",
  send: "M12 19V5m-6 6 6-6 6 6",
  server: "M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01",
  settings: "M4 7h10M18 7h2M4 17h4M12 17h8M14 5v4M8 15v4",
  skipAhead: "M5 5l8 7-8 7zM17 5v14",
  share: "M12 3v12M7 8l5-5 5 5M5 13v7h14v-7",
  skip: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM5.6 5.6l12.8 12.8",
  sound: "M4 9v6h4l5 4V5L8 9zM16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12",
  stop: "M6 6h12v12H6z",
  trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
  tie: "M5 9h14M5 15h14",
  undo: "M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3",
  upscale: "M4 14v6h6M4 20l7-7M14 4h6v6M20 4l-7 7",
  vary: "M4 7h3l10 10h3M4 17h3l3-3M14 10l3-3h3M17 4l3 3-3 3M17 14l3 3-3 3",
  wand: "M4 20 15 9M13 7l4 4M18 3v3M16.5 4.5h3M20 9v2M19 10h2M9 3v2M8 4h2",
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
