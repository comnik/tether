import type { GroundedDomainDO } from "./domain-do";

export interface Env {
  AI: Ai;
  BLOBS: R2Bucket;
  /** Optional bearer token secret protecting all routes except GET /health. */
  AUTH_TOKEN?: string;
}

export interface WorkerExports {
  GroundedDomainDO: DurableObjectNamespace<GroundedDomainDO>;
}
