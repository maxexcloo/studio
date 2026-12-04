import path from "node:path";

import { accountFolder } from "../domain/data-names.ts";
import { digest } from "../domain/values.ts";

export type AccountIdentity = { userId?: unknown } | null | undefined;
type AccountRequest = { studioAccount?: AccountIdentity } | null | undefined;
type OwnedRecord = { ownerId?: unknown };

/** The authenticated server identity is the only source of a content owner ID. */
export function ownerIdForRequest(req: AccountRequest) {
  return typeof req?.studioAccount?.userId === "string" ? req.studioAccount.userId : "";
}

export function recordBelongsToRequest(
  record: OwnedRecord | null | undefined,
  req: AccountRequest,
) {
  return recordBelongsToAccount(record, req?.studioAccount);
}

/** Without a signed-in account, records are visible only in single-user mode. */
export function recordBelongsToAccount(
  record: OwnedRecord | null | undefined,
  account: AccountIdentity,
) {
  const ownerId = typeof account?.userId === "string" ? account.userId : "";
  if (!ownerId) return process.env.STUDIO_MULTI_USER !== "1";
  return record?.ownerId === ownerId;
}

/** A gallery query (gallery/store.ts) for the account's own items, or null when it may see none. */
export function ownedQuery(account: AccountIdentity) {
  const ownerId = typeof account?.userId === "string" ? account.userId : "";
  if (ownerId) return { ownerId };
  return process.env.STUDIO_MULTI_USER !== "1" ? {} : null;
}

export function recordsForRequest<T extends OwnedRecord>(records: T[], req: AccountRequest) {
  return records.filter((record) => recordBelongsToRequest(record, req));
}

const ownerHash = (ownerId: string) => digest(ownerId);

/** The account's folder new outputs go to. */
export function accountOutputSubfolder(ownerId: unknown) {
  if (typeof ownerId !== "string" || !ownerId) return "";
  return accountFolder(ownerHash(ownerId));
}

export function outputSubfolderBelongsToRequest(subfolder: unknown, req: AccountRequest) {
  const ownerId = ownerIdForRequest(req);
  if (!ownerId) return process.env.STUDIO_MULTI_USER !== "1";
  return (
    typeof subfolder === "string" && subfolder.startsWith(`${accountOutputSubfolder(ownerId)}/`)
  );
}

export function outputFilenameBelongsToRequest(
  filename: unknown,
  subfolder: unknown,
  req: AccountRequest,
) {
  if (
    typeof filename !== "string" ||
    !filename ||
    filename !== path.basename(filename) ||
    /[\\/]/.test(filename)
  )
    return false;
  const ownerId = ownerIdForRequest(req);
  if (!ownerId) return process.env.STUDIO_MULTI_USER !== "1";
  return (
    subfolder === accountOutputSubfolder(ownerId) || outputSubfolderBelongsToRequest(subfolder, req)
  );
}
