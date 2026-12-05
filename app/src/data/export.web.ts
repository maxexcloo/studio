// Exports chosen media as one ZIP: the browser downloads it from Studio with the session cookie,
// so there is no file to share afterwards.
import { api } from "studio-web";

export async function exportZip(ids: number[]): Promise<string | undefined> {
  const href = api.url("GET /api/gallery/export", { query: { ids: ids.join(",") } });
  Object.assign(document.createElement("a"), { download: "", href }).click();
  return undefined;
}
