import { existsSync, readFileSync } from "node:fs";
import https from "node:https";

import type { RuntimePodLog } from "../../shared/runtime.ts";
import { RuntimeUnavailable } from "./controller.ts";
import { parseUpscaleEngines, upscaleEnginesKey } from "./workloads.ts";

export interface Deployment {
  namespace: string;
  deployment: string;
}
/** What the cluster reports for one deployment and the pods its selector matches. */
export interface DeploymentState {
  replicas: number;
  ready: number;
  /** Pods that still exist, terminating ones included: they hold their GPU claims until gone. */
  pods: number;
  /** Why a pod is not ready yet, such as an unschedulable GPU claim or an image pull failure. */
  reason?: string;
}
/** Answers JSON parsed, and anything else (such as a pod log) as its text. */
export type KubernetesRequest = (
  method: "GET" | "PATCH" | "POST" | "DELETE",
  path: string,
  body?: unknown,
) => Promise<{ status: number; body: unknown }>;

const serviceAccount = "/var/run/secrets/kubernetes.io/serviceaccount";

/** In-cluster access with the pod's service account; the token is reread for each call as it rotates. */
export function inClusterRequest(
  environment: Record<string, string | undefined>,
  directory = serviceAccount,
): KubernetesRequest {
  const host = environment.KUBERNETES_SERVICE_HOST;
  if (!host || !existsSync(`${directory}/token`))
    throw new Error(
      "STUDIO_KUBERNETES_NAMESPACES needs Studio's in-cluster service account token (automountServiceAccountToken) or STUDIO_KUBERNETES_URL.",
    );
  const ca = readFileSync(`${directory}/ca.crt`);
  return (method, path, body) =>
    new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const request = https.request(
        {
          host,
          port: environment.KUBERNETES_SERVICE_PORT,
          path,
          method,
          ca,
          timeout: 15_000,
          headers: {
            Accept: "application/json, */*",
            Authorization: `Bearer ${readFileSync(`${directory}/token`, "utf8").trim()}`,
            ...(payload ? { "Content-Type": contentType(method) } : {}),
          },
        },
        (response) => {
          let text = "";
          response.setEncoding("utf8");
          response.on("data", (chunk) => (text += chunk));
          response.on("end", () =>
            resolve({
              status: response.statusCode ?? 0,
              body: parse(text, response.headers["content-type"]),
            }),
          );
          response.on("error", reject);
        },
      );
      request.on("timeout", () => request.destroy(new Error("timeout")));
      request.on("error", reject);
      request.end(payload);
    });
}

