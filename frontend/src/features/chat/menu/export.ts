import type { ChatConversation, StoreMedia } from "../../../api/types.gen";
import { assistantQueries } from "../../../data/prompts/assistant";
import { queryClient } from "../../../queries/client/client";
import { toolOutcome } from "../answers/tools";
import { askedBy } from "../calls/call";
import { readWhole } from "../conversation/cache";
import { chatResults } from "../conversation/queries";

const PAGES: Record<string, string> = { image: "images", video: "videos", audio: "audio" };
const link = (m: Pick<StoreMedia, "id" | "kind">) =>
  `[${m.kind[0]!.toUpperCase()}${m.kind.slice(1)} ${m.id}](${location.origin}/${PAGES[m.kind] ?? "images"}/${m.id})`;

/** The chat's shown branch as Markdown: each message under who wrote it, a reply under its model, Studio media as links. */
async function chatMarkdown(c: ChatConversation) {
  const [thread, models, results] = await Promise.all([
    readWhole(queryClient, c.id),
    queryClient.fetchQuery(assistantQueries.models()),
    queryClient.fetchQuery(chatResults(c.id)),
  ]);
  const name = (id = "") =>
    (models.data as { id?: string; name?: string }[] | null)?.find((m) => m?.id === id)?.name ||
    id ||
    "Assistant";
  const out = [`# ${c.title}`];
  if (results.ids?.length)
    out.push(
      `Pictures and videos it made: ${location.origin}/images?origin=chat&origin-ref=${c.id}`,
    );
  let speaker = "";
  for (const m of thread.messages ?? []) {
    if (m.queue) continue;
    const media =
      m.role === "tool"
        ? toolOutcome(m.content).media
        : (m.images ?? []).map((id) => ({ id, kind: "image" }));
    // A question shows under the reply's text, as the next message answers it.
    const text =
      m.role === "tool"
        ? ""
        : [
            (m.content ?? "").trim(),
            ...(m.tool_calls ?? []).map((c) => askedBy(c.function.name, c.function.arguments)),
          ]
            .filter(Boolean)
            .join("\n\n");
    if (!text && !media.length) continue;
    const who = m.role === "user" ? "You" : name(m.stats?.model ?? c.model);
    if (who !== speaker && m.role !== "tool") out.push(`## ${who}`);
    if (m.role !== "tool") speaker = who;
    if (text) out.push(text);
    if (media.length) out.push(media.map((x) => `- ${link(x)}`).join("\n"));
  }
  return `${out.join("\n\n")}\n`;
}

/** Downloads the chat as a Markdown file named for its title. */
export async function exportChat(c: ChatConversation) {
  const file = new Blob([await chatMarkdown(c)], { type: "text/markdown" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file);
  a.download = `${c.title.replace(/[\\/:*?"<>|]+/g, " ").trim() || "Chat"}.md`;
  a.click();
  URL.revokeObjectURL(a.href);
}
