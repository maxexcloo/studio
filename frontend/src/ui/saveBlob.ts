/** Saves a blob as a file; revoking its URL at once would cancel Safari's download. */
export function saveBlob(blob: Blob, name: string) {
  const href = URL.createObjectURL(blob);
  Object.assign(document.createElement("a"), { href, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
}
