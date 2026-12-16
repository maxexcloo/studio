import { useNavigate } from "@solidjs/router";
import { ArrowUp, Sparkles } from "lucide";
import { createSignal, Show, untrack } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { useAssistantModel } from "../../queries/composer";
import { hasPlugin, useMe } from "../../queries/settings";
import { ActionButton } from "../../ui/action-bar";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { TextArea } from "../../ui/text-field";
import { chatAbout } from "../chat/links";
import { type useItemActions } from "../gallery/actions";
import { askText } from "../gallery/dialogs";
import { drafts, requestChange, useReviewFirst } from "./change";

/**
 * The item's prompt over the actions: edit it and Generate runs the item again with it. Ask for a
 * Change has the assistant write a proposal into the field, named below it with Undo; Run queues it.
 * With Review Prompt off a change on an image queues at once.
 */
export function PromptField(props: {
  item: StoreMedia;
  actions: ReturnType<typeof useItemActions>;
  onDone: () => void;
}) {
  const navigate = useNavigate();
  const me = useMe();
  const writer = useAssistantModel();
  const review = useReviewFirst();
  const m = untrack(() => props.item);
  const kept = drafts.get(m.id);
  const [text, setText] = createSignal(kept?.text ?? m.prompt);
  const [proposal, setProposal] = createSignal(kept?.proposal);
  const [asking, setAsking] = createSignal(false);
  const changed = () => !!text().trim() && (!!proposal() || text().trim() !== m.prompt.trim());
  const remember = (t: string, p = proposal()) => drafts.set(m.id, { text: t, proposal: p });
  const edit = (v: string) => {
    setText(v);
    remember(v);
  };
  const generate = () => {
    if (!changed()) return;
    // A written proposal or the sent prompt runs as it stands.
    const written = !!proposal() || text().trim() === m.settings.sent;
    props.actions.again(m, {
      prompt: text().trim(),
      ...(proposal() && { seed: m.settings.seed }),
      ...(written && { enhance: "off" }),
    });
    drafts.delete(m.id);
    props.onDone();
  };
  const undo = () => {
    setText(proposal()?.before ?? m.prompt);
    setProposal();
    drafts.delete(m.id);
  };
  const send = async (change: string) => {
    if (!writer()) return;
    setAsking(true);
    try {
      const out = await requestChange(m, { change }, writer()!, review.first(), text());
      if (!out) return;
      setProposal(out.proposal);
      setText(out.text);
      remember(out.text, out.proposal);
    } catch {
      // The shared failure toast reports it.
    } finally {
      setAsking(false);
    }
  };
  const tools = () => {
    const chat = hasPlugin(me, "chat") && !!writer();
    const actions = [
      ...(chat
        ? [
            {
              label: "Ask for a Change…",
              disabled: asking(),
              onSelect: () =>
                askText({
                  title: "Ask for a Change",
                  label: "Change",
                  action: "Recreate",
                  placeholder: "Make it night, keep the framing",
                  long: true,
                  run: (t) => void send(t),
                }),
            },
            {
              label: "Chat About This",
              onSelect: () => {
                chatAbout(m);
                navigate("/chat");
              },
            },
          ]
        : []),
      ...(proposal() ? [{ label: "Undo", onSelect: undo }] : []),
      ...(m.settings.sent && text().trim() !== m.settings.sent
        ? [{ label: "Use Sent Prompt", onSelect: () => edit(m.settings.sent!) }]
        : []),
    ];
    return [
      ...(chat
        ? [{ label: "Review Prompt", checked: review.first(), onSelect: review.toggle }]
        : []),
      ...actions.map((x, i) => ({ ...x, divider: chat && i === 0 })),
    ];
  };
  return (
    <div class="pointer-events-auto flex w-full max-w-3xl flex-col nest-bar bg-chrome pl-4 text-white">
      <div class="flex items-end gap-1">
        <TextArea
          label="Prompt"
          value={text()}
          onChange={edit}
          placeholder="Prompt…"
          rows={1}
          enterkeyhint="send"
          class="max-h-32 border-0! bg-transparent! px-0! py-2 text-sm text-white shadow-none!"
          ref={(el) => requestAnimationFrame(() => el.focus())}
          onKeyDown={(e) => {
            // Shortcuts skip text fields, so Escape leaves the prompt here.
            if (e.key === "Escape" && !e.isComposing) return props.onDone();
            if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
            e.preventDefault();
            generate();
          }}
        />
        <Show when={tools().length}>
          <Menu
            label="Prompt Tools"
            placement="top-end"
            items={tools()}
            trigger={(p) => (
              <ActionButton {...p} label="Prompt Tools">
                <Show when={asking()} fallback={<Icon of={Sparkles} />}>
                  <Spinner />
                </Show>
              </ActionButton>
            )}
          />
        </Show>
        <ActionButton
          label={proposal() ? "Run" : "Generate"}
          on={changed()}
          disabled={!changed() || asking()}
          onClick={generate}
        >
          <Icon of={ArrowUp} />
        </ActionButton>
      </div>
      <Show when={proposal()}>
        {(p) => <p class="truncate px-1 pb-2 text-xs text-white/60">{p().summary}</p>}
      </Show>
    </div>
  );
}
