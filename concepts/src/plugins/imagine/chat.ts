// The bar's chat mode, faked: replies come from a canned model that generates when asked.
import { generate, type Message, post, type Settings } from "./jobs";

let serial = 0;
const nextId = () => `message-${++serial}`;
const WANTS_MEDIA =
  /\b(make|draw|show|create|generate|imagine|render|paint|picture|image|video)\b/i;

/**
 * The bar's chat mode: a model that answers and, when asked, generates. The reply's box and its
 * work are placed at once, so nothing moves when the text arrives.
 */
export function say(text: string, settings: Settings) {
  const subject =
    text.replace(WANTS_MEDIA, "").replace(/^\W+/, "").trim() || "a quiet harbour at dawn";
  const prompt = `${subject}, soft rim light, 35 mm film grain`;
  const generates = WANTS_MEDIA.test(text);
  const runId = generates ? generate({ prompt, settings: { ...settings, count: 2 } }) : undefined;
  const reply: Message = {
    id: nextId(),
    pending: true,
    role: "model",
    text: generates
      ? `Here are two takes on “${subject}”, one literal and one looser. Tap either to keep going.`
      : `I would try “${prompt}”. Ask me to make it and I will.`,
    type: "message",
  };
  const user: Message = { id: nextId(), role: "user", text, type: "message" };
  post(reply, user);
  setTimeout(() => post({ ...reply, pending: false }), 700);
  return runId;
}
