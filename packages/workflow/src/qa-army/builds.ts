// Minimal type glue for runs/engine.ts (scrubs proprietary app identifiers from public OSS).
export interface BuildPin {
  displayVersion: string;
  buildVersion: string;
}
