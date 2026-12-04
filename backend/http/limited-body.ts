/** Reads a response's body, refusing one longer than `limit` bytes as it arrives. */
export async function readLimitedBody(
  response: Response,
  limit: number,
  { empty, tooLarge }: { empty: string; tooLarge: string },
) {
  if (Number(response.headers.get("content-length") || 0) > limit) {
    await response.body?.cancel();
    throw new Error(tooLarge);
  }
  if (!response.body) throw new Error(empty);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error(tooLarge);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
