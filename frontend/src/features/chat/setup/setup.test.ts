import { createRoot, flush } from "solid-js";
import { beforeEach, expect, test, vi } from "vitest";

import type { ChatConversation } from "../../../api/types.gen";
import { resetAccountState } from "../../../lib/saved/account-reset";
import type { ChatModel } from "../../../queries/models/assistant";

const updateMutate = vi.fn();
const chatModels: ChatModel[] = [
  {
    id: "default-chat",
    name: "Default Chat",
    cloud: false,
    images: false,
    documents: false,
    reasoning: false,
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
    reasoning: false,
    member: false,
    unreviewed: false,
    disabled: false,
  },
];

vi.mock("../../../app/openers/handover", () => ({ handover: () => undefined }));
vi.mock("../../../queries/account/mcp", () => ({
  useMcpServers: () => ({ isSuccess: true, data: [] }),
}));
vi.mock("../../../queries/account/settings", () => ({
  hasPlugin: () => false,
  useMe: () => ({ data: undefined }),
  usePreferences: () => ({ data: {} }),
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

const { useSetup } = await import("./setup");

beforeEach(() => {
  resetAccountState();
  updateMutate.mockReset();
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
