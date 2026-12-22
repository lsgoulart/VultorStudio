//! DTOs do contrato IPC v1. Espelham `src/bridge/types.ts` campo a campo (camelCase).

use crate::domain::rules::CheckResult;
use crate::domain::sheet::{SheetDerived, SheetPayload};
use crate::domain::{AnchorRef, CodeMessage};
use crate::error::AppError;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummary {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub created_at: String,
    pub updated_at: String,
    pub opened_at: Option<String>,
    pub lock_version: i64,
    pub asset_count: i64,
    pub pending_decisions: i64,
    pub active_jobs: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlannerSetting {
    pub mode: String,
    pub model: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDetail {
    #[serde(flatten)]
    pub summary: ProjectSummary,
    pub style: String,
    pub exclusions: String,
    pub export_dir_label: Option<String>,
    pub planner: PlannerSetting,
    pub checkpoint: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AssetHead {
    pub active_sheet_id: Option<String>,
    pub approved_revision_id: Option<String>,
    pub version_counter: i64,
    pub lock_version: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AssetView {
    pub id: String,
    pub name: String,
    pub family: String,
    pub origin: String,
    pub origin_note: String,
    pub source_name: Option<String>,
    pub source_digest: Option<String>,
    pub inspection_state: String,
    pub inspection: Option<Value>,
    pub target: Option<String>,
    pub anchor: Option<AnchorRef>,
    pub head: AssetHead,
    pub thumb_digest: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MentionView {
    pub token: String,
    pub agent: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct RouteRef {
    pub area: String,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub asset_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub work_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub revision_id: Option<String>,
}

impl RouteRef {
    pub fn area(area: &str) -> Self {
        Self { area: area.into(), ..Default::default() }
    }
    pub fn asset(area: &str, asset_id: &str) -> Self {
        Self { area: area.into(), asset_id: Some(asset_id.into()), ..Default::default() }
    }
    pub fn work(area: &str, asset_id: &str, work_id: &str) -> Self {
        Self { area: area.into(), asset_id: Some(asset_id.into()), work_id: Some(work_id.into()), revision_id: None }
    }
    pub fn revision(area: &str, asset_id: &str, revision_id: &str) -> Self {
        Self { area: area.into(), asset_id: Some(asset_id.into()), work_id: None, revision_id: Some(revision_id.into()) }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentView {
    pub id: String,
    pub name: String,
    pub mime: String,
    pub bytes: i64,
    pub width: i64,
    pub height: i64,
    pub digest: String,
    pub message_id: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlanTest {
    pub rule_id: String,
    pub label: String,
    pub unit: String,
    pub expected: f64,
    pub limit: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlanStep {
    pub agent: String,
    pub label: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct PlanReference {
    pub sheet_id: Option<String>,
    pub concept_id: Option<String>,
    pub base_revision_id: Option<String>,
    pub source_digest: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlanView {
    pub id: String,
    pub provider: String,
    pub model: Option<String>,
    pub intent: String,
    pub interpretation: String,
    pub operation: String,
    pub agents: Vec<String>,
    pub asset_id: Option<String>,
    pub target: Option<String>,
    pub anchor: Option<AnchorRef>,
    pub factor: Option<f64>,
    pub count: Option<u32>,
    pub prompt: Option<String>,
    pub invariants: Vec<String>,
    pub tests: Vec<PlanTest>,
    pub steps: Vec<PlanStep>,
    pub reference: PlanReference,
    pub warnings: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QuestionOption {
    pub id: String,
    pub label: String,
    pub detail: String,
    pub thumb_digest: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QuestionView {
    pub id: String,
    pub kind: String,
    pub prompt: String,
    pub options: Vec<QuestionOption>,
    pub answered: bool,
    pub answer: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MessageView {
    pub id: String,
    pub author: String,
    pub kind: String,
    pub text: String,
    pub mentions: Vec<MentionView>,
    pub attachments: Vec<AttachmentView>,
    pub plan: Option<PlanView>,
    pub question: Option<QuestionView>,
    pub work_id: Option<String>,
    pub asset_id: Option<String>,
    pub route: Option<RouteRef>,
    pub created_at: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DraftView {
    pub text: String,
    pub updated_at: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ThreadView {
    pub id: String,
    pub messages: Vec<MessageView>,
    pub draft: DraftView,
    pub pending_attachments: Vec<AttachmentView>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ActionRef {
    pub label: String,
    pub command: Option<String>,
    pub route: Option<RouteRef>,
}

impl ActionRef {
    pub fn command(label: &str, command: &str) -> Self {
        Self { label: label.into(), command: Some(command.into()), route: None }
    }
    pub fn route(label: &str, route: RouteRef) -> Self {
        Self { label: label.into(), command: None, route: Some(route) }
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorkView {
    pub id: String,
    pub asset_id: String,
    pub kind: String,
    pub title: String,
    pub state: String,
    pub state_label: String,
    pub agent: String,
    pub block_reason: Option<String>,
    pub actions: Vec<ActionRef>,
    pub attempts: i64,
    pub corrections: i64,
    pub corrections_left: i64,
    pub plan: Option<PlanView>,
    pub current_revision_id: Option<String>,
    pub job_ids: Vec<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JobView {
    pub id: String,
    pub work_id: Option<String>,
    pub asset_id: Option<String>,
    pub kind: String,
    pub agent: String,
    pub label: String,
    pub attempt: i64,
    pub status: String,
    pub status_label: String,
    pub progress: f64,
    pub progress_label: String,
    pub error: Option<AppError>,
    pub cancellable: bool,
    pub retryable: bool,
    pub created_at: String,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    pub duration_ms: Option<i64>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConceptView {
    pub id: String,
    pub asset_id: String,
    pub batch_id: Option<String>,
    pub variant_index: i64,
    pub origin: String,
    pub origin_label: String,
    pub state: String,
    pub state_label: String,
    pub digest: Option<String>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub seed: Option<String>,
    pub prompt_original: String,
    pub prompt_effective: String,
    pub negative: String,
    pub provenance: Value,
    pub error: Option<AppError>,
    pub job_id: Option<String>,
    pub parent_concept_id: Option<String>,
    pub duration_ms: Option<i64>,
    pub created_at: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SheetView {
    pub id: String,
    pub asset_id: String,
    pub revision: i64,
    pub concept_id: String,
    pub state: String,
    pub state_label: String,
    pub payload: SheetPayload,
    pub image_digest: String,
    pub package_hash: Option<String>,
    pub derived: Option<SheetDerived>,
    pub missing: Vec<CodeMessage>,
    pub author: String,
    pub lock_version: i64,
    pub created_at: String,
    pub updated_at: String,
    pub approved_at: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RevisionView {
    pub id: String,
    pub asset_id: String,
    pub work_id: Option<String>,
    pub kind: String,
    pub version: i64,
    pub attempt: i64,
    pub state: String,
    pub state_label: String,
    pub parent_revision_id: Option<String>,
    pub sheet_id: Option<String>,
    pub blend_digest: Option<String>,
    pub glb_digest: Option<String>,
    pub views: BTreeMap<String, String>,
    pub base_views: BTreeMap<String, String>,
    pub camera_label: String,
    pub measurements: Value,
    pub parts: Value,
    pub provenance: Value,
    pub limitations: Vec<String>,
    pub warnings: Vec<CodeMessage>,
    pub acknowledged: Vec<String>,
    pub stale_reason: Option<String>,
    pub manifest_hash: Option<String>,
    pub latest_qa_run_id: Option<String>,
    pub is_current: bool,
    pub can_approve: bool,
    pub blockers: Vec<String>,
    pub note: String,
    pub created_at: String,
    pub approved_at: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QaCheckView {
    pub rule_id: String,
    pub label: String,
    pub expected: Option<f64>,
    pub measured: Option<f64>,
    pub unit: String,
    pub limit: Option<f64>,
    pub mandatory: bool,
    pub verdict: String,
    pub verdict_label: String,
    pub evidence: String,
    pub action: String,
}

impl From<&CheckResult> for QaCheckView {
    fn from(c: &CheckResult) -> Self {
        Self {
            rule_id: c.rule_id.clone(),
            label: c.label.clone(),
            expected: Some(c.expected),
            measured: Some(c.measured),
            unit: c.unit.clone(),
            limit: Some(c.limit),
            mandatory: c.mandatory,
            verdict: c.verdict.as_str().into(),
            verdict_label: crate::domain::labels::qa_verdict(c.verdict.as_str()).into(),
            evidence: c.evidence.clone(),
            action: c.action.clone(),
        }
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QaRunView {
    pub id: String,
    pub revision_id: String,
    pub attempt: i64,
    pub mode: String,
    pub verdict: String,
    pub verdict_label: String,
    pub candidate_hash: String,
    pub rules_hash: String,
    pub blender: Option<String>,
    pub error: Option<AppError>,
    pub checks: Vec<QaCheckView>,
    pub measurements: Value,
    pub notes: Vec<String>,
    pub duration_ms: Option<i64>,
    pub created_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Region {
    pub view: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DecisionView {
    pub id: String,
    pub asset_id: String,
    pub revision_id: Option<String>,
    pub sheet_id: Option<String>,
    pub kind: String,
    pub kind_label: String,
    pub comment: String,
    pub region: Option<Region>,
    pub actor: String,
    pub created_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExportView {
    pub id: String,
    pub revision_id: String,
    pub state: String,
    pub state_label: String,
    pub dest_label: String,
    pub manifest_hash: Option<String>,
    pub error: Option<AppError>,
    pub created_at: String,
    pub finished_at: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MapItem {
    pub asset_id: String,
    pub work_id: Option<String>,
    pub state: String,
    pub label: String,
    pub block_reason: Option<String>,
    pub route: RouteRef,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MapNode {
    pub id: String,
    pub name: String,
    pub role: String,
    pub state: String,
    pub state_label: String,
    pub activity: String,
    pub items: Vec<MapItem>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MapEdge {
    pub from: String,
    pub to: String,
    pub kind: String,
    pub label: String,
    pub active: bool,
    pub asset_ids: Vec<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PendingDecision {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub detail: String,
    pub agent: String,
    pub asset_id: Option<String>,
    pub work_id: Option<String>,
    pub route: RouteRef,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorView {
    pub kind: String,
    pub name: String,
    pub status: String,
    pub status_label: String,
    pub version: Option<String>,
    pub capabilities: Vec<String>,
    pub models: Vec<String>,
    pub selected_model: Option<String>,
    pub endpoint: Option<String>,
    pub last_test_at: Option<String>,
    pub problem: Option<String>,
    pub solution: Option<String>,
    pub fallbacks: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PilotRun {
    pub id: Option<String>,
    pub pair_id: String,
    pub mode: String,
    pub order: String,
    pub source_hash: String,
    pub brief_id: String,
    pub model: String,
    pub tool_version: String,
    pub attempts: i64,
    pub active_seconds: Option<f64>,
    pub elapsed_seconds: Option<f64>,
    pub cost_value: Option<f64>,
    pub cost_unit: String,
    pub qa: String,
    pub creative_verdict: String,
    pub original_unchanged: Option<bool>,
    pub notes: String,
    pub synthetic: bool,
    #[serde(default)]
    pub created_at: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PilotPair {
    pub pair_id: String,
    pub direct_seconds: Option<f64>,
    pub studio_seconds: Option<f64>,
    pub reduction_pct: Option<f64>,
    pub valid: bool,
    pub reason: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PilotView {
    pub runs: Vec<PilotRun>,
    pub pairs: Vec<PilotPair>,
    pub median_reduction_pct: Option<f64>,
    pub synthetic_only: bool,
    pub note: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JournalRow {
    pub id: i64,
    pub work_id: Option<String>,
    pub job_id: Option<String>,
    pub step: String,
    pub attempt: i64,
    pub outcome: String,
    pub duration_ms: Option<i64>,
    pub consumption: String,
    pub error_code: String,
    pub detail: String,
    pub created_at: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub project: ProjectDetail,
    pub last_seq: i64,
    pub assets: Vec<AssetView>,
    pub works: Vec<WorkView>,
    pub jobs: Vec<JobView>,
    pub nodes: Vec<MapNode>,
    pub edges: Vec<MapEdge>,
    pub decisions: Vec<PendingDecision>,
    pub thread: ThreadView,
    pub concepts: Vec<ConceptView>,
    pub sheets: Vec<SheetView>,
    pub revisions: Vec<RevisionView>,
    pub qa_runs: Vec<QaRunView>,
    pub history: Vec<DecisionView>,
    pub exports: Vec<ExportView>,
    pub connectors: Vec<ConnectorView>,
    pub pilot: PilotView,
    pub journal: Vec<JournalRow>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SubmitResult {
    pub message_id: String,
    pub reply_ids: Vec<String>,
    pub work_ids: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    pub token: String,
    pub label: String,
    pub bytes: Option<u64>,
}
