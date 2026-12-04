// The bar's chat mode, faked: replies come from a canned model that generates when asked.
import type { JobSettings } from "@/media/jobs";

import { generate } from "./results";
import { type Message, post } from "./session";

let serial = 0;
const nextId = () => `message-${++serial}`;
const WANTS_MEDIA =
  /\b(make|draw|show|create|generate|imagine|render|paint|picture|image|video)\b/i;

/**
 * The bar's chat mode: a model that answers and, when asked, generates. The reply's box and its
 * work are placed at once, so nothing moves when the text arrives.
 */
export function say(text: string, settings: JobSettings) {
  const subject =
    text.replace(WANTS_MEDIA, "").replace(/^\W+/, "").trim() || "a quiet harbour at dawn";
  const prompt = `${subject}, soft rim light, 35 mm film grain`;
  const generates = WANTS_MEDIA.test(text);
  const jobId = generates ? generate(prompt, { ...settings, count: 2 }) : undefined;
  const created = Date.now();
  const reply: Message = {
    created,
    id: nextId(),
    pending: true,
    role: "model",
    text: generates
      ? `Here are two takes on “${subject}”, one literal and one looser. Tap either to keep going.`
      : `I would try “${prompt}”. Ask me to make it and I will.`,
  };
  post(reply, { created, id: nextId(), role: "user", text });
  setTimeout(() => post({ ...reply, pending: false }), 700);
  return jobId;
}
