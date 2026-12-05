// Exports chosen media as one ZIP into the app's cache and returns the file for the share sheet,
// whose Save to Files keeps it.
import { Directory, File, Paths } from "expo-file-system";
import { api, mediaSource } from "studio-web";

export async function exportZip(ids: number[]): Promise<string | undefined> {
  const { headers, uri } = mediaSource(
    api.url("GET /api/gallery/export", { query: { ids: ids.join(",") } }),
  );
  const folder = new Directory(Paths.cache, "exports");
  folder.create({ idempotent: true, intermediates: true });
  const zip = await File.downloadFileAsync(uri, new File(folder, "Studio Export.zip"), {
    headers,
    idempotent: true,
  });
  return zip.uri;
}
