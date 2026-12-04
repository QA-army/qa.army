// Minimal type glue for runs/engine.ts (scrubs proprietary app identifiers from public OSS).
export interface BuildPin {
  displayVersion: string;
  buildVersion: string;
}

// Type glue for runs/e2e/device-engine.ts, devices/farm.ts and qa-army/provenance.ts (verbatim copies).
// FetchedBuild is the reference interface verbatim; FadApp stays a plain key so no app identifiers ship here.
export type FadApp = string;

export interface FetchedBuild {
  app: string;
  appId: string;
  /** The Android package the build installs, when the app is one of FAD_APPS. */
  package?: string;
  displayVersion: string;
  buildVersion: string;
  createTime: string;
  path: string;
  sha256: string;
  /** The release notes' commit subjects, newest first (FAD builds only): a hint at what the build holds, never proof. */
  releaseNotes?: string[];
}