/** A plain HTTP API address, such as `kubectl proxy` during local development. */
export function urlRequest(base: string, fetchImpl: typeof fetch = fetch): KubernetesRequest {
  const root = base.replace(/\/+$/, "");
  return async (method, path, body) => {
    const response = await fetchImpl(`${root}${path}`, {
      method,
      headers: {
        Accept: "application/json, */*",
        ...(body === undefined ? {} : { "Content-Type": contentType(method) }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    return {
      status: response.status,
      body: parse(await response.text(), response.headers.get("content-type")),
    };
  };
}

/** Patches merge; posts create. */
const contentType = (method: string) =>
  method === "PATCH" ? "application/merge-patch+json" : "application/json";

function parse(text: string, type?: string | null) {
  if (!type?.includes("json")) return text;
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return {};
  }
}

interface Pod {
  metadata?: {
    name?: string;
    uid?: string;
    deletionTimestamp?: string;
    labels?: Record<string, string>;
  };
  spec?: { containers?: { name: string }[] };
  status?: {
    phase?: string;
    conditions?: {
      type: string;
      status: string;
      reason?: string;
      message?: string;
    }[];
    containerStatuses?: {
      name?: string;
      ready?: boolean;
      restartCount?: number;
      state?: { waiting?: { reason?: string; message?: string } };
    }[];
  };
}

interface LabelSelector {
  matchLabels?: Record<string, string>;
  matchExpressions?: {
    key: string;
    operator: "In" | "NotIn" | "Exists" | "DoesNotExist";
    values?: string[];
  }[];
}
const brief = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 240);

/** The first reason a pod is not running yet, in the words Kubernetes gives. */
function podReason(pod: Pod) {
  if (pod.metadata?.deletionTimestamp) return "Stopping.";
  const unscheduled = pod.status?.conditions?.find(
    (condition) => condition.type === "PodScheduled" && condition.status === "False",
  );
  if (unscheduled)
    return brief(
      `Waiting for a GPU: ${unscheduled.message || unscheduled.reason || "not scheduled yet"}`,
    );
  const waiting = pod.status?.containerStatuses?.find((status) => status.state?.waiting)?.state
    ?.waiting;
  if (waiting?.reason && waiting.reason !== "ContainerCreating")
    return brief(`${waiting.reason}${waiting.message ? `: ${waiting.message}` : ""}`);
  return pod.status?.phase === "Running" ? "Loading." : "Starting.";
}

/** Reads and scales only the workloads Studio found at start (runtime/workloads.ts). */
export class KubernetesEngine {
  private request: KubernetesRequest;

  constructor(request: KubernetesRequest) {
    this.request = request;
  }

  private async call(target: Deployment, method: "GET" | "PATCH", path: string, body?: unknown) {
    let response: Awaited<ReturnType<KubernetesRequest>>;
    try {
      response = await this.request(method, path, body);
    } catch {
      throw new RuntimeUnavailable("The Kubernetes API is unavailable.");
    }
    const where = `${target.namespace}/${target.deployment}`;
    if (response.status === 401)
      throw new RuntimeUnavailable("Kubernetes refused Studio's service account token.");
    if (response.status === 403)
      throw new RuntimeUnavailable(
        `Studio's service account may not ${method === "GET" ? "read" : "scale"} ${where}; apply Studio's runtime role in ${target.namespace}.`,
      );
    if (response.status === 404)
      throw new RuntimeUnavailable(`Kubernetes has no deployment ${where}.`);
    if (response.status < 200 || response.status >= 300)
      throw new RuntimeUnavailable(`Kubernetes returned HTTP ${response.status} for ${where}.`);
    return response.body as Record<string, any>;
  }

  /** The deployment and the pods its selector matches, terminating ones included. */
  private async pods(target: Deployment) {
    const namespace = encodeURIComponent(target.namespace);
    const deployment = await this.call(
      target,
      "GET",
      `/apis/apps/v1/namespaces/${namespace}/deployments/${encodeURIComponent(target.deployment)}`,
    );
    const selector: LabelSelector = deployment.spec?.selector ?? {};
    const requirements = [
      ...Object.entries(selector.matchLabels ?? {}).map(([key, value]) => `${key}=${value}`),
      ...(selector.matchExpressions ?? []).map(({ key, operator, values }) => {
        switch (operator) {
          case "In":
            return `${key} in (${values!.join(",")})`;
          case "NotIn":
            return `${key} notin (${values!.join(",")})`;
          case "Exists":
            return key;
          case "DoesNotExist":
            return `!${key}`;
        }
      }),
    ];
    if (!requirements.length)
      throw new RuntimeUnavailable(
        `Deployment ${target.namespace}/${target.deployment} has no label selector.`,
      );
    const pods = ((
      await this.call(
        target,
        "GET",
        `/api/v1/namespaces/${namespace}/pods?labelSelector=${encodeURIComponent(requirements.join(","))}`,
      )
    ).items ?? []) as Pod[];
    return { deployment, pods };
  }

  async state(target: Deployment): Promise<DeploymentState> {
    const { deployment, pods } = await this.pods(target);
    const replicas = Number(deployment.spec?.replicas ?? 0);
    const ready = Number(deployment.status?.readyReplicas ?? 0);
    const waiting = replicas > ready || pods.some((pod) => pod.metadata?.deletionTimestamp);
    const pod = pods.find((item) => !item.metadata?.deletionTimestamp) ?? pods[0];
    const reason = waiting && pod ? podReason(pod) : undefined;
    return {
      replicas,
      ready,
      pods: pods.length,
      ...(reason ? { reason } : {}),
    };
  }

  async upscaleState(target: Deployment) {
    const { deployment, pods } = await this.pods(target);
    const active = pods.filter((pod) => !pod.metadata?.deletionTimestamp);
    const declared = deployment.metadata?.annotations?.[upscaleEnginesKey];
    const engines =
      declared === undefined
        ? active.map((pod) => pod.metadata?.labels?.[upscaleEnginesKey])
        : [declared];
    return {
      engines: [...new Set(engines.flatMap(parseUpscaleEngines))].sort(),
      podRevision: active
        .map(({ metadata, status }) =>
          JSON.stringify([
            metadata?.uid ?? metadata?.name,
            status?.containerStatuses
              ?.map(({ name, ready, restartCount }) => `${name}:${ready}:${restartCount}`)
              .sort(),
          ]),
        )
        .sort()
        .join("\n"),
    };
  }

  /**
   * The last `lines` of each pod's first container, timestamped; the previous container's when it
   * restarted and the current one has logged nothing yet. A pod that hasn't started has no lines.
   */
  async logs(target: Deployment, lines: number): Promise<RuntimePodLog[]> {
    const { pods } = await this.pods(target);
    return this.podLogs(target.namespace, pods, lines);
  }

  /** The same for a Job's pods, such as a benchmark's. */
  async jobLogs(namespace: string, job: string, lines: number): Promise<RuntimePodLog[]> {
    const selector = encodeURIComponent(`batch.kubernetes.io/job-name=${job}`);
    let response: Awaited<ReturnType<KubernetesRequest>>;
    try {
      response = await this.request(
        "GET",
        `/api/v1/namespaces/${encodeURIComponent(namespace)}/pods?labelSelector=${selector}`,
      );
    } catch {
      throw new RuntimeUnavailable("The Kubernetes API is unavailable.");
    }
    const pods = ((response.body as Record<string, any>)?.items ?? []) as Pod[];
    return this.podLogs(namespace, response.status === 200 ? pods : [], lines);
  }

  private podLogs(namespace: string, pods: Pod[], lines: number): Promise<RuntimePodLog[]> {
    return Promise.all(
      pods.map(async (pod) => {
        const name = pod.metadata?.name ?? "";
        const container = pod.spec?.containers?.[0]?.name ?? "";
        const restarts =
          pod.status?.containerStatuses?.find((item) => item.name === container)?.restartCount ?? 0;
        const read = (previous: boolean) => this.log(namespace, name, container, lines, previous);
        let text = await read(false);
        const previous = !text && restarts > 0;
        if (previous) text = await read(true);
        return {
          name,
          container,
          phase: pod.metadata?.deletionTimestamp ? "Terminating" : (pod.status?.phase ?? "Unknown"),
          restarts,
          ...(previous ? { previous } : {}),
          lines: text.split("\n").filter(Boolean),
        };
      }),
    );
  }

  private async log(
    namespace: string,
    pod: string,
    container: string,
    lines: number,
    previous: boolean,
  ) {
    const query = new URLSearchParams({
      container,
      tailLines: String(lines),
      timestamps: "true",
      ...(previous ? { previous: "true" } : {}),
    });
    let response: Awaited<ReturnType<KubernetesRequest>>;
    try {
      response = await this.request(
        "GET",
        `/api/v1/namespaces/${encodeURIComponent(namespace)}/pods/${encodeURIComponent(pod)}/log?${query}`,
      );
    } catch {
      throw new RuntimeUnavailable("The Kubernetes API is unavailable.");
    }
    if (response.status === 401)
      throw new RuntimeUnavailable("Kubernetes refused Studio's service account token.");
    if (response.status === 403)
      throw new RuntimeUnavailable(
        `Pod logs aren't permitted yet: Studio's runtime role in ${namespace} needs pods/log get.`,
      );
    // A container waiting to start, or without a previous run, answers 400 and has no log.
    return response.status === 200 && typeof response.body === "string" ? response.body : "";
  }

  async scale(target: Deployment, replicas: number) {
    await this.call(
      target,
      "PATCH",
      `/apis/apps/v1/namespaces/${encodeURIComponent(target.namespace)}/deployments/${encodeURIComponent(target.deployment)}/scale`,
      { spec: { replicas } },
    );
  }
}
