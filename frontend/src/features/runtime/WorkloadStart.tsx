import { Alert, Button, Modal, Stack } from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";

import type { RuntimeOperation, RuntimePreview } from "../../../../shared/runtime";
import { api } from "../../api";
import { ConfirmDialog, DialogFooter } from "../../ui/ConfirmDialog";
import { closeWhenTop } from "../../ui/popupClicks";
import {
  PlacementChanges,
  applyPlacement,
  previewPlacement,
  runtimeStatusQuery,
} from "./placement";

interface StartRequest {
  label: string;
  onReady: () => void;
  preview: RuntimePreview;
  confirm: boolean;
}

/**
 * An administrator's explicit start of a stopped workload. A switch that stops another workload or
 * starts ComfyUI asks for approval. Progress follows the runtime
 * change until the workload is ready. `enabled` is the Settings › Workers permission.
 */
export function useWorkloadStart(enabled: boolean) {
  const client = useQueryClient();
  const retryId = useId();
  const status = useQuery({ ...runtimeStatusQuery, enabled });
  const [request, setRequest] = useState<StartRequest | null>(null);
  const [operationId, setOperationId] = useState("");
  const label = (id: string) => status.data?.workloads.find((item) => item.id === id)?.label ?? id;
  const apply = useMutation({
    mutationFn: applyPlacement,
    meta: { inlineError: true },
    onSuccess: (operation) => {
      setOperationId(operation.id);
      void client.invalidateQueries({ queryKey: runtimeStatusQuery.queryKey });
    },
  });
  const preview = useMutation({
    mutationFn: (candidates: string[]) => previewPlacement({ start: candidates }),
  });
  const operation = useQuery({
    queryKey: ["runtime-operation", operationId],
    queryFn: () => api<RuntimeOperation>(`/api/runtime/operations/${operationId}`),
    enabled: !!operationId,
    refetchInterval: (query) =>
      query.state.status !== "error" && query.state.data?.status === "running" ? 2000 : false,
  });
  const finished = useRef("");
  const outcome = operation.data?.status;
  useEffect(() => {
    if (!operationId || outcome === "running" || !outcome || finished.current === operationId)
      return;
    finished.current = operationId;
    void client.invalidateQueries({ queryKey: runtimeStatusQuery.queryKey });
    if (outcome === "completed") {
      request?.onReady();
      setRequest(null);
      setOperationId("");
    }
  }, [operationId, outcome]);

  async function start(candidates: string[], name: string, onReady: () => void) {
    apply.reset();
    setOperationId("");
    const needsApproval = (id: string) =>
      status.data?.workloads.some((item) => item.id === id && item.startApproval);
    if (status.data?.swaps === "automatic" && !candidates.some(needsApproval)) return;
    // A refused preview shows as the standard action notification.
    const plan = await preview.mutateAsync(candidates).catch(() => undefined);
    if (!plan) return;
    if (!plan.start.length && !plan.stop.length) return onReady();
    const confirm = plan.stop.length > 0 || plan.startApproval === true;
    setRequest({ label: name, onReady, preview: plan, confirm });
    if (!confirm) apply.mutate(plan);
  }
  const confirming = Boolean(request?.confirm && !operationId && !apply.isSuccess);
  const failure =
    apply.error?.message ||
    (outcome && outcome !== "running" && outcome !== "completed"
      ? operation.data!.error || operation.data!.progress
      : "");
  const dismiss = () => {
    setRequest(null);
    setOperationId("");
  };
  return {
    status,
    start,
    /** The workload being started, its latest step and why it failed, if it did. */
    starting:
      request && !confirming
        ? {
            label: request.label,
            progress: operation.data?.progress ?? "Starting the change.",
            error: failure,
          }
        : undefined,
    dismiss,
    dialog: (
      <>
        <ConfirmDialog
          opened={confirming}
          title={`Switch to ${request?.label ?? ""}`}
          action="Switch"
          pending={apply.isPending}
          error={apply.error?.message}
          onConfirm={() => apply.mutate(request!.preview!)}
          onClose={() => {
            setRequest(null);
            apply.reset();
          }}
        >
          {request?.preview && <PlacementChanges preview={request.preview} label={label} />}
        </ConfirmDialog>
        <Modal
          id={retryId}
          opened={Boolean(operationId && operation.isError)}
          title="Couldn't Read Placement Status"
          onClose={closeWhenTop(retryId, dismiss)}
        >
          <Stack>
            <Alert color="red">{operation.error?.message}</Alert>
            <DialogFooter onCancel={dismiss}>
              <Button disabled={operation.isFetching} onClick={() => void operation.refetch()}>
                Retry
              </Button>
            </DialogFooter>
          </Stack>
        </Modal>
      </>
    ),
  };
}
