import type { GroundedDomainDO } from "./domain-do";

export interface Env {
  AI: Ai;
  BLOBS: R2Bucket;
  /** Optional bearer token secret protecting all API routes except GET /health and the static UI shell. */
  AUTH_TOKEN?: string;
  /** Optional GitHub PAT for fetching private GitHub witness URLs and webhook push commits. */
  GITHUB_TOKEN?: string;
  /** Optional HMAC-SHA256 secret for verifying GitHub webhook deliveries (X-Hub-Signature-256). */
  GITHUB_WEBHOOK_SECRET?: string;
}

export interface WorkerExports {
  GroundedDomainDO: DurableObjectNamespace<GroundedDomainDO>;
}
