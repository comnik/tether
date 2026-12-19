use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::time::Duration;

use autoground::check::{cited_witnesses, submit_in_universe, Prepared, DEFAULT_BODY_BYTES};
use autoground::compiler::{compile, compile_with_bindings, link, link_with_bindings, Loaded};
use autoground::oracle::{
    Answer, CachingOracle, JevBatch, JevBatcher, Oracle, OracleError, UsageRecord, DEFAULT_MODEL,
    QUESTION_BUDGET,
};
use autoground::report::json as report_json;
use autoground::syntax::{brief_source, parse, Program};
use autoground::universe::MemoryUniverse;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as Json};
use wasm_bindgen::prelude::*;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CachedAnswer {
    choice: String,
    confidence: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    probabilities: Option<BTreeMap<String, f64>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    noul: Option<f64>,
}

impl From<&Answer> for CachedAnswer {
    fn from(a: &Answer) -> Self {
        Self {
            choice: a.choice.clone(),
            confidence: a.confidence,
            probabilities: a.probabilities.clone(),
            noul: a.noul,
        }
    }
}

impl From<CachedAnswer> for Answer {
    fn from(a: CachedAnswer) -> Self {
        Self {
            choice: a.choice,
            confidence: a.confidence,
            probabilities: a.probabilities,
            noul: a.noul,
        }
    }
}

#[derive(Debug, Deserialize)]
struct NamespaceInput {
    path: String,
    source: String,
    #[serde(default)]
    is_markdown: bool,
}

struct SubmittedBrief {
    id: String,
    path: String,
    namespace: Option<String>,
    src: String,
    program: Program,
    assumptions: Vec<String>,
    cited_witnesses: Vec<String>,
    local_claim_count: usize,
    prepared: Prepared,
}

fn js_err(msg: impl ToString) -> JsValue {
    JsValue::from_str(&msg.to_string())
}

