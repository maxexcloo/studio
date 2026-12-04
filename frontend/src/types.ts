import type { ComposerInput } from "../../shared/generation-input";
import type { MediaItem } from "../../shared/media";
import type { QueueJob as SharedQueueJob } from "../../shared/queue";

export type QueueJob = Omit<SharedQueueJob, "input" | "items" | "outputs"> & {
  input: ComposerInput;
  items: MediaItem[];
  outputs: MediaItem[];
  queuePosition?: number;
  queueWorker?: string;
};

export interface Account {
  id: string;
  username: string;
  role: "administrator" | "user";
  features?: Record<string, boolean>;
  accessProfileId?: string;
  accessProfile?: { name: string } | null;
  disabled?: boolean;
  signInLinked?: boolean;
  /** An administrator may set a new password: the account signs in with one. */
  passwordSignIn?: boolean;
  provider?: string;
  canChangeEmail?: boolean;
  canChangePassword?: boolean;
}
