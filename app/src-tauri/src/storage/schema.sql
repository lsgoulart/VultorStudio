-- VultorStudio · esquema v1. Datas em UTC (RFC 3339). IDs UUID.
-- Chaves estrangeiras compostas por projeto impedem vazamento entre workspaces.

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'normal' CHECK (kind IN ('normal','example','test_copy')),
  style TEXT NOT NULL DEFAULT '',
  exclusions TEXT NOT NULL DEFAULT '',
  export_dir TEXT,
  settings TEXT NOT NULL DEFAULT '{}',
  last_seq INTEGER NOT NULL DEFAULT 0,
  lock_version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  opened_at TEXT
);

CREATE TABLE blobs (
  project_id TEXT NOT NULL REFERENCES projects(id),
  digest TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  kind TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, digest)
);

CREATE TABLE assets (
  project_id TEXT NOT NULL REFERENCES projects(id),
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  family TEXT NOT NULL CHECK (family IN ('slingshot','generic')),
  origin TEXT NOT NULL CHECK (origin IN ('created','imported','example')),
  origin_note TEXT NOT NULL DEFAULT '',
  source_digest TEXT,
  source_name TEXT,
  inspection TEXT,
  inspection_state TEXT NOT NULL DEFAULT 'none' CHECK (inspection_state IN ('none','pending','ready','failed','blocked')),
  target_object TEXT,
  anchor TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, id),
  FOREIGN KEY (project_id, source_digest) REFERENCES blobs(project_id, digest)
);

CREATE TABLE asset_heads (
  project_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  active_sheet_id TEXT,
  approved_revision_id TEXT,
  version_counter INTEGER NOT NULL DEFAULT 0,
  lock_version INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, asset_id),
  FOREIGN KEY (project_id, asset_id) REFERENCES assets(project_id, id)
);

CREATE TABLE threads (
  project_id TEXT NOT NULL REFERENCES projects(id),
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, id)
);

CREATE TABLE messages (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  author TEXT NOT NULL CHECK (author IN ('director','manager')),
  kind TEXT NOT NULL DEFAULT 'text',
  text TEXT NOT NULL,
  mentions TEXT NOT NULL DEFAULT '[]',
  payload TEXT NOT NULL DEFAULT '{}',
  work_id TEXT,
  asset_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, id),
  FOREIGN KEY (project_id, thread_id) REFERENCES threads(project_id, id)
);
CREATE INDEX messages_thread ON messages(project_id, thread_id, created_at);

CREATE TABLE drafts (
  project_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  context TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, thread_id),
  FOREIGN KEY (project_id, thread_id) REFERENCES threads(project_id, id)
);

CREATE TABLE attachments (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  message_id TEXT,
  name TEXT NOT NULL,
  digest TEXT NOT NULL,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, id),
  FOREIGN KEY (project_id, thread_id) REFERENCES threads(project_id, id),
  FOREIGN KEY (project_id, digest) REFERENCES blobs(project_id, digest)
);

CREATE TABLE concept_batches (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  prompt_original TEXT NOT NULL,
  prompt_effective TEXT NOT NULL,
  negative TEXT NOT NULL DEFAULT '',
  params TEXT NOT NULL DEFAULT '{}',
  provider TEXT NOT NULL,
  count INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, id),
  FOREIGN KEY (project_id, asset_id) REFERENCES assets(project_id, id)
);

CREATE TABLE concepts (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  batch_id TEXT,
  variant_index INTEGER NOT NULL DEFAULT 0,
  origin TEXT NOT NULL CHECK (origin IN ('comfyui','import','sketch')),
  state TEXT NOT NULL CHECK (state IN ('queued','generating','ready','failed','cancelled','interrupted')),
  digest TEXT,
  width INTEGER,
  height INTEGER,
  seed TEXT,
  provenance TEXT NOT NULL DEFAULT '{}',
  error TEXT,
  duration_ms INTEGER,
  job_id TEXT,
  parent_concept_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, id),
  FOREIGN KEY (project_id, asset_id) REFERENCES assets(project_id, id),
  FOREIGN KEY (project_id, digest) REFERENCES blobs(project_id, digest)
);

CREATE TABLE sheets (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  concept_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('draft','approved','superseded')),
  payload TEXT NOT NULL,
  image_digest TEXT NOT NULL,
  package_hash TEXT,
  author TEXT NOT NULL DEFAULT 'diretor',
  lock_version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  approved_at TEXT,
  PRIMARY KEY (project_id, id),
  UNIQUE (project_id, asset_id, revision),
  FOREIGN KEY (project_id, asset_id) REFERENCES assets(project_id, id),
  FOREIGN KEY (project_id, concept_id) REFERENCES concepts(project_id, id)
);

CREATE TABLE briefs (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('create','scale')),
  sheet_id TEXT,
  base_revision_id TEXT,
  payload TEXT NOT NULL,
  rules TEXT NOT NULL,
  rules_hash TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, id),
  FOREIGN KEY (project_id, asset_id) REFERENCES assets(project_id, id)
);

CREATE TABLE works (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('concept','create','scale')),
  brief_id TEXT,
  state TEXT NOT NULL,
  intent_key TEXT NOT NULL,
  title TEXT NOT NULL,
  block_reason TEXT,
  plan TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  corrections INTEGER NOT NULL DEFAULT 0,
  message_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, id),
  UNIQUE (project_id, intent_key),
  FOREIGN KEY (project_id, asset_id) REFERENCES assets(project_id, id)
);

CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  work_id TEXT,
  asset_id TEXT,
  kind TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL CHECK (status IN ('queued','running','succeeded','failed','cancelled','interrupted')),
  input TEXT NOT NULL DEFAULT '{}',
  output TEXT,
  error TEXT,
  external_handle TEXT,
  lease_owner TEXT,
  lease_until TEXT,
  heartbeat_at TEXT,
  progress REAL NOT NULL DEFAULT 0,
  progress_label TEXT NOT NULL DEFAULT '',
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  ord INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);
CREATE INDEX jobs_status ON jobs(status, ord);
CREATE INDEX jobs_project ON jobs(project_id, ord);

CREATE TABLE job_edges (
  project_id TEXT NOT NULL,
  from_job TEXT NOT NULL REFERENCES jobs(id),
  to_job TEXT NOT NULL REFERENCES jobs(id),
  PRIMARY KEY (from_job, to_job),
  CHECK (from_job <> to_job)
);

CREATE TABLE requests (
  request_id TEXT PRIMARY KEY,
  project_id TEXT,
  command TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  result TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE revisions (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  work_id TEXT,
  brief_id TEXT,
  sheet_id TEXT,
  parent_revision_id TEXT,
  attempt INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('baseline','create','scale')),
  baseline INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL CHECK (state IN ('building','candidate','qa_failed','qa_error','in_review','approved','rejected','changes_requested','stale','failed','cancelled')),
  blend_digest TEXT,
  glb_digest TEXT,
  views TEXT NOT NULL DEFAULT '{}',
  base_views TEXT NOT NULL DEFAULT '{}',
  build_report TEXT,
  measurements TEXT NOT NULL DEFAULT '{}',
  manifest TEXT,
  manifest_hash TEXT,
  warnings TEXT NOT NULL DEFAULT '[]',
  acknowledged TEXT NOT NULL DEFAULT '[]',
  stale_reason TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  approved_at TEXT,
  PRIMARY KEY (project_id, id),
  UNIQUE (project_id, asset_id, version),
  FOREIGN KEY (project_id, asset_id) REFERENCES assets(project_id, id)
);

CREATE TABLE qa_runs (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  revision_id TEXT NOT NULL,
  job_id TEXT,
  mode TEXT NOT NULL,
  candidate_hash TEXT NOT NULL,
  rules_hash TEXT NOT NULL,
  blender TEXT,
  verdict TEXT NOT NULL CHECK (verdict IN ('pass','fail','error','inconclusive')),
  report_digest TEXT,
  error TEXT,
  measurements TEXT NOT NULL DEFAULT '{}',
  notes TEXT NOT NULL DEFAULT '[]',
  duration_ms INTEGER,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, id),
  FOREIGN KEY (project_id, revision_id) REFERENCES revisions(project_id, id)
);

CREATE TABLE qa_checks (
  project_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  label TEXT NOT NULL,
  expected REAL,
  measured REAL,
  unit TEXT NOT NULL DEFAULT '',
  limit_value REAL,
  mandatory INTEGER NOT NULL DEFAULT 1,
  verdict TEXT NOT NULL CHECK (verdict IN ('pass','fail','inconclusive')),
  evidence TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (project_id, run_id, rule_id),
  FOREIGN KEY (project_id, run_id) REFERENCES qa_runs(project_id, id)
);

CREATE TABLE decisions (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  revision_id TEXT,
  sheet_id TEXT,
  kind TEXT NOT NULL,
  comment TEXT NOT NULL DEFAULT '',
  region TEXT,
  actor TEXT NOT NULL DEFAULT 'diretor',
  request_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, id)
);

CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  trace_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (project_id, seq)
);

CREATE TRIGGER decisions_no_update BEFORE UPDATE ON decisions BEGIN SELECT RAISE(ABORT, 'decisions e append-only'); END;
CREATE TRIGGER decisions_no_delete BEFORE DELETE ON decisions BEGIN SELECT RAISE(ABORT, 'decisions e append-only'); END;
CREATE TRIGGER events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'events e append-only'); END;
CREATE TRIGGER events_no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT, 'events e append-only'); END;

CREATE TABLE exports (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  revision_id TEXT NOT NULL,
  dest_dir TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','done','failed')),
  manifest_hash TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT,
  PRIMARY KEY (project_id, id),
  FOREIGN KEY (project_id, revision_id) REFERENCES revisions(project_id, id)
);

CREATE TABLE journal (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  work_id TEXT,
  job_id TEXT,
  step TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 1,
  outcome TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER,
  consumption TEXT NOT NULL DEFAULT '',
  error_code TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX journal_project ON journal(project_id, id);

CREATE TABLE pilot_runs (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  pair_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('direto','estudio')),
  ord TEXT NOT NULL DEFAULT '',
  source_hash TEXT NOT NULL DEFAULT '',
  brief_id TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  tool_version TEXT NOT NULL DEFAULT '',
  attempts INTEGER NOT NULL DEFAULT 0,
  active_seconds REAL,
  elapsed_seconds REAL,
  cost_value REAL,
  cost_unit TEXT NOT NULL DEFAULT '',
  qa TEXT NOT NULL DEFAULT '',
  creative_verdict TEXT NOT NULL DEFAULT '',
  original_unchanged INTEGER,
  notes TEXT NOT NULL DEFAULT '',
  synthetic INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, id),
  FOREIGN KEY (project_id) REFERENCES projects(id)
);

CREATE TABLE connectors (
  kind TEXT PRIMARY KEY CHECK (kind IN ('blender','comfyui','ollama')),
  config TEXT NOT NULL DEFAULT '{}',
  last_test TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE selections (
  token TEXT PRIMARY KEY,
  purpose TEXT NOT NULL,
  path TEXT NOT NULL,
  created_at TEXT NOT NULL
);
