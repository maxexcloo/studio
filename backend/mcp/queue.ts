import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import {
  type QueueCancelAllResponse,
  type QueueJob,
  type QueueResponse,
  jobsInDispatchOrder,
  queuePromptGroup,
  queueSetGroup,
  terminalStatuses,
} from "../../shared/queue.ts";
import { clip } from "./controls.js";
import { mcpJson } from "./media-replies.ts";

const pageSize = 25;
const result = z.string().trim().min(1).max(200);
const queueInput = z.object({
  action: z.enum([
    "list",
    "pause",
    "resume",
    "cancel_all",
    "cancel",
    "cancel_waiting",
    "clear_failed",
    "retry",
    "clear",
    "move",
  ]),
  job_id: result.optional(),
  group_id: result.optional(),
  cursor: result.optional(),
  beside: result.optional(),
  after: z.boolean().optional(),
  position: z.number().int().min(0).max(999).optional(),
  scope: z.enum(["chat", "account"]).optional(),
});

type QueueAnswers = Partial<QueueCancelAllResponse> & {
  job?: Pick<QueueJob, "id" | "status">;
};
type QueueTool = {
  tool(
    server: McpServer,
    name: string,
    title: string,
    description: string,
    input: typeof queueInput.shape,
    action: (
      args: z.output<typeof queueInput>,
      signal: AbortSignal,
    ) => Promise<ReturnType<typeof mcpJson>>,
    annotations: { destructiveHint: boolean },
  ): unknown;
  server: McpServer;
  api(
    method: "GET" | "POST",
    route: string,
    body: unknown,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>>;
  chat: string;
  owned(value: string): Promise<string>;
  handles(ids: string[]): Record<string, string | undefined>;
  pageUrl(id: string): string;
};

function stopSummary(outcomes: QueueCancelAllResponse["outcomes"] = []) {
  const cancelled = outcomes.filter(
    ({ job, error }) => !error && job.status === "cancelled",
  ).length;
  const requested = outcomes.filter(
    ({ job, cancelRequested, error }) =>
      !error && cancelRequested && !terminalStatuses.has(job.status),
  ).length;
  const note = [
    outcomes.some(({ error }) => error)
      ? "Studio could not confirm some stops. Check the queue."
      : "",
    requested ? "Some jobs are still stopping and may finish and be saved." : "",
  ]
    .filter(Boolean)
    .join(" ");
  return {
    cancelled,
    ...(requested ? { cancel_requested: requested } : {}),
    ...(note ? { note } : {}),
  };
}

export function registerQueueTool({ tool, server, api, chat, owned, handles, pageUrl }: QueueTool) {
  tool(
    server,
    "queue",
    "manage queue",
    "Dispatch order. Move beside a job. cancel_all defaults to chat.",
    queueInput.shape,
    async ({ action, job_id, group_id, position, beside, after, cursor, scope }, signal) => {
      if (job_id && group_id) throw new Error("Pass job_id or group_id.");
      const single = !group_id && ["retry", "clear", "move"].includes(action);
      if (single !== Boolean(job_id))
        throw new Error(single ? `Pass job_id to ${action}.` : `${action} takes no job_id.`);
      if (
        (after !== undefined && !beside) ||
        (action !== "move" && (beside || position !== undefined))
      )
        throw new Error("beside, after and position are for move. after requires beside.");
      if (action === "move" && Boolean(beside) === (position !== undefined))
        throw new Error("Move beside a job, or pass position for a single job.");
      if (cursor && action !== "list") throw new Error("cursor is for list.");
      if (scope && action !== "cancel_all") throw new Error("scope is for cancel_all.");
      if (group_id) {
        if (action === "move" || action === "clear_failed") {
          if (!group_id.startsWith("set:") || group_id.length === 4)
            throw new Error(`Only sets can use ${action}. Use the set group_id from queue list.`);
          if (action === "move" && !beside)
            throw new Error("Move a set beside a waiting job in its dispatch group.");
          const set = encodeURIComponent(group_id.slice(4));
          const path = action === "move" ? "move" : "clear-failed";
          const move = beside ? { beside: await owned(beside), after: after ?? false } : {};
          return mcpJson({
            group_id,
            ...(await api("POST", `/api/queue/sets/${set}/${path}`, move, signal)),
          });
        }
        if (!["pause", "resume", "cancel", "cancel_waiting"].includes(action))
          throw new Error(
            "Choose pause, resume, cancel, cancel_waiting, move or clear_failed for a group.",
          );
        const path = action === "cancel_waiting" ? "cancel-waiting" : action;
        const answer = (await api(
          "POST",
          `/api/queue/groups/${encodeURIComponent(group_id)}/${path}`,
          {},
          signal,
        )) as QueueAnswers;
        return mcpJson({ group_id, ...(answer.outcomes ? stopSummary(answer.outcomes) : answer) });
      }
      if (action === "cancel" || action === "cancel_waiting")
        throw new Error("Pass group_id, or use the cancel tool for a single job.");
      if (action === "list") {
        const {
          jobs = [],
          paused,
          pausedGroups,
          queueOrder,
          queuePositions,
          queueMoveGroups,
          queueWorkers,
        } = (await api("GET", "/api/queue", undefined, signal)) as Partial<QueueResponse>;
        const listed = jobsInDispatchOrder(jobs, queueOrder);
        const start = cursor ? listed.findIndex(({ id }) => id === cursor) + 1 : 0;
        if (cursor && start === 0)
          throw new Error("The cursor left the queue. Call queue list without a cursor.");
        const end = start + pageSize;
        const page = listed.slice(start, end);
        const named = handles(page.map((job) => job.id));
        return mcpJson({
          paused: Boolean(paused?.mine),
          ...(paused?.all ? { paused_by_administrator: true } : {}),
          ...(pausedGroups?.length ? { paused_groups: pausedGroups } : {}),
          total: listed.length,
          ...(end < listed.length ? { cursor: page.at(-1)!.id } : {}),
          jobs: page.map((job) => ({
            ...(named[job.id] ? { ref: named[job.id] } : {}),
            job_id: job.id,
            status: job.status,
            ...(job.cancelling ? { cancelling: true } : {}),
            ...(job.operation ? { operation: job.operation } : {}),
            ...(job.reason ? { reason: clip(job.reason, 200) } : {}),
            kind: job.input?.kind || "image",
            ...(job.input?.prompt ? { prompt: clip(job.input.prompt, 120) } : {}),
            ...(job.queueSet || job.dream ? { group_id: queueSetGroup(job) } : {}),
            ...(job.queueBatch ? { prompt_group_id: queuePromptGroup(job) } : {}),
            ...(queuePositions?.[job.id] !== undefined ? { position: queuePositions[job.id] } : {}),
            ...(queueMoveGroups?.[job.id] ? { move_group: queueMoveGroups[job.id] } : {}),
            ...(queueWorkers?.[job.id] ? { worker: queueWorkers[job.id] } : {}),
            created_at: job.createdAt,
          })),
        });
      }
      if (action === "cancel_all") {
        const account = scope === "account";
        if (!account && !chat)
          throw new Error(
            'This chat sends no conversation id, so its own work can\'t be told apart. Pass scope "account" only if the user wants all their unfinished work stopped.',
          );
        const answer = (await api(
          "POST",
          "/api/queue/cancel-all",
          account ? {} : { conversationId: chat },
          signal,
        )) as QueueAnswers;
        return mcpJson({
          scope: account ? "account" : "chat",
          ...stopSummary(answer.outcomes),
        });
      }
      if (!job_id) {
        const route = action === "clear_failed" ? "clear-failed" : action;
        const answer = await api("POST", `/api/queue/${route}`, {}, signal);
        return mcpJson({ [action]: true, ...answer });
      }
      const id = await owned(job_id);
      const route = `/api/queue/${encodeURIComponent(id)}/${action}`;
      const move = beside
        ? { beside: await owned(beside), after: after ?? false }
        : action === "move"
          ? { to: position }
          : {};
      const answer = (await api("POST", route, move, signal)) as QueueAnswers;
      if (action !== "retry") return mcpJson({ job_id: id, [action]: true });
      const retried = answer.job?.id || id;
      const ref = handles([retried])[retried];
      return mcpJson({
        job_id: retried,
        ...(ref ? { ref } : {}),
        link: pageUrl(retried),
        status: answer.job?.status || "queued",
      });
    },
    { destructiveHint: true },
  );
}
