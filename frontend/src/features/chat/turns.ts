// Changing a conversation's turns: stopping the running reply, regenerating the last one and
// editing a message to resend from it, each on the composer's model. Their events update the thread.
import { useMutation } from "@tanstack/react-query";
import { api } from "studio-web";

export const useStopReply = () =>
  useMutation({
    mutationFn: (id: string) =>
      api.request("POST /api/plugins/chat/conversations/{id}/stop", { params: { id } }),
  });

export const useRegenerate = () =>
  useMutation({
    mutationFn: ({ id, model }: { id: string; model?: string }) =>
      api.request("POST /api/plugins/chat/conversations/{id}/regenerate", {
        body: { allowGeneration: true, model },
        params: { id },
      }),
  });

export const useEditMessage = () =>
  useMutation({
    meta: { inlineError: true },
    mutationFn: ({
      content,
      id,
      images,
      message,
      model,
    }: {
      content: string;
      id: string;
      images?: number[];
      message: number;
      model?: string;
    }) =>
      api.request("PUT /api/plugins/chat/conversations/{id}/messages/{messageId}", {
        body: { allowGeneration: true, content, images, model },
        params: { id, messageId: String(message) },
      }),
  });
