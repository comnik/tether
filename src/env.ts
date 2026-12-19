import type { GroundedDomainDO } from "./domain-do";

export interface Env {
  AI: Ai;
  BLOBS: R2Bucket;
  DOMAIN_DO: DurableObjectNamespace<GroundedDomainDO>;
}
