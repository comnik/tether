import type { GroundedDomainDO } from "./domain-do";

export interface Env {
  AI: Ai;
  BLOBS: R2Bucket;
}

export interface WorkerExports {
  GroundedDomainDO: DurableObjectNamespace<GroundedDomainDO>;
}
