import type { PromptStyle } from "./suggestions.ts";

export interface LibraryItem {
  key: string;
  title?: string;
  name?: string;
  file?: string;
  /** The file's SHA-256, where its source recorded one. */
  sha256?: string;
  installed: boolean;
  installable?: boolean;
  install?: { state: string; note?: string };
  note?: string;
  description?: string;
  guidance?: string;
  hidden?: boolean;
  tags?: string[];
  bytes?: number;
  updatedAt?: number;
  families?: string[];
  triggers?: string[];
  type?: string;
  kind?: string;
  folder?: string;
  modelType?: "original" | "finetune";
  links?: { civitaiCom?: string; civitaiRed?: string; hf?: string };
  update?: {
    state: string;
    checkingCopy?: boolean;
    note?: string;
    latest?: UpdateChoice;
    freeAlternative?: UpdateChoice;
  };
  applied?: { state: string; note?: string };
}
interface UpdateChoice {
  name: string;
  downloadable?: boolean;
  unavailable?: { reason: string; note?: string };
}

interface Availability {
  note?: string;
  reason: string;
  freeAlternative?: { name: string; url?: string };
}
export interface ImportRecord {
  id: string;
  title?: string;
  name?: string;
  state: string;
  createdAt?: string;
  updatedAt?: string;
  /** Where it stands in Library › Imports. */
  audit: "busy" | "failed" | "needs-files" | "ready" | "substitute";
  /** Failed, or waiting on a file no provider gives: Clear Stale removes it. */
  stale?: boolean;
  /** Its name-and-size matches are being hashed in the background. */
  verifying?: boolean;
  input?: { url?: string; kind?: string; fileName?: string };
  modelType?: string;
  baseModel?: string;
  grade?: { value: string; reasons: string[] };
  error?: string;
  warnings?: string[];
  picture?: boolean;
  links?: { civitaiCom?: string; civitaiRed?: string; hf?: string };
  preset?: {
    prompt: string;
    negative?: string;
    settings: Record<string, unknown>;
    warnings?: string[];
  };
  suggestion?: { model?: string; profileId?: string };
  recipe?: { source?: string };
  resources?: {
    name: string;
    status: string;
    role?: string;
    optional?: boolean;
    supported?: boolean;
    unsourced?: boolean;
    note?: string;
    downloadError?: string;
    unavailable?: Availability;
    strength?: number | null;
    profileId?: string;
    folderGuessed?: boolean;
    exactInstalled?: boolean;
    /** The substitute was accepted for good. */
    accepted?: boolean;
    /** Download Missing can fetch it. */
    downloadable?: boolean;
    localName?: string;
    substitute?: { file: string; folder?: string; reason: string; profileId?: string };
    want?: { file: string; folder: string; sha256?: string; source?: { url?: string } };
    progress?: { receivedBytes: number; totalBytes: number };
  }[];
  offers?: {
    key: string;
    file: string;
    label: string;
    relation: string;
    variant?: string;
    url?: string;
    downloadable: boolean;
    taken?: boolean;
    unavailable?: Availability;
    note?: string;
  }[];
  results?: { presetId?: string; profileId?: string };
  image?: { name?: string; thumbnailUrl?: string };
  prompt?: string;
}
export interface ImportVision {
  available: boolean;
  reason: string;
}

export interface ProfileRow {
  id: string;
  profileId: string;
  guideId?: string;
  readable: boolean;
  name?: string;
  family?: string;
  kind: "image" | "video";
  version: number;
  editedAt?: string;
  aiDrafted?: boolean;
  /** A combined profile's current backend. */
  backend?: string;
}

export interface ModelDownload {
  id: string;
  file: string;
  folder: string;
  label?: string;
  status: string;
  error?: string;
  retryable?: boolean;
  receivedBytes?: number;
  totalBytes?: number;
  finishedAt?: string;
}
export interface DownloadState {
  active?: ModelDownload | null;
  queued?: ModelDownload[];
  paused?: ModelDownload[];
  recent?: ModelDownload[];
}

export interface ProfileStats {
  runs: number;
  failed: number;
  liked: number;
  rated: number;
  medianQueueMs?: number;
  medianRunMs?: number;
  failing: boolean;
}

interface PromptStyleVersion {
  version: number;
  by?: string;
  origin?: string;
  aiDrafted?: boolean;
}
/** The assistant's fixed options in menu order, with their hash (an edit's base) and meta. */
export interface PromptStyleList {
  styles: PromptStyle[];
  hash: string;
  meta: PromptStyleVersion | null;
}

export interface PromptInstruction {
  id: string;
  label: string;
  area: string;
  suggestions?: true;
  /** Where Studio uses it, as people know it. */
  usedBy: string;
  text: string;
  initial: string;
  hash: string;
  version: number | null;
  isDefault: boolean;
  editedAt?: string;
}
