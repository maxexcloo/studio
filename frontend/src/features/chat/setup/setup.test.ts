import { createRoot, flush } from "solid-js";
import { beforeEach, expect, test, vi } from "vitest";

import type { ChatConversation } from "../../../api/types.gen";
import { resetAccountState } from "../../../lib/saved/account-reset";
import type { ChatModel } from "../../../queries/models/assistant";

const updateMutate = vi.fn();
let chatModels: ChatModel[] = [];
let prefsData: {
  chatInstructions?: string;
  chatPresets?: {
    name: string;
    model: string;
    thinking?: string;
    instructions?: string;
    variety?: string;
    enhance?: string;
    enhanceAddOns?: string[];
    servers?: string[];
    fallbackModel?: string;
    temperature?: number;
    topP?: number;
  }[];
} = {};

vi.mock("../../../app/openers/handover", () => ({ handover: () => undefined }));
vi.mock("../../../queries/account/mcp", () => ({
  useMcpServers: () => ({
    isSuccess: true,
    data: [
      { id: "srv-default", default: true },
      { id: "srv-extra", default: false },
    ],
  }),
}));
vi.mock("../../../queries/account/settings", () => ({
  hasPlugin: () => false,
  useMe: () => ({ data: undefined }),
  usePreferences: () => ({ data: prefsData }),
  useSavePreferences: () => ({ mutate: vi.fn() }),
}));
vi.mock("../../../queries/models/assistant", () => ({
  useChatModels: () => ({
    data: chatModels,
    isSuccess: true,
    isError: false,
    failureCount: 0,
  }),
  useTextModel: () => ({
    data: "default-chat",
    isSuccess: true,
    isError: false,
    failureCount: 0,
  }),
}));
vi.mock("../../models/chat-prefs", () => ({
  chatPrefs: { recent: [] },
  saveChatPrefs: vi.fn(),
}));
vi.mock("../conversation/queries", () => ({
  useUpdateChat: () => ({ mutate: updateMutate }),
}));
vi.mock("./queries", () => ({
  useSaveSharedPreset: () => ({ mutate: vi.fn() }),
  useSharedPresets: () => ({ data: [], isSuccess: true }),
}));

const { startAs, useSetup } = await import("./setup");

beforeEach(() => {
  resetAccountState();
  updateMutate.mockReset();
  prefsData = { chatInstructions: "Account instructions." };
  chatModels = [
    {
      id: "default-chat",
      name: "Default Chat",
      cloud: false,
      images: false,
      documents: false,
      thinking: [],
      thinkingInstead: {},
      member: false,
      unreviewed: false,
      disabled: false,
    },
    {
      id: "second-chat",
      name: "Second Chat",
      cloud: true,
      images: false,
      documents: false,
      thinking: [],
      thinkingInstead: {},
      member: false,
      unreviewed: false,
      disabled: false,
    },
  ];
});

test("New Chat starts on the last model picked in this session until Use Default or account reset", () => {
  const existing = { id: "chat-1", model: "default-chat" } as ChatConversation;
  const { openChat, freshChat, dispose } = createRoot((dispose) => ({
    openChat: useSetup(
      () => existing,
      () => false,
    ),
    freshChat: useSetup(
      () => undefined,
      () => true,
    ),
    dispose,
  }));
  try {
    expect(freshChat.model()).toBe("default-chat");
    expect(freshChat.modelDiffers()).toBe(false);

    // Picking a model in an existing chat remembers it for New Chat.
    openChat.pickModel("second-chat");
    flush();
    expect(updateMutate).toHaveBeenCalledWith({ id: "chat-1", change: { model: "second-chat" } });
    expect(freshChat.model()).toBe("second-chat");
    expect(freshChat.modelDiffers()).toBe(true);

    // Sending a New Chat clears per-chat drafts but keeps the session model for the next New Chat.
    freshChat.take().clear();
    flush();
    expect(freshChat.model()).toBe("second-chat");
    expect(freshChat.modelDiffers()).toBe(true);

    // Use Default lets go of the session model without touching saved defaults.
    freshChat.clearModel();
    flush();
    expect(freshChat.model()).toBe("default-chat");
    expect(freshChat.modelDiffers()).toBe(false);

    // Account reset forgets the session model.
    freshChat.pickModel("second-chat");
    flush();
    expect(freshChat.model()).toBe("second-chat");
    resetAccountState();
    flush();
    expect(freshChat.model()).toBe("default-chat");
  } finally {
    dispose();
  }
});

