//! Leitura tipada das linhas do banco, sempre filtrada por projeto.

use crate::domain::rules::Rule;
use crate::domain::sheet::SheetPayload;
use crate::domain::{AnchorRef, CodeMessage};
use crate::error::{AppError, AppResult};
use rusqlite::{Connection, OptionalExtension, Row};
use serde_json::Value;
use std::collections::BTreeMap;

fn json(row: &Row<'_>, col: &str) -> rusqlite::Result<Value> {
    let text: Option<String> = row.get(col)?;
    Ok(text.and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null))
}

fn typed<T: serde::de::DeserializeOwned + Default>(row: &Row<'_>, col: &str) -> rusqlite::Result<T> {
    Ok(serde_json::from_value(json(row, col)?).unwrap_or_default())
}

#[derive(Debug, Clone)]
pub struct AssetRow {
    pub id: String,
    pub name: String,
    pub family: String,
    pub origin: String,
    pub origin_note: String,
    pub source_digest: Option<String>,
    pub source_name: Option<String>,
    pub inspection: Option<Value>,
    pub inspection_state: String,
    pub target_object: Option<String>,
    pub anchor: Option<AnchorRef>,
    pub created_at: String,
    pub updated_at: String,
}

fn asset_row(row: &Row<'_>) -> rusqlite::Result<AssetRow> {
    let inspection = json(row, "inspection")?;
    let anchor = json(row, "anchor")?;
    Ok(AssetRow {
        id: row.get("id")?,
        name: row.get("name")?,
        family: row.get("family")?,
        origin: row.get("origin")?,
        origin_note: row.get("origin_note")?,
        source_digest: row.get("source_digest")?,
        source_name: row.get("source_name")?,
        inspection: (!inspection.is_null()).then_some(inspection),
        inspection_state: row.get("inspection_state")?,
        target_object: row.get("target_object")?,
        anchor: serde_json::from_value(anchor).ok(),
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

pub fn asset(c: &Connection, project_id: &str, id: &str) -> AppResult<AssetRow> {
    c.query_row("SELECT * FROM assets WHERE project_id = ?1 AND id = ?2", [project_id, id], asset_row).optional()?.ok_or_else(|| AppError::not_found("Peça"))
}

pub fn assets(c: &Connection, project_id: &str) -> AppResult<Vec<AssetRow>> {
    let mut stmt = c.prepare("SELECT * FROM assets WHERE project_id = ?1 ORDER BY created_at, id")?;
    Ok(stmt.query_map([project_id], asset_row)?.collect::<Result<_, _>>()?)
}

#[derive(Debug, Clone, Default)]
pub struct HeadRow {
    pub active_sheet_id: Option<String>,
    pub approved_revision_id: Option<String>,
    pub version_counter: i64,
    pub lock_version: i64,
}

pub fn head(c: &Connection, project_id: &str, asset_id: &str) -> AppResult<HeadRow> {
    c.query_row("SELECT active_sheet_id, approved_revision_id, version_counter, lock_version FROM asset_heads WHERE project_id = ?1 AND asset_id = ?2", [project_id, asset_id], |r| {
        Ok(HeadRow { active_sheet_id: r.get(0)?, approved_revision_id: r.get(1)?, version_counter: r.get(2)?, lock_version: r.get(3)? })
    })
    .optional()?
    .ok_or_else(|| AppError::not_found("Peça"))
}

#[derive(Debug, Clone)]
pub struct RevisionRow {
    pub id: String,
    pub asset_id: String,
    pub work_id: Option<String>,
    pub brief_id: Option<String>,
    pub sheet_id: Option<String>,
    pub parent_revision_id: Option<String>,
    pub attempt: i64,
    pub version: i64,
    pub kind: String,
    pub baseline: bool,
    pub state: String,
    pub blend_digest: Option<String>,
    pub glb_digest: Option<String>,
    pub views: BTreeMap<String, String>,
    pub base_views: BTreeMap<String, String>,
    pub build_report: Value,
    pub measurements: Value,
    pub manifest: Value,
    pub manifest_hash: Option<String>,
    pub warnings: Vec<CodeMessage>,
    pub acknowledged: Vec<String>,
    pub stale_reason: Option<String>,
    pub note: String,
    pub created_at: String,
    pub updated_at: String,
    pub approved_at: Option<String>,
}

fn revision_row(row: &Row<'_>) -> rusqlite::Result<RevisionRow> {
    Ok(RevisionRow {
        id: row.get("id")?,
        asset_id: row.get("asset_id")?,
        work_id: row.get("work_id")?,
        brief_id: row.get("brief_id")?,
        sheet_id: row.get("sheet_id")?,
        parent_revision_id: row.get("parent_revision_id")?,
        attempt: row.get("attempt")?,
        version: row.get("version")?,
        kind: row.get("kind")?,
        baseline: row.get::<_, i64>("baseline")? != 0,
        state: row.get("state")?,
        blend_digest: row.get("blend_digest")?,
        glb_digest: row.get("glb_digest")?,
        views: typed(row, "views")?,
        base_views: typed(row, "base_views")?,
        build_report: json(row, "build_report")?,
        measurements: json(row, "measurements")?,
        manifest: json(row, "manifest")?,
        manifest_hash: row.get("manifest_hash")?,
        warnings: typed(row, "warnings")?,
        acknowledged: typed(row, "acknowledged")?,
        stale_reason: row.get("stale_reason")?,
        note: row.get("note")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
        approved_at: row.get("approved_at")?,
    })
}

pub fn revision(c: &Connection, project_id: &str, id: &str) -> AppResult<RevisionRow> {
    c.query_row("SELECT * FROM revisions WHERE project_id = ?1 AND id = ?2", [project_id, id], revision_row).optional()?.ok_or_else(|| AppError::not_found("Versão"))
}

pub fn revisions(c: &Connection, project_id: &str) -> AppResult<Vec<RevisionRow>> {
    let mut stmt = c.prepare("SELECT * FROM revisions WHERE project_id = ?1 ORDER BY asset_id, version")?;
    Ok(stmt.query_map([project_id], revision_row)?.collect::<Result<_, _>>()?)
}

#[derive(Debug, Clone)]
pub struct BriefRow {
    pub id: String,
    pub asset_id: String,
    pub kind: String,
    pub sheet_id: Option<String>,
    pub base_revision_id: Option<String>,
    pub payload: Value,
    pub rules: Vec<Rule>,
    pub rules_hash: String,
}

pub fn brief(c: &Connection, project_id: &str, id: &str) -> AppResult<BriefRow> {
    c.query_row("SELECT * FROM briefs WHERE project_id = ?1 AND id = ?2", [project_id, id], |row| {
        Ok(BriefRow {
            id: row.get("id")?,
            asset_id: row.get("asset_id")?,
            kind: row.get("kind")?,
            sheet_id: row.get("sheet_id")?,
            base_revision_id: row.get("base_revision_id")?,
            payload: json(row, "payload")?,
            rules: typed(row, "rules")?,
            rules_hash: row.get("rules_hash")?,
        })
    })
    .optional()?
    .ok_or_else(|| AppError::not_found("Briefing"))
}

#[derive(Debug, Clone)]
pub struct SheetRow {
    pub id: String,
    pub asset_id: String,
    pub revision: i64,
    pub concept_id: String,
    pub state: String,
    pub payload: SheetPayload,
    pub payload_json: Value,
    pub image_digest: String,
    pub package_hash: Option<String>,
    pub author: String,
    pub lock_version: i64,
    pub created_at: String,
    pub updated_at: String,
    pub approved_at: Option<String>,
}

fn sheet_row(row: &Row<'_>) -> rusqlite::Result<SheetRow> {
    let payload_json = json(row, "payload")?;
    let payload: SheetPayload = serde_json::from_value(payload_json.clone()).map_err(|e| rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e)))?;
    Ok(SheetRow {
        id: row.get("id")?,
        asset_id: row.get("asset_id")?,
        revision: row.get("revision")?,
        concept_id: row.get("concept_id")?,
        state: row.get("state")?,
        payload,
        payload_json,
        image_digest: row.get("image_digest")?,
        package_hash: row.get("package_hash")?,
        author: row.get("author")?,
        lock_version: row.get("lock_version")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
        approved_at: row.get("approved_at")?,
    })
}

pub fn sheet(c: &Connection, project_id: &str, id: &str) -> AppResult<SheetRow> {
    c.query_row("SELECT * FROM sheets WHERE project_id = ?1 AND id = ?2", [project_id, id], sheet_row).optional()?.ok_or_else(|| AppError::not_found("Ficha"))
}

pub fn sheets(c: &Connection, project_id: &str) -> AppResult<Vec<SheetRow>> {
    let mut stmt = c.prepare("SELECT * FROM sheets WHERE project_id = ?1 ORDER BY asset_id, revision")?;
    Ok(stmt.query_map([project_id], sheet_row)?.collect::<Result<_, _>>()?)
}

#[derive(Debug, Clone)]
pub struct WorkRow {
    pub id: String,
    pub asset_id: String,
    pub kind: String,
    pub brief_id: Option<String>,
    pub state: String,
    pub intent_key: String,
    pub title: String,
    pub block_reason: Option<String>,
    pub plan: Value,
    pub attempts: i64,
    pub corrections: i64,
    pub created_at: String,
    pub updated_at: String,
}

fn work_row(row: &Row<'_>) -> rusqlite::Result<WorkRow> {
    Ok(WorkRow {
        id: row.get("id")?,
        asset_id: row.get("asset_id")?,
        kind: row.get("kind")?,
        brief_id: row.get("brief_id")?,
        state: row.get("state")?,
        intent_key: row.get("intent_key")?,
        title: row.get("title")?,
        block_reason: row.get("block_reason")?,
        plan: json(row, "plan")?,
        attempts: row.get("attempts")?,
        corrections: row.get("corrections")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

pub fn work(c: &Connection, project_id: &str, id: &str) -> AppResult<WorkRow> {
    c.query_row("SELECT * FROM works WHERE project_id = ?1 AND id = ?2", [project_id, id], work_row).optional()?.ok_or_else(|| AppError::not_found("Trabalho"))
}

pub fn works(c: &Connection, project_id: &str) -> AppResult<Vec<WorkRow>> {
    let mut stmt = c.prepare("SELECT * FROM works WHERE project_id = ?1 ORDER BY created_at, id")?;
    Ok(stmt.query_map([project_id], work_row)?.collect::<Result<_, _>>()?)
}

#[derive(Debug, Clone)]
pub struct ConceptRow {
    pub id: String,
    pub asset_id: String,
    pub batch_id: Option<String>,
    pub variant_index: i64,
    pub origin: String,
    pub state: String,
    pub digest: Option<String>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub seed: Option<String>,
    pub provenance: Value,
    pub error: Value,
    pub duration_ms: Option<i64>,
    pub job_id: Option<String>,
    pub parent_concept_id: Option<String>,
    pub created_at: String,
}

fn concept_row(row: &Row<'_>) -> rusqlite::Result<ConceptRow> {
    Ok(ConceptRow {
        id: row.get("id")?,
        asset_id: row.get("asset_id")?,
        batch_id: row.get("batch_id")?,
        variant_index: row.get("variant_index")?,
        origin: row.get("origin")?,
        state: row.get("state")?,
        digest: row.get("digest")?,
        width: row.get("width")?,
        height: row.get("height")?,
        seed: row.get("seed")?,
        provenance: json(row, "provenance")?,
        error: json(row, "error")?,
        duration_ms: row.get("duration_ms")?,
        job_id: row.get("job_id")?,
        parent_concept_id: row.get("parent_concept_id")?,
        created_at: row.get("created_at")?,
    })
}

pub fn concept(c: &Connection, project_id: &str, id: &str) -> AppResult<ConceptRow> {
    c.query_row("SELECT * FROM concepts WHERE project_id = ?1 AND id = ?2", [project_id, id], concept_row).optional()?.ok_or_else(|| AppError::not_found("Conceito"))
}

pub fn concepts(c: &Connection, project_id: &str) -> AppResult<Vec<ConceptRow>> {
    let mut stmt = c.prepare("SELECT * FROM concepts WHERE project_id = ?1 ORDER BY created_at, variant_index, id")?;
    Ok(stmt.query_map([project_id], concept_row)?.collect::<Result<_, _>>()?)
}

/// Objeto da inspeção pelo nome.
pub fn inspected_object<'a>(inspection: &'a Value, name: &str) -> Option<&'a Value> {
    inspection.get("objects")?.as_array()?.iter().find(|o| o.get("name").and_then(Value::as_str) == Some(name))
}

pub fn vec3(value: Option<&Value>) -> Option<[f64; 3]> {
    let list = value?.as_array()?;
    if list.len() != 3 {
        return None;
    }
    let mut out = [0.0; 3];
    for (slot, item) in out.iter_mut().zip(list) {
        *slot = item.as_f64().filter(|v| v.is_finite())?;
    }
    Some(out)
}
