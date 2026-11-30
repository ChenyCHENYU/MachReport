import type { MachReportDefaults } from "./config";

export type MachReportPreset = MachReportDefaults;

export interface MachReportConfig {
  defaults: MachReportDefaults;
  presets: Record<string, MachReportPreset>;
  /** 默认启用的 preset 名 */
  defaultPreset?: string;
}

export type MachReportConfigInput = Partial<MachReportConfig>;

/** 类型化声明，补齐默认配置和预设。 */
export function defineMachReportConfig(config: MachReportConfigInput = {}): MachReportConfig {
  return { ...config, defaults: config.defaults ?? {}, presets: config.presets ?? {} };
}

export function defineMachReportPreset(preset: MachReportPreset): MachReportPreset {
  return preset;
}