test("a chat carried on starts New Chat on its own model and settings", () => {
  const { fresh, dispose } = createRoot((dispose) => ({
    dispose,
    fresh: useSetup(
      () => undefined,
      () => true,
    ),
  }));
  startAs({
    id: "chat-1",
    model: "second-chat",
    variety: "high",
    servers: ["srv-extra"],
    enhanceAddOns: ["guides"],
  } as ChatConversation);
  flush();
  expect(fresh.model()).toBe("second-chat");
  expect(fresh.setup).toMatchObject({
    variety: "high",
    servers: ["srv-extra"],
    enhanceAddOns: ["guides"],
    // The chat had none, whatever new chats start with.
    instructions: "",
  });
  dispose();
});

test("a chat model turned off or unreviewed is dropped from the session pick", () => {
  const { freshChat, dispose } = createRoot((dispose) => ({
    freshChat: useSetup(
      () => undefined,
      () => true,
    ),
    dispose,
  }));
  try {
    freshChat.pickModel("second-chat");
    flush();
    expect(freshChat.model()).toBe("second-chat");
    expect(freshChat.modelDiffers()).toBe(true);

    // Turned off: New Chat drops it and falls back to the default text model.
    chatModels[1] = { ...chatModels[1]!, disabled: true };
    expect(freshChat.model()).toBe("default-chat");
    expect(freshChat.modelDiffers()).toBe(false);

    // Unreviewed: also dropped from the session pick.
    chatModels[1] = { ...chatModels[1]!, disabled: false, unreviewed: true };
    expect(freshChat.model()).toBe("default-chat");
    expect(freshChat.modelDiffers()).toBe(false);
  } finally {
    dispose();
  }
});

test("Use Default after picking a preset in New Chat clears all preset settings", () => {
  const preset = {
    name: "Brief Helper",
    model: "second-chat",
    thinking: "high",
    instructions: "Answer in one line.",
    variety: "low",
    enhance: "improve:tidy",
    enhanceAddOns: [],
    servers: ["srv-extra"],
    fallbackModel: "default-chat",
    temperature: 0.3,
    topP: 0.8,
  };
  prefsData = { chatInstructions: "Account instructions.", chatPresets: [preset] };
  chatModels.push({
    ...chatModels[1]!,
    id: "preset:own:Brief Helper",
    name: "Brief Helper",
    preset: { model: "second-chat", name: "Second Chat", everyone: false },
  });

  const { freshChat, dispose } = createRoot((dispose) => ({
    freshChat: useSetup(
      () => undefined,
      () => true,
    ),
    dispose,
  }));
  try {
    freshChat.pickModel("preset:own:Brief Helper");
    flush();
    expect(freshChat.model()).toBe("second-chat");
    expect(freshChat.setup.thinking).toBe("high");
    expect(freshChat.setup.instructions).toBe("Answer in one line.");
    expect(freshChat.setup.variety).toBe("low");
    expect(freshChat.setup.enhance).toBe("improve:tidy");
    expect(freshChat.setup.enhanceAddOns).toEqual([]);
    expect(freshChat.setup.servers).toEqual(["srv-extra"]);
    expect(freshChat.setup.temperature).toBe(0.3);
    expect(freshChat.setup.topP).toBe(0.8);
    expect(freshChat.setup.fallbackModel).toBe("default-chat");

    freshChat.clearModel();
    flush();
    expect(freshChat.model()).toBe("default-chat");
    expect(freshChat.modelDiffers()).toBe(false);
    expect(freshChat.setup.thinking).toBe("");
    expect(freshChat.setup.instructions).toBe("Account instructions.");
    expect(freshChat.setup.variety).toBe("");
    expect(freshChat.setup.enhance).toBe("");
    expect(freshChat.setup.enhanceAddOns).toBeUndefined();
    expect(freshChat.setup.servers).toEqual(["srv-default"]);
    expect(freshChat.setup.temperature).toBeUndefined();
    expect(freshChat.setup.topP).toBeUndefined();
    expect(freshChat.setup.fallbackModel).toBeUndefined();
  } finally {
    dispose();
  }
});
