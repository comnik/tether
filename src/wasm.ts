import wasmModule from "./wasm-pkg/tether_wasm_bg.wasm";
import {
  CheckSession as RawCheckSession,
  engine_info,
  initSync,
  inspect_brief,
} from "./wasm-pkg/tether_wasm.js";

let initialized = false;

export function ensureWasm(): void {
  if (!initialized) {
    initSync({ module: wasmModule });
    initialized = true;
  }
}

export interface EngineInfo {
  default_model: string;
  question_budget: number;
  default_body_bytes: number;
}

export interface BriefInspection {
  namespace: string | null;
  requires: string[];
  cited_witnesses: string[];
  names: string[];
  assumptions: string[];
  claim_count: number;
}

export interface NamespaceInput {
  path: string;
  source: string;
  is_markdown?: boolean;
}

export interface SubmittedBriefInfo {
  id: string;
  namespace: string | null;
  cited_witnesses: string[];
  claim_count: number;
  ticket_count: number;
}

export interface JevBatchQuestionDto {
  key: string;
  kind: "choice" | "noul";
  digest: string;
}

export interface JevBatchDto {
  index: number;
  body: {
    model?: string;
    state: unknown;
    questions: Record<string, unknown>;
    assets?: Record<string, { type: "image"; format: "png" | "jpg"; data_base64: string }>;
  };
  has_images: boolean;
  headers: [string, string][];
  questions: JevBatchQuestionDto[];
}

export interface CachedAnswerDto {
  choice: string;
  confidence: number;
  probabilities?: Record<string, number>;
  noul?: number;
}

export interface AcceptResponseResult {
  resolved: Array<{
    digest: string;
    key: string;
    answer: CachedAnswerDto;
  }>;
  errors: Array<{
    digest: string;
    key: string;
    error: string;
  }>;
}

export interface ClaimNodeReport {
  text: string;
  expanded?: string;
  source?: string;
  value: "true" | "false" | "unknown";
  assumed?: boolean;
  failure?: { kind: string; label: string; path?: string; cert?: string };
  oracle?: {
    choice: string;
    confidence: number;
    probabilities?: Record<string, number>;
  };
  cites?: string[];
  children?: ClaimNodeReport[];
  implication?: ClaimNodeReport;
}

export interface BriefCheckReport {
  verdict: "true" | "false" | "unknown";
  claims: ClaimNodeReport[];
  extra_claims?: ClaimNodeReport[];
  assumptions: string[];
  duration_ms: number;
  usage: {
    spend_usd: number;
    input_tokens: number;
    requests: number;
    batch_size?: number;
    fill_factor?: number;
  };
}

export interface SettledSessionReport {
  usage: BriefCheckReport["usage"];
  briefs: Array<{
    id: string;
    path: string;
    namespace: string | null;
    cited_witnesses: string[];
    report: BriefCheckReport;
  }>;
}

export function getEngineInfo(): EngineInfo {
  ensureWasm();
  return JSON.parse(engine_info()) as EngineInfo;
}

export function inspectBrief(
  source: string,
  options?: {
    isMarkdown?: boolean;
    path?: string;
    namespaces?: NamespaceInput[];
    bindings?: Record<string, string>;
  },
): BriefInspection {
  ensureWasm();
  const raw = inspect_brief(
    source,
    options?.isMarkdown ?? false,
    options?.path ?? "",
    options?.namespaces ? JSON.stringify(options.namespaces) : undefined,
    options?.bindings ? JSON.stringify(options.bindings) : undefined,
  );
  return JSON.parse(raw) as BriefInspection;
}

export class WasmCheckSession {
  private readonly inner: RawCheckSession;

  constructor(model?: string) {
    ensureWasm();
    this.inner = new RawCheckSession(model);
  }

  addWitness(id: string, bytes: Uint8Array): void {
    this.inner.add_witness(id, bytes);
  }

  addWitnessText(id: string, text: string): void {
    this.inner.add_witness_text(id, text);
  }

  addNamespace(path: string, source: string, isMarkdown = false): void {
    this.inner.add_namespace(path, source, isMarkdown);
  }

  submitBrief(params: {
    id: string;
    path: string;
    source: string;
    isMarkdown?: boolean;
    bindings?: Record<string, string>;
    budget?: number;
  }): SubmittedBriefInfo {
    const raw = this.inner.submit_brief(
      params.id,
      params.path,
      params.source,
      params.isMarkdown ?? false,
      params.bindings ? JSON.stringify(params.bindings) : undefined,
      params.budget,
    );
    return JSON.parse(raw) as SubmittedBriefInfo;
  }

  pendingDigests(): string[] {
    return JSON.parse(this.inner.pending_digests()) as string[];
  }

  resolveCached(digestHex: string, answer: CachedAnswerDto | string): number {
    const payload = typeof answer === "string" ? answer : JSON.stringify(answer);
    return this.inner.resolve_cached(digestHex, payload);
  }

  drainBatches(): JevBatchDto[] {
    return JSON.parse(this.inner.drain_batches()) as JevBatchDto[];
  }

  acceptResponse(batchIndex: number, response: unknown): AcceptResponseResult {
    const raw = this.inner.accept_response(
      batchIndex,
      typeof response === "string" ? response : JSON.stringify(response),
    );
    return JSON.parse(raw) as AcceptResponseResult;
  }

  failBatch(batchIndex: number, error: string): void {
    this.inner.fail_batch(batchIndex, error);
  }

  settle(elapsedMs: number): SettledSessionReport {
    return JSON.parse(this.inner.settle(elapsedMs)) as SettledSessionReport;
  }

  free(): void {
    this.inner.free();
  }
}
