import { createSignal } from "solid-js";

import type { ChatConversation, StoreChatPreset } from "../../../api/types.gen";
import { handover } from "../../../app/openers/handover";
import { useMcpServers } from "../../../queries/account/mcp";
import {
  hasPlugin,
  useMe,
  usePreferences,
  useSavePreferences,
} from "../../../queries/account/settings";
import { ready } from "../../../queries/client/client";
import { offered } from "../../../queries/models/models";
import { chatPrefs, saveChatPrefs } from "../../models/chat-prefs";
import { type Preset, presetId } from "../../models/chat-presets";
import { type ChatChange, useUpdateChat } from "../conversation/queries";
import { useChatModel } from "./chat-model";
import {
  activePreset,
  changeTo,
  type Extras,
  extrasOf,
  mergePresets,
  offeredPresets,
  type Setup,
  setupOf,
  withPreset,
} from "./presets";
import { useSaveSharedPreset, useSharedPresets } from "./queries";

/**
 * What the open chat answers with, and changing it: a chat's own as Studio has it, and a new chat's
 * here until it is made. `fresh` says a new chat is open.
 */
export function useSetup(conversation: () => ChatConversation | undefined, fresh: () => boolean) {
  // A new chat's picked model is its own: the next one starts on the text model again.
  const [freshModel, setFreshModel] = createSignal<string>();
  const {
    known,
    model,
    preset: standard,
    readsImages,
    readsDocuments,
  } = useChatModel(conversation, freshModel);
  const update = useUpdateChat();
  const prefs = usePreferences();
  const savePrefs = useSavePreferences();
  // A new chat keeps its Thinking, Tools, Variety, Enhance and Standing Instructions until it's made; its
  // instructions start as the account's Chat Instructions, as the server's do, and all of them as
  // the preset's where Studio's text model is one.
  const [freshThinking, setFreshThinking] = createSignal<string>();
  const [freshVariety, setFreshVariety] = createSignal<string>();
  const [freshAddOns, setFreshAddOns] = createSignal<string[]>();
  const [freshExtras, setFreshExtras] = createSignal<Extras>();
  const [pickedServers, setFreshServers] = createSignal<string[]>();
  // Until picked, a new chat's servers are those ticked for new chats.
  const me = useMe();
  const servers = useMcpServers(() => hasPlugin(me, "mcp"));
  const freshServers = () =>
    pickedServers() ??
    starting()?.servers ??
    (servers.isSuccess ? (servers.data ?? []).filter((s) => s.default).map((s) => s.id) : []);
  const [freshInstructions, setFreshInstructions] = createSignal<string>();
  // A new chat's characters start as those it was handed.
  const [freshCharacters, setFreshCharacters] = createSignal<number[]>(
    () => handover()?.characters ?? [],
  );
  const change = (c: ChatChange) => {
    const open = conversation();
    return open && update.mutate({ id: open.id, change: c });
  };
  const rememberModel = (id: string) => {
    if (fresh()) setFreshModel(id);
    saveChatPrefs({ recent: [id, ...chatPrefs.recent.filter((r) => r !== id)].slice(0, 5) });
  };
  const sharedPresets = useSharedPresets();
  const saveShared = useSaveSharedPreset();
  const presets = () => mergePresets(prefs.data?.chatPresets, ready(sharedPresets));
  const named = (id?: string) => presets().find((p) => presetId(p) === id);
  // The setup a new chat starts with where Studio's text model is a preset, until a model is picked.
  const starting = () => {
    const p = fresh() ? named(standard()) : undefined;
    return p && setupOf(p);
  };

  const extras = () => extrasOf(conversation() ?? freshExtras() ?? starting() ?? {});
  // The chat's model and settings, a new chat's until it is made; each is read by itself, so only
  // what needs the model waits for the model list.
  const setup: Setup = {
    get model() {
      return model();
    },
    get thinking() {
      const open = conversation();
      return open ? (open.thinking ?? "") : (freshThinking() ?? starting()?.thinking ?? "");
    },
    get instructions() {
      const open = conversation();
      return open
        ? (open.instructions ?? "")
        : (freshInstructions() ?? starting()?.instructions ?? prefs.data?.chatInstructions ?? "");
    },
    get variety() {
      const open = conversation();
      return open ? (open.variety ?? "") : (freshVariety() ?? starting()?.variety ?? "");
    },
    get servers() {
      const open = conversation();
      return open ? (open.servers ?? []) : freshServers();
    },
    get enhanceAddOns() {
      const open = conversation();
      return open
        ? (open.enhanceAddOns ?? undefined)
        : (freshAddOns() ?? starting()?.enhanceAddOns);
    },
    get fallbackModel() {
      return extras().fallbackModel;
    },
    get temperature() {
      return extras().temperature;
    },
    get topP() {
      return extras().topP;
    },
  };
  const applyPreset = (p: Preset) => {
    const own = setupOf(p);
    rememberModel(own.model);
    if (conversation()) return change(changeTo(own));
    setFreshThinking(own.thinking);
    setFreshInstructions(own.instructions);
    setFreshVariety(own.variety);
    setFreshAddOns(own.enhanceAddOns);
    setFreshServers(own.servers);
    setFreshExtras(extrasOf(own));
  };
  return {
    known,
    model,
    readsImages,
    readsDocuments,
    setup,
    characters: () => {
      const open = conversation();
      return open ? (open.characters ?? []) : freshCharacters();
    },
    /** The preset the chat matches. */
    preset: () => activePreset(presets(), setup),
    /** The presets whose model may be picked. */
    presets: () => offeredPresets(presets(), offered(known(), model())).map((p) => p.preset),
    applyPreset,
    savePreset: (preset: StoreChatPreset, everyone: boolean) =>
      everyone
        ? saveShared.mutate({ preset })
        : savePrefs.mutate({ chatPresets: withPreset(prefs.data?.chatPresets, preset) }),
    pickModel: (id: string) => {
      const p = named(id);
      if (p) return applyPreset(p);
      rememberModel(id);
      setFreshExtras({});
      // Another model leaves behind what only a preset sets.
      change({ model: id });
    },
    setThinking: (thinking: string) =>
      conversation() ? change({ thinking }) : setFreshThinking(thinking),
    setInstructions: (instructions: string) =>
      conversation() ? change({ instructions }) : setFreshInstructions(instructions),
    setVariety: (variety: string) =>
      conversation() ? change({ variety }) : setFreshVariety(variety),
    /** Sets the chat's own Enhance add-ons, or has it follow the account's again. */
    setAddOns: (enhanceAddOns?: string[]) =>
      conversation()
        ? change(enhanceAddOns ? { enhanceAddOns } : { enhanceDefault: true })
        : setFreshAddOns(enhanceAddOns),
    setServers: (servers: string[]) =>
      conversation() ? change({ servers }) : setFreshServers(servers),
    setCharacters: (characters: number[]) =>
      conversation() ? change({ characters }) : setFreshCharacters(characters),
    /** What a new chat is made with, then `clear` for the next one, or `putBack` where Studio refuses it. */
    take: () => {
      const initialCharacters = freshCharacters();
      const initial = {
        addOns: freshAddOns(),
        extras: freshExtras(),
        instructions: freshInstructions(),
        model: freshModel(),
        servers: pickedServers(),
        thinking: freshThinking(),
        variety: freshVariety(),
      };
      const setFresh = (to: Partial<typeof initial>, kept: number[]) => {
        setFreshModel(to.model);
        setFreshThinking(to.thinking);
        setFreshVariety(to.variety);
        setFreshAddOns(to.addOns);
        setFreshExtras(to.extras);
        setFreshServers(to.servers);
        setFreshInstructions(to.instructions);
        setFreshCharacters(kept);
      };
      const own: ChatChange = {
        ...(Object.values(extras()).some((v) => v !== undefined) && extras()),
        ...(setup.thinking && { thinking: setup.thinking }),
        ...(setup.variety && { variety: setup.variety }),
        ...(setup.enhanceAddOns && { enhanceAddOns: setup.enhanceAddOns }),
        ...(freshServers().length && { servers: freshServers() }),
        ...(initialCharacters.length && { characters: initialCharacters }),
        ...((freshInstructions() !== undefined || starting()) && {
          instructions: setup.instructions,
        }),
      };
      return {
        own,
        clear: () => setFresh({}, []),
        putBack: () => setFresh(initial, initialCharacters),
      };
    },
  };
}
