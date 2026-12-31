import type { GroundedDomainDO } from "./domain-do";

export interface Env {
  AI: Ai;
  BLOBS: R2Bucket;
  /** Optional admin bearer token secret granting full access to all API routes and tethers. */
  AUTH_TOKEN?: string;
  /**
   * Optional JSON map of scoped bearer tokens to allowed tethers, e.g.:
   * `{"tok_colleague":["shared-space"]}` or `{"tok_colleague":{"tethers":["shared-space"],"readonly":true}}`.
   */
  SCOPED_AUTH_TOKENS?: string;
  /** Optional GitHub PAT for fetching private GitHub witness URLs and webhook push commits. */
  GITHUB_TOKEN?: string;
  /** Optional HMAC-SHA256 secret for verifying GitHub webhook deliveries (X-Hub-Signature-256). */
  GITHUB_WEBHOOK_SECRET?: string;
}

export interface WorkerExports {
  GroundedDomainDO: DurableObjectNamespace<GroundedDomainDO>;
}
