import * as Lucide from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { createElement, forwardRef } from "react";

const filled = (Icon: LucideIcon): LucideIcon =>
  forwardRef((props, ref) => createElement(Icon, { fill: "currentColor", ...props, ref }));

/** One icon per meaning: every action, mode and recurring control takes its icon from here. */
export const icons = {
  /** Accepting a proposal, such as an import's substitute model. */
  accept: Lucide.Check,
  account: Lucide.UserRound,
  /** Adding something: a new record, such as New Character, or a reference to an empty slot. */
  add: Lucide.Plus,
  /** Making an account an administrator; Make User takes `account`. */
  administrator: Lucide.ShieldUser,
  animate: Lucide.Clapperboard,
  /** Appearance: the header's popover of colour scheme, background and motion. */
  appearance: Lucide.Palette,
  /** Archiving a record it can be restored from, such as a comparison. */
  archive: Lucide.Archive,
  /** Prompt assistance, including suggestions and templates. */
  assistant: Lucide.WandSparkles,
  /** Attaching files to a chat message. */
  attach: Lucide.Paperclip,
  /** Playing a video forwards then backwards (Back & Forth). */
  backAndForth: Lucide.ArrowLeftRight,
  /** Measuring a local text model's speed (Settings › Workers). */
  benchmark: Lucide.Gauge,
  /** The list of saved bookmarks, such as Browse Civitai's creators and searches. */
  bookmarks: Lucide.BookMarked,
  /** A subreddit bookmarked as a Redlib feed, or a Civitai search, and bookmarking one. */
  bookmarkedFeed: Lucide.BookmarkCheck,
  bookmarkFeed: Lucide.BookmarkPlus,
  /** A Reddit user or Civitai creator bookmarked, and bookmarking one. */
  bookmarkedUser: Lucide.UserRoundCheck,
  bookmarkUser: Lucide.UserRoundPlus,
  /** Cancel Waiting: queued work that hasn't started leaves the queue. */
  cancelWaiting: Lucide.TimerOff,
  /** Browsing a site for media to import, such as Redlib. */
  browse: Lucide.Globe,
  /** People: Library › People. */
  character: Lucide.ContactRound,
  /** Chat: its mode and Chat About This. */
  chat: Lucide.MessageCircle,
  clear: Lucide.X,
  /** Clear Failed: failed generations leave the queue. */
  clearFailed: Lucide.ListX,
  /** A hand-picked gallery collection, and adding items to one. */
  collection: Lucide.FolderPlus,
  /** A Reddit post's comments, which open in Redlib. */
  comments: Lucide.MessagesSquare,
  /** Comparing variants: Compare runs and the composer's Compare. */
  compare: Lucide.Blend,
  /** Two versions side by side (Compare Upscale). */
  compareSideBySide: Lucide.Columns2,
  /** Two versions one above the other (Compare Upscale on phones). */
  compareStacked: Lucide.Rows2,
  /** Settings › Configuration: Studio's settings from studio.yaml or the app. */
  configuration: Lucide.FileSliders,
  copy: Lucide.Copy,
  /** Copying an item's settings as text (Copy Details). */
  copyDetails: Lucide.ListChecks,
  copyPrompt: Lucide.TextQuote,
  /** Custom…: asking in one's own words, such as Custom Animation. */
  custom: Lucide.PenLine,
  delete: Lucide.Trash2,
  /** Deleting an account's whole gallery. */
  deleteGallery: Lucide.ImageOff,
  details: Lucide.Info,
  disableAccount: Lucide.UserX,
  /** Disliking an item hides it from the gallery; again, in its Disliked view, restores it. */
  dislike: Lucide.ThumbsDown,
  download: Lucide.Download,
  dream: Lucide.Moon,
  /** Duplicating a record into a new one, such as a model's Duplicate…. */
  duplicate: Lucide.Files,
  edit: Lucide.Pencil,
  enableAccount: Lucide.UserCheck,
  /** Add to Exclusions in Settings › Taste: never used anywhere. */
  exclude: Lucide.Ban,
  /** A link that opens another site in a new tab. */
  external: Lucide.ExternalLink,
  /** Continuing a video from its last frame. */
  extend: Lucide.FastForward,
  /** A failed job or result. */
  failed: Lucide.CircleAlert,
  /** Face Detail: refining faces as part of an upscale. */
  faceDetail: Lucide.ScanFace,
  /** A favourite item, a star kept apart from its rating. */
  favourite: Lucide.Star,
  /** Shared model files: checkpoints, diffusion models, text encoders and VAEs. */
  files: Lucide.Boxes,
  filter: Lucide.ListFilter,
  /** Opening the related results together in the gallery. */
  gallery: Lucide.Images,
  /** An access group and the grants it holds. */
  group: Lucide.Shield,
  /** A prompting guide (Library › Guides). */
  guide: Lucide.BookOpen,
  /** Hiding a revealed secret again, such as the MCP token. */
  hide: Lucide.EyeOff,
  /** Prompt History: the prompts an account sent before. */
  history: Lucide.History,
  /** Image mode and image work, as against video. */
  image: Lucide.Image,
  /** Bringing something in from elsewhere: Library › Imports and the gallery's Import ▾. */
  import: Lucide.Import,
  /** Swapping a mask's painted and unpainted areas. */
  invert: Lucide.Contrast,
  /** Keeping something: Dream's Accept. */
  keep: Lucide.CircleCheck,
  /** Prefer Less in Settings › Taste: a soft down-weight. */
  less: Lucide.CircleMinus,
  library: Lucide.Library,
  like: Lucide.ThumbsUp,
  /** A pasted web link, such as Import › From URL. */
  link: Lucide.Link,
  /** A record's timestamped lines: a runtime change's steps or a workload's log. */
  log: Lucide.ScrollText,
  loras: Lucide.Puzzle,
  /** Painting a mask over a reference. */
  mask: Lucide.Brush,
  /** MCP clients and the work they send. */
  mcp: Lucide.Plug,
  more: Lucide.Ellipsis,
  /** Variations following the direction of an item (More Like This). */
  moreLikeThis: Lucide.CopyPlus,
  mute: Lucide.VolumeX,
  /** Moving to the next item: the viewer's, a preview's and a comparison's arrows. */
  next: Lucide.ChevronRight,
  /** Web Push and what it announces (Settings › Notifications). */
  notifications: Lucide.Bell,
  /** A Dream project's pacing: its share of turns, pausing it or varying its results. */
  pacing: Lucide.Activity,
  /** Setting or resetting a password. */
  password: Lucide.KeyRound,
  paste: Lucide.ClipboardPaste,
  /** Holding and releasing work: the queue and Dream. */
  pause: filled(Lucide.Pause),
  /** Add to Favourites in Settings › Taste. */
  pin: Lucide.Pin,
  /** A saved preset: the Presets chip and Library › Presets. */
  preset: Lucide.Bookmark,
  /** Seeing a choice full screen before choosing it, or media alone without its controls. */
  preview: Lucide.Maximize2,
  /** Moving to the previous item, as `next`. */
  previous: Lucide.ChevronLeft,
  /** A model (generation profile) and its workflow (Library › Models). */
  profile: Lucide.FileCog,
  /** A Dream project: Dream › Projects and a proposal for a new one. */
  project: Lucide.FolderOpen,
  /** Editing a prompt and the composer's settings. */
  prompt: Lucide.SlidersHorizontal,
  queue: Lucide.List,
  /** Running an item again (Recreate). */
  recreate: Lucide.Repeat2,
  redo: Lucide.Redo2,
  reference: Lucide.ImagePlus,
  /** Asking again: checking for updates, refreshing status and suggestions. */
  refresh: Lucide.RefreshCw,
  /** Rejecting a proposal, as against `accept`. */
  reject: Lucide.X,
  rename: Lucide.TextCursorInput,
  reorderFixed: Lucide.LockKeyhole,
  /** Putting another record in a record's place, such as a reference in its slot. */
  replace: Lucide.Replace,
  /** Returning a text to where it started, such as the viewer's prompt. */
  reset: Lucide.RotateCcw,
  /** Starting or resuming work, beside Pause or Stop. */
  resume: filled(Lucide.Play),
  retry: Lucide.RotateCw,
  /** Playing a video backwards (Reverse). */
  reverse: Lucide.Rewind,
  /** Showing a written prompt for editing before it runs (Review Prompt). */
  review: Lucide.ScanText,
  /** Where work runs: the default models new work starts on (Settings › Defaults). */
  routing: Lucide.Route,
  /** A rule an issue suggests, as Dream's Inbox proposes one. */
  rule: Lucide.ShieldCheck,
  /** Running an item again with its own seed (Run Again, Same Seed). */
  sameSeed: Lucide.Repeat,
  /** Saving a video's frame as an image. */
  saveFrame: Lucide.ImageDown,
  /** Save Person: images kept as a person to name with @. */
  savePerson: Lucide.UserPlus,
  /** A random seed. */
  seed: Lucide.Dices,
  select: Lucide.SquareCheck,
  selectAll: Lucide.Grid2X2Check,
  selectNone: Lucide.SquareDashed,
  settings: Lucide.Settings,
  share: Lucide.Share,
  /** A surface's keyboard shortcuts. */
  shortcuts: Lucide.Keyboard,
  /** Revealing something hidden: the MCP token, or the upscale in place of the original. */
  show: Lucide.Eye,
  shuffle: Lucide.Shuffle,
  signOut: Lucide.LogOut,
  /** Image discovery and the gallery ranked by likeness to an image (Similar). */
  similar: Lucide.ScanSearch,
  /** Moving on without rating: Gallery Review's Skip. */
  skip: Lucide.SkipForward,
  slowMotion: Lucide.Snail,
  smoothMotion: Lucide.Waves,
  sort: Lucide.ArrowDownUp,
  sound: Lucide.Volume2,
  stop: filled(Lucide.Square),
  /** Studio's own work, such as its tools in a chat. */
  studio: Lucide.SlidersVertical,
  /** Taste: what Studio learnt of an account's preferences, and their own. */
  taste: Lucide.Fingerprint,
  /** The assistant's templates (Library › Templates). */
  templates: Lucide.PanelsTopLeft,
  /** Explicit content: templates and suggestions only accounts allowed uncensored models see. */
  uncensored: Lucide.Flame,
  undo: Lucide.Undo2,
  unfinished: Lucide.ListRestart,
  /** Removing a link to another account, such as a chat gateway identity. */
  unlink: Lucide.Unlink,
  upload: Lucide.Upload,
  uploadFolder: Lucide.FolderUp,
  /** The uploaded images: the gallery's Uploads toggle, apart from the Upload action. */
  uploads: Lucide.ImageUp,
  upscale: Lucide.ImageUpscale,
  /** What Studio made and how it was used (Settings › Usage). */
  usage: Lucide.ChartColumn,
  /** Accounts as an administrator manages them (Settings › Users). */
  users: Lucide.UsersRound,
  versions: Lucide.Layers,
  /** Video mode and video work, as against image. */
  video: Lucide.Video,
  winner: Lucide.Trophy,
  /** GPU workers and services (Settings › Workers). */
  workers: Lucide.Server,
  /** Zooming in, or larger gallery tiles. */
  zoomIn: Lucide.Plus,
  /** Zooming out, or smaller gallery tiles. */
  zoomOut: Lucide.Minus,
} satisfies Record<string, LucideIcon>;
