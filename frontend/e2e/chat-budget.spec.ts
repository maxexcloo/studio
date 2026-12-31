import { expect, isPhone, test, unique } from "./fixtures";
import { createChat, log, openChat, toTop } from "./helpers-chat";

// Few runs of several pictures each, so the queue it shares with other specs stays short.
const CARDS = 24;
const EACH = 6;

// A long chat of results stays light on a slowed phone, with room to spare, so a later change
// can't quietly undo it: what the page holds on the way back to its start, and how long each event
// from the jobs running meanwhile holds the page.
test("A long chat of results stays light on a slowed phone", async ({
  page,
  request,
  browserName,
}) => {
  test.skip(!isPhone(page) || browserName !== "chromium", "Slowing the processor needs Chromium");
  test.setTimeout(180_000);
  const chat = await createChat(request, "Budget");
  const path = `/api/plugins/chat/conversations/${chat.id}`;
  for (let i = 0; i < CARDS; i++) {
    const args = { prompt: unique(`A heron at dawn ${i}`), models: ["fixture-image"], count: EACH };
    await request.post(`${path}/messages`, {
      data: { content: `fixture:tool generate ${JSON.stringify(args)}` },
    });
    await expect
      .poll(async () => (await (await request.get(path)).json()).conversation.status)
      .not.toBe("running");
  }
  await openChat(page, chat);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 2 });
  // Read back to the start: every message has its place, and only the cards near the reader and the
  // newest ones, which the thread follows, hold their tiles.
  const rows = log(page).locator("[data-message]");
  const tiles = log(page).locator("a[data-id]");
  const { messages } = await (await request.get(path)).json();
  // Opened, the thread rests at its end on six rows or a batch more, as its tiles beat the check for
  // room or not. On six it is short, and takes a jump that no input began for a change of its own size,
  // so a wheel's turn comes first, as a reader's does.
  const wheel = () =>
    rows.last().evaluate((row) => row.dispatchEvent(new WheelEvent("wheel", { bubbles: true })));
  await expect(async () => {
    await wheel();
    await toTop(page);
    await expect(rows).toHaveCount(messages.length, { timeout: 1000 });
    await expect(rows.first()).toContainText("A heron at dawn 0", { timeout: 1000 });
  }).toPass();
  await expect.poll(() => tiles.count()).toBeGreaterThanOrEqual(EACH);
  expect(await tiles.count()).toBeLessThan((CARDS * EACH) / 2);
  expect(await page.evaluate(() => document.getElementsByTagName("*").length)).toBeLessThan(6000);

  // The longest any server event's handling holds a frame (a long frame lists what ran in it).
  await page.evaluate(() => {
    const w = window as unknown as { longest: number };
    w.longest = 0;
    new PerformanceObserver((list) => {
      for (const frame of list.getEntries() as unknown as {
        scripts: { invoker: string; duration: number }[];
      }[])
        for (const script of frame.scripts)
          if (script.invoker.startsWith("EventSource."))
            w.longest = Math.max(w.longest, script.duration);
    }).observe({ type: "long-animation-frame" });
  });
  // Runs elsewhere send their events to every card in the chat.
  const jobs = await Promise.all(
    [1, 2, 3, 4].map(async (i) => {
      const response = await request.post("/api/jobs", {
        data: {
          kind: "image",
          model: "fixture-image",
          request: { prompt: unique(`A gum tree ${i}`) },
        },
      });
      return ((await response.json()) as { id: number }).id;
    }),
  );
  for (const id of jobs)
    await expect
      .poll(async () => (await (await request.get(`/api/jobs/${id}`)).json()).status, {
        timeout: 30_000,
      })
      .toBe("done");
  await page.waitForTimeout(500);
  const longest = await page.evaluate(() => (window as unknown as { longest: number }).longest);
  expect(longest).toBeLessThan(100);
});
