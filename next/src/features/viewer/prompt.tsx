import { useNavigate } from "@solidjs/router";
import { ArrowUp, Sparkles } from "lucide";
import { createSignal, Show, untrack } from "solid-js";
import { toast } from "solid-sonner";

import { api } from "../../api/client";
import type { Media } from "../../api/media";
import { paramsOf } from "../../api/media";
import { persisted } from "../../lib/persisted";
import { useChatModels } from "../../queries/chat";
import { askAssistant } from "../../queries/composer";
import { hasPlugin, useMe, useWorkDefaults } from "../../queries/settings";
import { ActionButton } from "../../ui/action-bar";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { TextArea } from "../../ui/text-field";
import { chatAbout } from "../chat/links";
import { summarise } from "../composer/proposal";
import { noop, type useItemActions } from "../gallery/actions";
import { askText } from "../gallery/dialogs";

type Proposal = { before: string; summary: string };
const [review, saveReview] = persisted("viewer-review", { first: true });
// Each item keeps its edit and proposal while the viewer steps away and back.
const drafts = new Map<number, { text: string; proposal?: Proposal }>();

/**
 * The item's prompt over the actions: edit it and Generate runs the item again with it. Ask for a
 * Change has the assistant write a proposal into the field, named below it with Undo; Run queues it.
 * With Review Prompt off a change on an image queues at once.
 */
export function PromptField(props: {
  item: Media;
  actions: ReturnType<typeof useItemActions>;
  onDone: () => void;
}) {
  const navigate = useNavigate();
  const me = useMe(),
    work = useWorkDefaults(),
    models = useChatModels();
  const m = untrack(() => props.item);
  const kept = drafts.get(m.id);
  const [text, setText] = createSignal(kept?.text ?? m.prompt);
  const [proposal, setProposal] = createSignal(kept?.proposal);
  const [asking, setAsking] = createSignal(false);
  const changed = () => !!text().trim() && (!!proposal() || text().trim() !== m.prompt.trim());
  const writer = () =>
    models.data?.find((x) => x.id === work.data?.textModel)?.id ?? models.data?.[0]?.id;
  const remember = (t: string, p = proposal()) => drafts.set(m.id, { text: t, proposal: p });
  const edit = (v: string) => {
    setText(v);
    remember(v);
  };
  const generate = () => {
    if (!changed()) return;
    props.actions.again(m, {
      prompt: text().trim(),
      ...(proposal() && { seed: paramsOf(m).seed }),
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
    if (!review.first && m.kind === "image") {
      await api
        .request("POST /api/plugins/chat/edit", {
          body: { change, id: m.id, mode: "recreate", model: writer() },
        })
        .then(() => toast("Change queued"), noop);
      return;
    }
    setAsking(true);
    try {
      const out = await askAssistant({
        action: "ask-change",
        model: writer()!,
        generationModel: m.model,
        mode: "recreate",
        prompt: m.prompt,
        change,
      });
      const next = out.patch?.prompt;
      if (typeof next !== "string" || !next.trim() || next.trim() === m.prompt.trim())
        return void toast.error(`That change doesn't alter what the ${m.kind} shows.`);
      const p = { before: text(), summary: summarise(m.prompt, next) };
      setProposal(p);
      setText(next);
      remember(next, p);
    } catch {
      // The shared failure toast reports it.
    } finally {
      setAsking(false);
    }
  };
  const tools = () => [
    ...(proposal() ? [{ label: "Undo", onSelect: undo }] : []),
    ...(hasPlugin(me, "chat") && writer()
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
          {
            divider: true,
            label: "Review Prompt",
            checked: review.first,
            onSelect: () => saveReview({ first: !review.first }),
          },
        ]
      : []),
  ];
  return (
    <div class="pointer-events-auto flex w-full max-w-3xl flex-col rounded-3xl bg-[#121212] p-1 pl-4 text-white">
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
