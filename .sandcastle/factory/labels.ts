export type Platform = "mac" | "linux";

/** Any machine may take the issue. */
export const START = "agent:implement";
export const START_LABELS = [START, `${START}:mac`, `${START}:linux`];
export const IN_PROGRESS = "agent:in-progress";
export const BLOCKED = "agent:blocked";

/** The start labels a machine on `platform` answers to. */
export const startLabelsFor = (platform: Platform): string[] => [
  START,
  `${START}:${platform}`,
];