fn hex_encode(bytes: &[u8; 32]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(64);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn extract_and_parse(source: &str, is_markdown: bool) -> Result<(String, Program), String> {
    let src = if is_markdown {
        brief_source(source).map_err(|e| e.to_string())?
    } else {
        source.to_string()
    };
    let program = parse(&src).map_err(|e| e.to_string())?;
    Ok((src, program))
}

fn compile_or_link(
    program: &Program,
    path: &str,
    namespaces: &[Loaded],
    bindings: Option<&HashMap<String, String>>,
) -> Result<autoground::Compiled, String> {
    let entry_path = (!path.is_empty()).then_some(path);
    let has_requires = program
        .namespace
        .as_ref()
        .is_some_and(|ns| !ns.requires.is_empty());

    let res = if has_requires || !namespaces.is_empty() {
        match bindings {
            Some(map) if !map.is_empty() => link_with_bindings(program, entry_path, namespaces, map),
            _ => link(program, entry_path, namespaces),
        }
    } else {
        match bindings {
            Some(map) if !map.is_empty() => compile_with_bindings(program, map),
            _ => compile(program),
        }
    };
    res.map_err(|e| e.to_string())
}

fn parse_bindings(bindings_json: Option<String>) -> Result<Option<HashMap<String, String>>, String> {
    match bindings_json {
        None => Ok(None),
        Some(s) if s.trim().is_empty() => Ok(None),
        Some(s) => {
            let map: HashMap<String, String> =
                serde_json::from_str(&s).map_err(|e| format!("invalid bindings JSON: {e}"))?;
            Ok(Some(map))
        }
    }
}

/// Engine metadata and constants compiled into the WASM core.
#[wasm_bindgen]
pub fn engine_info() -> String {
    json!({
        "default_model": DEFAULT_MODEL,
        "question_budget": QUESTION_BUDGET,
        "default_body_bytes": DEFAULT_BODY_BYTES,
    })
    .to_string()
}

/// Parse and compile (or link) a brief without running any oracle checks.
/// Returns JSON with namespace, requires, cited_witnesses, names, assumptions, and claim_count.
#[wasm_bindgen]
pub fn inspect_brief(
    source: &str,
    is_markdown: bool,
    path: &str,
    namespaces_json: Option<String>,
    bindings_json: Option<String>,
) -> Result<String, JsValue> {
    let (_src, program) = extract_and_parse(source, is_markdown).map_err(js_err)?;
    let mut loaded = Vec::new();
    if let Some(ns_json) = namespaces_json {
        if !ns_json.trim().is_empty() {
            let inputs: Vec<NamespaceInput> =
                serde_json::from_str(&ns_json).map_err(|e| js_err(format!("invalid namespaces JSON: {e}")))?;
            for input in inputs {
                let (_, prog) =
                    extract_and_parse(&input.source, input.is_markdown).map_err(js_err)?;
                loaded.push(Loaded {
                    path: input.path,
                    program: prog,
                });
            }
        }
    }
    let bindings = parse_bindings(bindings_json).map_err(js_err)?;
    let compiled =
        compile_or_link(&program, path, &loaded, bindings.as_ref()).map_err(js_err)?;
    let witnesses: Vec<String> = cited_witnesses(&compiled.claims).into_iter().collect();
    let namespace = program.namespace.as_ref().map(|ns| ns.name.clone());
    let requires: Vec<String> = program
        .namespace
        .as_ref()
        .map(|ns| ns.requires.iter().map(|r| r.namespace.clone()).collect())
        .unwrap_or_default();

    Ok(json!({
        "namespace": namespace,
        "requires": requires,
        "cited_witnesses": witnesses,
        "names": compiled.names,
        "assumptions": compiled.assumptions,
        "claim_count": compiled.claims.len(),
    })
    .to_string())
}

/// Multi-brief, IO-free verification session backed by `CachingOracle<JevBatcher>`
/// and `MemoryUniverse`.
#[wasm_bindgen]
pub struct CheckSession {
    universe: MemoryUniverse,
    namespaces: Vec<Loaded>,
    oracle: CachingOracle<JevBatcher>,
    submitted: Vec<SubmittedBrief>,
    batches: Vec<JevBatch>,
}

#[wasm_bindgen]
impl CheckSession {
    #[wasm_bindgen(constructor)]
    pub fn new(model: Option<String>) -> Self {
        let batcher = match model {
            Some(m) if !m.trim().is_empty() => JevBatcher::new(m),
            _ => JevBatcher::with_default_model(),
        };
        Self {
            universe: MemoryUniverse::new(),
            namespaces: Vec::new(),
            oracle: CachingOracle::new(batcher),
            submitted: Vec::new(),
            batches: Vec::new(),
        }
    }

    /// Add raw witness bytes (text or PNG/JPEG image) under a witness path or URI.
    pub fn add_witness(&mut self, id: &str, bytes: &[u8]) {
        self.universe.insert(id, bytes.to_vec());
    }

    /// Add UTF-8 text witness under a witness path or URI.
    pub fn add_witness_text(&mut self, id: &str, text: &str) {
        self.universe.insert(id, text.as_bytes().to_vec());
    }

    /// Register a namespaced brief so subsequent `submit_brief` calls can `:require` it.
    pub fn add_namespace(
        &mut self,
        path: &str,
        source: &str,
        is_markdown: bool,
    ) -> Result<(), JsValue> {
        let (_, program) = extract_and_parse(source, is_markdown).map_err(js_err)?;
        self.namespaces.push(Loaded {
            path: path.to_string(),
            program,
        });
        Ok(())
    }

    /// Parse, compile/link, and enqueue all oracle classifications for one brief.
    pub fn submit_brief(
        &mut self,
        id: &str,
        path: &str,
        source: &str,
        is_markdown: bool,
        bindings_json: Option<String>,
        budget: Option<usize>,
    ) -> Result<String, JsValue> {
        let (src, program) = extract_and_parse(source, is_markdown).map_err(js_err)?;
        let bindings = parse_bindings(bindings_json).map_err(js_err)?;
        let compiled =
            compile_or_link(&program, path, &self.namespaces, bindings.as_ref()).map_err(js_err)?;
        let witnesses: Vec<String> = cited_witnesses(&compiled.claims).into_iter().collect();
        let body_budget = budget.unwrap_or(DEFAULT_BODY_BYTES);
        let prepared =
            submit_in_universe(&compiled.claims, &self.universe, body_budget, &mut self.oracle)
                .map_err(js_err)?;
        let ticket_count = prepared.tickets().len();
        let local_claim_count = compiled.claims.len();
        let namespace = program.namespace.as_ref().map(|ns| ns.name.clone());

        self.submitted.push(SubmittedBrief {
            id: id.to_string(),
            path: path.to_string(),
            namespace: namespace.clone(),
            src,
            program,
            assumptions: compiled.assumptions,
            cited_witnesses: witnesses.clone(),
            local_claim_count,
            prepared,
        });

        Ok(json!({
            "id": id,
            "namespace": namespace,
            "cited_witnesses": witnesses,
            "claim_count": local_claim_count,
            "ticket_count": ticket_count,
        })
        .to_string())
    }

    /// Return JSON array of hex-encoded SHA-256 digests currently pending in `JevBatcher`.
    /// Call this before `drain_batches()` to look up cache hits in DO SQLite.
    pub fn pending_digests(&self) -> String {
        let digests: Vec<String> = self
            .oracle
            .inner()
            .pending_digests()
            .into_iter()
            .map(|(_, digest)| hex_encode(&digest))
            .collect();
        Json::Array(digests.into_iter().map(Json::String).collect()).to_string()
    }

    /// Resolve any pending tickets matching `digest_hex` using a cached `Answer` JSON object.
    /// Returns the number of tickets resolved.
    pub fn resolve_cached(&mut self, digest_hex: &str, answer_json: &str) -> Result<u32, JsValue> {
        let cached: CachedAnswer = serde_json::from_str(answer_json)
            .map_err(|e| js_err(format!("invalid cached answer JSON: {e}")))?;
        let answer: Answer = cached.into();
        let matching_tickets: Vec<_> = self
            .oracle
            .inner()
            .pending_digests()
            .into_iter()
            .filter(|(_, d)| hex_encode(d) == digest_hex)
            .map(|(t, _)| t)
            .collect();
        let count = matching_tickets.len() as u32;
        for ticket in matching_tickets {
            self.oracle.inner_mut().resolve(ticket, Ok(answer.clone()));
        }
        Ok(count)
    }

    /// Drain all unresolved questions into same-state `JevBatch` payloads (<=100 questions each).
    pub fn drain_batches(&mut self) -> String {
        let start_idx = self.batches.len();
        let drained = self.oracle.inner_mut().drain_batches();
        let mut out = Vec::with_capacity(drained.len());
        for (offset, batch) in drained.into_iter().enumerate() {
            let index = start_idx + offset;
            let headers: Vec<Vec<&str>> = batch
                .headers()
                .iter()
                .map(|(k, v)| vec![*k, *v])
                .collect();
            let questions: Vec<Json> = batch
                .questions
                .iter()
                .map(|q| {
                    json!({
                        "key": q.key,
                        "kind": q.kind.as_str(),
                        "digest": hex_encode(&q.digest),
                    })
                })
                .collect();
            out.push(json!({
                "index": index,
                "body": batch.body,
                "has_images": batch.has_images,
                "headers": headers,
                "questions": questions,
            }));
            self.batches.push(batch);
        }
        Json::Array(out).to_string()
    }

    /// Feed a raw JSON response from `typesafe/jev` back into `JevBatcher`.
    /// Returns newly resolved `{ digest, answer }` pairs suitable for writing into DO SQLite cache,
    /// plus any per-question parse errors.
    pub fn accept_response(
        &mut self,
        batch_index: usize,
        response_json: &str,
    ) -> Result<String, JsValue> {
        let batch = self
            .batches
            .get(batch_index)
            .cloned()
            .ok_or_else(|| js_err(format!("invalid batch index {batch_index}")))?;
        let resp: Json = serde_json::from_str(response_json)
            .map_err(|e| js_err(format!("invalid Jev response JSON: {e}")))?;

        let parsed = batch.parse_response(&resp);
        let mut resolved = Vec::new();
        let mut errors = Vec::new();
        for (q, (_, outcome)) in batch.questions.iter().zip(parsed.into_iter()) {
            let digest = hex_encode(&q.digest);
            match outcome {
                Ok(ans) => resolved.push(json!({
                    "digest": digest,
                    "key": q.key,
                    "answer": CachedAnswer::from(&ans),
                })),
                Err(err) => errors.push(json!({
                    "digest": digest,
                    "key": q.key,
                    "error": err.to_string(),
                })),
            }
        }

        self.oracle.inner_mut().accept_response(&batch, &resp);

        Ok(json!({
            "resolved": resolved,
            "errors": errors,
        })
        .to_string())
    }

    /// Mark an entire drained batch as failed with a transport error.
    pub fn fail_batch(&mut self, batch_index: usize, error: &str) -> Result<(), JsValue> {
        let batch = self
            .batches
            .get(batch_index)
            .cloned()
            .ok_or_else(|| js_err(format!("invalid batch index {batch_index}")))?;
        self.oracle
            .inner_mut()
            .fail_batch(&batch, OracleError::Http(error.to_string()));
        Ok(())
    }

    /// Settle all submitted briefs into JSON reports matching `autoground::report::json`.
    pub fn settle(&mut self, elapsed_ms: u32) -> Result<String, JsValue> {
        let elapsed = Duration::from_millis(u64::from(elapsed_ms));
        let usage = self.oracle.usage();
        let submitted = std::mem::take(&mut self.submitted);
        let mut briefs = Vec::with_capacity(submitted.len());

        for item in submitted {
            let answers = self.oracle.wait_many(item.prepared.tickets());
            let report = item.prepared.settle(&answers).map_err(js_err)?;
            let mut doc = report_json::check_report(
                &item.src,
                &item.program,
                &report,
                item.local_claim_count,
                &item.assumptions,
                &usage,
                elapsed,
                Path::new(""),
            );
            if let Some(obj) = doc.as_object_mut() {
                obj.remove("trace");
            }
            briefs.push(json!({
                "id": item.id,
                "path": item.path,
                "namespace": item.namespace,
                "cited_witnesses": item.cited_witnesses,
                "report": doc,
            }));
        }

        Ok(json!({
            "usage": UsageRecord::from_usage(&usage),
            "briefs": briefs,
        })
        .to_string())
    }
}
