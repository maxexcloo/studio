import type { DreamLimit, DreamOverride, DreamSettings, DreamTiming } from "./dream.ts";

export interface DeploymentSource {
  source: "default" | "studio" | "deployment";
  locked: boolean;
}
export type Setting = DeploymentSource & { key: string; configured: string; effective: string };
export type Flag = DeploymentSource & {
  key: string;
  label: string;
  description: string;
  value: boolean;
};
interface WorkValues {
  dreamImageBackend: string;
  dreamVideoBackend: string;
  videoSeconds: number | null;
}
export interface Deployment {
  defaults: {
    edit: Setting;
    image: Setting;
    video: Setting;
    text: Setting;
    textModels: string[];
    profiles: { id: string; label: string; kind: string; ready: boolean }[];
  };
  catalogue: Flag[];
  dream: {
    [K in DreamOverride]: DeploymentSource & { key: string; value: DreamSettings[K] | null };
  } & {
    [K in DreamTiming]: DeploymentSource & { key: string; value: number };
  } & {
    [K in DreamLimit as `${K}Limit`]: DeploymentSource & {
      key: string;
      value: number;
      bound: number;
    };
  } & Record<"hardCeiling", DeploymentSource & { key: string; value: boolean }>;
  work: { [K in keyof WorkValues]: DeploymentSource & { key: string; value: WorkValues[K] } };
}
