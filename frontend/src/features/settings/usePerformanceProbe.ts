import { useEffect } from "react";

import { useIsAdmin } from "../auth/AccountGate";
import { useRemembered } from "../auth/useRemembered";

/** Settings › About's Performance Probe, remembered on this device. */
export const usePerformanceProbeSetting = () => useRemembered("performance-probe", false);

/** Runs the probe while an administrator has it on; it loads only then. */
export function usePerformanceProbe() {
  const admin = useIsAdmin();
  const [on] = usePerformanceProbeSetting();
  useEffect(() => {
    if (!admin || !on) return;
    let stop: (() => void) | undefined;
    let cancelled = false;
    void import("./performanceProbe").then((probe) => {
      if (!cancelled) stop = probe.startPerformanceProbe();
    });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [admin, on]);
}
