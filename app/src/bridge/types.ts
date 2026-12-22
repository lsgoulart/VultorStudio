/**
 * Contrato IPC v1 do VultorStudio. Fonte única dos tipos no frontend.
 * Espelha os DTOs serde (camelCase) de `src-tauri/src/commands`.
 * Toda regra de negócio vive no Rust: a UI exibe estes dados e envia intenções.
 */

export type Iso = string; // UTC, RFC 3339
export type Digest = string; // SHA-256 em hexadecimal, 64 caracteres
/** Valor JSON livre: campos de registro (proveniência, medidas do laudo) que o núcleo grava como vieram. */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type AgentId = 'gestor' | 'arte' | 'modelagem' | 'qa';

/** Erro tipado devolvido por qualquer comando. Mensagens já vêm em PT-BR. */
export interface StudioError {
  code: string;
  message: string;
  action: string | null;
  retryable: boolean;
  traceId: string;
}

/**
 * Evento `studio:change`. Ignorar duplicados e projetos alheios; reler snapshot em lacuna de `seq`.
 * `projectId: '*'` com `seq: 0` avisa que o estado dos conectores mudou: reler o projeto aberto.
 */
export interface ChangeEvent {
  projectId: string;
  seq: number;
  entity: string;
  id: string;
  revision: number;
  state: string;
  progress?: number;
  traceId: string;
}

// ───────────────────────── Projetos ─────────────────────────

export type ProjectKind = 'normal' | 'example' | 'test_copy';

export interface ProjectSummary {
  id: string;
  name: string;
  kind: ProjectKind;
  createdAt: Iso;
  updatedAt: Iso;
  openedAt: Iso | null;
  lockVersion: number;
  assetCount: number;
  pendingDecisions: number;
  activeJobs: number;
}

export interface PlannerSetting {
  mode: 'guided' | 'ollama';
  model: string | null;
}

export interface ProjectDetail extends ProjectSummary {
  style: string;
  exclusions: string;
  /** Pasta de exportação escolhida na caixa nativa. Só para exibição. */
  exportDirLabel: string | null;
  planner: PlannerSetting;
  /** Checkpoint do ComfyUI escolhido para este projeto, quando houver. */
  checkpoint: string | null;
}

// ───────────────────────── Peças ─────────────────────────

export type AnchorRef =
  | { kind: 'object'; name: string }
  | { kind: 'world'; pointMm: [number, number, number]; label: string };

export interface CodeMessage {
  code: string;
  message: string;
}

export interface InspectedObject {
  name: string;
  type: string;
  parent: string | null;
  editable: boolean;
  reasons: CodeMessage[];
  materials: string[];
  triangles: number;
  vertices: number;
  dimensionsMm: [number, number, number];
  /** Caixa do objeto no mundo, em milímetros. O núcleo sempre envia; nenhuma tela depende dela. */
  bboxMm?: { min: [number, number, number]; max: [number, number, number] };
  /** Origem do objeto no mundo, em milímetros. O núcleo sempre envia; nenhuma tela depende dela. */
  originMm?: [number, number, number];
  thumbDigest: Digest | null;
  /** `candidate`: pode ser alvo. `protected`: deve ficar intacto. */
  role: 'candidate' | 'protected';
}

export interface InspectedAnchor {
  name: string;
  worldMm: [number, number, number];
  nearestMesh: string | null;
  distanceMm: number;
}

export interface Inspection {
  /** SHA-256 da cena inspecionada. O núcleo sempre envia; nenhuma tela depende dele. */
  digest?: Digest;
  blender: string;
  unit: { system: string; scaleLength: number; mmPerUnit: number };
  frame: number;
  camera: string | null;
  objects: InspectedObject[];
  anchors: InspectedAnchor[];
  impediments: CodeMessage[];
}

export interface AssetHead {
  activeSheetId: string | null;
  approvedRevisionId: string | null;
  versionCounter: number;
  lockVersion: number;
}

export interface AssetView {
  id: string;
  name: string;
  family: 'slingshot' | 'generic';
  origin: 'created' | 'imported' | 'example';
  originNote: string;
  sourceName: string | null;
  sourceDigest: Digest | null;
  inspectionState: 'none' | 'pending' | 'ready' | 'failed' | 'blocked';
  inspection: Inspection | null;
  target: string | null;
  anchor: AnchorRef | null;
  head: AssetHead;
  /** Melhor miniatura disponível: vista da versão aprovada, conceito ativo ou inspeção. */
  thumbDigest: Digest | null;
  createdAt: Iso;
  updatedAt: Iso;
}

// ───────────────────────── Gestor ─────────────────────────

export interface Mention {
  token: string;
  agent: AgentId;
}

export type Area = 'mapa' | 'gestor' | 'arte' | 'modelagem' | 'qualidade' | 'comparador' | 'biblioteca' | 'conectores' | 'piloto';

export interface RouteRef {
  area: Area;
  assetId?: string;
  workId?: string;
  revisionId?: string;
}

export interface AttachmentView {
  id: string;
  name: string;
  mime: string;
  bytes: number;
  width: number;
  height: number;
  digest: Digest;
  messageId: string | null;
}

export interface PlanTest {
  ruleId: string;
  label: string;
  unit: string;
  expected: number;
  limit: number;
}

export type Intent = 'concept' | 'build_slingshot' | 'scale' | 'review' | 'revise' | 'clarify';

/** Plano tipado produzido pelo Gestor e validado no Rust. Só ele dispara trabalho. */
export interface PlanView {
  id: string;
  provider: 'guided' | 'ollama';
  model: string | null;
  intent: Intent;
  /** Interpretação em PT-BR mostrada antes do trabalho. */
  interpretation: string;
  operation: string;
  agents: AgentId[];
  assetId: string | null;
  target: string | null;
  anchor: AnchorRef | null;
  factor: number | null;
  count: number | null;
  prompt: string | null;
  invariants: string[];
  tests: PlanTest[];
  /** Etapas em ordem, com dependência linear (cada uma depende da anterior). */
  steps: { agent: AgentId; label: string }[];
  reference: { sheetId: string | null; conceptId: string | null; baseRevisionId: string | null; sourceDigest: Digest | null };
  warnings: string[];
}

export interface QuestionOption {
  id: string;
  label: string;
  detail: string;
  thumbDigest: Digest | null;
}

export interface QuestionView {
  id: string;
  kind: 'target' | 'anchor' | 'asset' | 'factor' | 'scope';
  prompt: string;
  options: QuestionOption[];
  answered: boolean;
  answer: string | null;
}

export interface MessageView {
  id: string;
  author: 'director' | 'manager';
  kind: 'text' | 'plan' | 'question' | 'status' | 'limit' | 'handoff' | 'error';
  text: string;
  mentions: Mention[];
  attachments: AttachmentView[];
  plan: PlanView | null;
  question: QuestionView | null;
  workId: string | null;
  assetId: string | null;
  route: RouteRef | null;
  createdAt: Iso;
}

export interface ThreadView {
  id: string;
  messages: MessageView[];
  draft: { text: string; updatedAt: Iso | null };
  /** Anexos já gravados e ainda não enviados (chips do composer). */
  pendingAttachments: AttachmentView[];
}

// ───────────────────────── Trabalhos e fila ─────────────────────────

export type WorkState =
  | 'awaiting_info'
  | 'ready'
  | 'running'
  | 'validating'
  | 'in_review'
  | 'approved'
  | 'rejected'
  | 'blocked'
  | 'cancelled'
  | 'interrupted'
  | 'qa_failed'
  | 'failed'
  | 'stale';

export interface ActionRef {
  label: string;
  /** Nome de comando IPC a chamar, quando a ação é direta. */
  command: string | null;
  route: RouteRef | null;
}

export interface WorkView {
  id: string;
  assetId: string;
  kind: 'concept' | 'create' | 'scale';
  title: string;
  state: WorkState;
  stateLabel: string;
  /** Quem está com a peça agora. */
  agent: AgentId;
  blockReason: string | null;
  actions: ActionRef[];
  attempts: number;
  corrections: number;
  correctionsLeft: number;
  plan: PlanView | null;
  currentRevisionId: string | null;
  jobIds: string[];
  createdAt: Iso;
  updatedAt: Iso;
}

export type JobKind = 'inspect' | 'concept' | 'scale' | 'render' | 'qa_scale' | 'build' | 'qa_create';
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';

export interface JobView {
  id: string;
  workId: string | null;
  assetId: string | null;
  kind: JobKind;
  agent: AgentId;
  label: string;
  attempt: number;
  status: JobStatus;
  statusLabel: string;
  progress: number; // 0..1
  progressLabel: string;
  error: StudioError | null;
  cancellable: boolean;
  retryable: boolean;
  createdAt: Iso;
  startedAt: Iso | null;
  finishedAt: Iso | null;
  durationMs: number | null;
}

// ───────────────────────── Arte ─────────────────────────

export type ConceptOrigin = 'comfyui' | 'import' | 'sketch';

export interface ConceptView {
  id: string;
  assetId: string;
  batchId: string | null;
  variantIndex: number;
  origin: ConceptOrigin;
  /** "Gerada por IA · ComfyUI", "Importada", "Esboço geométrico (sem IA)". */
  originLabel: string;
  state: 'queued' | 'generating' | 'ready' | 'failed' | 'cancelled' | 'interrupted';
  stateLabel: string;
  digest: Digest | null;
  width: number | null;
  height: number | null;
  seed: string | null;
  promptOriginal: string;
  promptEffective: string;
  negative: string;
  /** Provedor, versão, checkpoint, hash do grafo, parâmetros, duração, custo conhecido ou "desconhecido". Inclui `ai` (booleano) e, no esboço, as cores por material. */
  provenance: Record<string, JsonValue>;
  error: StudioError | null;
  jobId: string | null;
  parentConceptId: string | null;
  durationMs: number | null;
  createdAt: Iso;
}

export type PointKey = 'top' | 'bottom' | 'leftTip' | 'rightTip' | 'fork' | 'grip';
export type MaterialKey = 'wood' | 'leather' | 'metal' | 'gem' | 'band';
export type Vec2 = [number, number];

export interface MaterialEntry {
  /** `#RRGGBB` sRGB. */
  color: string;
  source: 'amostra' | 'manual';
  /** Posição normalizada da amostra na imagem intrínseca, quando veio do conta-gotas. */
  at: Vec2 | null;
}

/** Conteúdo editável da ficha. Pontos normalizados (0..1) sobre a imagem intrínseca, origem no canto superior esquerdo. */
export interface SheetPayload {
  recipe: 'slingshot.v1' | null;
  view: 'front';
  annotationFrame: { width: number; height: number };
  points: Partial<Record<PointKey, Vec2>>;
  heightMm: number | null;
  materials: Partial<Record<MaterialKey, MaterialEntry>>;
  inferred: { gripRadiusMm: number; pouchDepthMm: number };
  preserve: string[];
  /** Notas por região: ponto e texto, mesmo sem inpainting. */
  notes: { at: Vec2 | null; text: string }[];
  /** Direitos e origem declarados pelo diretor. */
  rights: string;
  budget: { triangles: number; slots: number };
}

export interface SheetDerived {
  mmPerPx: number;
  spanMm: number;
  pointsMm: Record<PointKey, Vec2>;
}

export interface SheetView {
  id: string;
  assetId: string;
  revision: number;
  conceptId: string;
  state: 'draft' | 'approved' | 'superseded';
  stateLabel: string;
  payload: SheetPayload;
  imageDigest: Digest;
  /** Hash do registro serializado de forma estável, presente depois da aprovação. */
  packageHash: Digest | null;
  /** Medidas derivadas das marcações, quando já calculáveis. */
  derived: SheetDerived | null;
  /** O que falta para aprovar. Vazio libera "Aprovar conceito e enviar à Modelagem". */
  missing: CodeMessage[];
  author: string;
  lockVersion: number;
  createdAt: Iso;
  updatedAt: Iso;
  approvedAt: Iso | null;
}

// ───────────────────────── Modelagem, QA e revisão ─────────────────────────

export type RevisionState =
  | 'building'
  | 'candidate'
  | 'qa_failed'
  | 'qa_error'
  | 'in_review'
  | 'approved'
  | 'rejected'
  | 'changes_requested'
  | 'stale'
  | 'failed'
  | 'cancelled';

export interface WarningView {
  code: string;
  message: string;
}

export interface RevisionView {
  id: string;
  assetId: string;
  workId: string | null;
  kind: 'baseline' | 'create' | 'scale';
  /** Versão exata, monotônica por peça. */
  version: number;
  attempt: number;
  state: RevisionState;
  stateLabel: string;
  parentRevisionId: string | null;
  sheetId: string | null;
  blendDigest: Digest | null;
  glbDigest: Digest | null;
  /** Vistas da candidata por nome: `camera`, `front`, `side`, `three_quarter`, `clay_front`, `clay_side`, `clay_three_quarter`, `flat_front`, `silhouette`. */
  views: Record<string, Digest>;
  /** As mesmas vistas rendidas da base, com câmera, luz e exposição idênticas. Vazio na primeira criação. */
  baseViews: Record<string, Digest>;
  /** Rótulo da câmera usada: "Câmera do projeto" ou "Estúdio (câmera temporária idêntica)". */
  cameraLabel: string;
  measurements: Record<string, number>;
  /** Partes editáveis do fonte, quando criado pelo estúdio. */
  parts: { name: string; kind: string; material: string; editable: string }[];
  /** De onde veio cada valor: ficha, amostra, estimado. */
  provenance: { param: string; value: string; source: string }[];
  limitations: string[];
  warnings: WarningView[];
  acknowledged: string[];
  staleReason: string | null;
  manifestHash: Digest | null;
  latestQaRunId: string | null;
  isCurrent: boolean;
  canApprove: boolean;
  /** Pendências que impedem a aprovação, em PT-BR. */
  blockers: string[];
  note: string;
  createdAt: Iso;
  approvedAt: Iso | null;
}

export type QaVerdict = 'pass' | 'fail' | 'error' | 'inconclusive';

export interface QaCheckView {
  ruleId: string;
  label: string;
  expected: number | null;
  measured: number | null;
  unit: string;
  limit: number | null;
  mandatory: boolean;
  verdict: 'pass' | 'fail' | 'inconclusive';
  verdictLabel: string;
  evidence: string;
  action: string;
}

export interface QaRunView {
  id: string;
  revisionId: string;
  attempt: number;
  mode: 'scale' | 'create';
  verdict: QaVerdict;
  /** "Aprovado", "Reprovado", "Falha técnica" (distinta de reprovação), "Inconclusivo". */
  verdictLabel: string;
  candidateHash: Digest;
  rulesHash: Digest;
  blender: string | null;
  error: StudioError | null;
  checks: QaCheckView[];
  /** Medidas do laudo, como o Qualidade gravou: números, vetores e, na criação, grupos (caixa, cores, partes, junção, GLB). */
  measurements: Record<string, JsonValue>;
  notes: string[];
  durationMs: number | null;
  createdAt: Iso;
}

export interface Region {
  view: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DecisionView {
  id: string;
  assetId: string;
  revisionId: string | null;
  sheetId: string | null;
  kind: 'approve_concept' | 'approve' | 'reject' | 'request_changes' | 'restore' | 'acknowledge';
  kindLabel: string;
  comment: string;
  region: Region | null;
  actor: string;
  createdAt: Iso;
}

export interface ExportView {
  id: string;
  revisionId: string;
  state: 'pending' | 'done' | 'failed';
  stateLabel: string;
  destLabel: string;
  manifestHash: Digest | null;
  error: StudioError | null;
  createdAt: Iso;
  finishedAt: Iso | null;
}

// ───────────────────────── Mapa ─────────────────────────

export type NodeState = 'idle' | 'working' | 'waiting' | 'blocked' | 'done';

export interface MapItem {
  assetId: string;
  workId: string | null;
  state: NodeState;
  label: string;
  blockReason: string | null;
  route: RouteRef;
}

/** Estado do nó = pior estado entre os itens, nesta ordem: blocked, waiting, working, done, idle. */
export interface MapNode {
  id: AgentId;
  name: string;
  role: string;
  state: NodeState;
  stateLabel: string;
  activity: string;
  items: MapItem[];
}

export interface MapEdge {
  from: AgentId;
  to: AgentId;
  kind: 'flow' | 'reuse' | 'return';
  label: string;
  active: boolean;
  assetIds: string[];
}

/** Decisão pendente do diretor, com ação direta. */
export interface PendingDecision {
  id: string;
  kind: 'answer_question' | 'choose_concept' | 'approve_concept' | 'review_revision' | 'qa_failed' | 'blocked' | 'export_pending';
  title: string;
  detail: string;
  agent: AgentId;
  assetId: string | null;
  workId: string | null;
  route: RouteRef;
}

// ───────────────────────── Conectores, piloto e diário ─────────────────────────

export type ConnectorKind = 'blender' | 'comfyui' | 'ollama';

export interface ConnectorView {
  kind: ConnectorKind;
  name: string;
  status: 'ok' | 'missing' | 'error' | 'untested';
  statusLabel: string;
  version: string | null;
  capabilities: string[];
  /** Checkpoints (ComfyUI) ou modelos instalados (Ollama). */
  models: string[];
  selectedModel: string | null;
  /** Endereço em loopback ou rótulo do executável. */
  endpoint: string | null;
  lastTestAt: Iso | null;
  problem: string | null;
  solution: string | null;
  /** O que continua disponível sem este conector. */
  fallbacks: string[];
}

export interface PilotRun {
  id: string;
  pairId: string;
  mode: 'direto' | 'estudio';
  order: string;
  sourceHash: string;
  briefId: string;
  model: string;
  toolVersion: string;
  attempts: number;
  activeSeconds: number | null;
  elapsedSeconds: number | null;
  costValue: number | null;
  costUnit: string;
  qa: string;
  creativeVerdict: string;
  originalUnchanged: boolean | null;
  notes: string;
  synthetic: boolean;
  createdAt: Iso;
}

export interface PilotPair {
  pairId: string;
  directSeconds: number | null;
  studioSeconds: number | null;
  /** 100 × (direto − estúdio) / direto, com tempo ativo. Nulo se o par for inválido. */
  reductionPct: number | null;
  valid: boolean;
  reason: string | null;
}

export interface PilotView {
  runs: PilotRun[];
  pairs: PilotPair[];
  /** Mediana das reduções dos pares válidos. Nunca média. */
  medianReductionPct: number | null;
  syntheticOnly: boolean;
  note: string;
}

export interface JournalRow {
  id: number;
  workId: string | null;
  jobId: string | null;
  step: string;
  attempt: number;
  outcome: string;
  durationMs: number | null;
  consumption: string;
  errorCode: string;
  detail: string;
  createdAt: Iso;
}

// ───────────────────────── Snapshot ─────────────────────────

/** Projeção completa de um projeto. A UI relê depois de cada evento e de cada falha de comando. */
export interface Snapshot {
  project: ProjectDetail;
  lastSeq: number;
  assets: AssetView[];
  works: WorkView[];
  jobs: JobView[];
  nodes: MapNode[];
  edges: MapEdge[];
  decisions: PendingDecision[];
  thread: ThreadView;
  concepts: ConceptView[];
  sheets: SheetView[];
  revisions: RevisionView[];
  qaRuns: QaRunView[];
  history: DecisionView[];
  exports: ExportView[];
  connectors: ConnectorView[];
  pilot: PilotView;
  journal: JournalRow[];
}

// ───────────────────────── Comandos ─────────────────────────

/** Token opaco devolvido pela caixa nativa. O JS nunca envia caminho em texto. */
export interface Selection {
  token: string;
  label: string;
  bytes: number | null;
}

export type PickPurpose = 'blend' | 'image' | 'export_dir' | 'blender_exe' | 'csv_dir';

interface Req {
  /** UUID gerado pela UI por intenção do usuário. Repetir com o mesmo payload devolve o mesmo resultado. */
  requestId: string;
}
interface InProject extends Req {
  projectId: string;
}

export interface SubmitResult {
  messageId: string;
  replyIds: string[];
  workIds: string[];
}

export interface SketchParams {
  /** Vocabulário limitado do esboço geométrico. */
  shape: 'y_slingshot' | 'disc' | 'bar';
  widthPct: number;
  colors: Partial<Record<MaterialKey, string>>;
  note: string;
}

/**
 * Mapa de comandos IPC v1. `in` é o payload e `out` o DTO de sucesso.
 * Falhas rejeitam a Promise com `StudioError`.
 */
export interface Commands {
  // Workspace
  list_projects: { in: Record<string, never>; out: ProjectSummary[] };
  create_project: { in: Req & { name: string; example: boolean }; out: ProjectSummary };
  open_project: { in: { projectId: string }; out: Snapshot };
  rename_project: { in: InProject & { name: string; expectedRevision: number }; out: ProjectSummary };
  duplicate_project: { in: InProject & { name: string | null }; out: ProjectSummary };
  get_snapshot: { in: { projectId: string }; out: Snapshot };
  update_project: {
    in: InProject & { expectedRevision: number; style: string; exclusions: string; planner: PlannerSetting; checkpoint: string | null };
    out: ProjectDetail;
  };
  set_export_dir: { in: InProject & { selectionToken: string }; out: ProjectDetail };

  // Peças e arquivos
  create_asset: { in: InProject & { name: string; family: 'slingshot' | 'generic' }; out: AssetView };
  rename_asset: { in: InProject & { assetId: string; name: string }; out: AssetView };
  import_asset: { in: InProject & { selectionToken: string; name: string | null; originNote: string }; out: { assetId: string; jobId: string } };
  inspect_source: { in: InProject & { assetId: string }; out: { jobId: string } };
  set_target: { in: InProject & { assetId: string; target: string; anchor: AnchorRef }; out: AssetView };
  attach_bytes: { in: InProject & { name: string; mime: string; dataBase64: string }; out: AttachmentView };
  remove_attachment: { in: InProject & { attachmentId: string }; out: { removed: boolean } };

  // Gestor
  save_draft: { in: { projectId: string; text: string }; out: { updatedAt: Iso } };
  submit_message: { in: InProject & { text: string; attachmentIds: string[]; assetId: string | null }; out: SubmitResult };
  answer_clarification: { in: InProject & { messageId: string; optionId: string }; out: SubmitResult };
  get_plan: { in: { projectId: string; workId: string }; out: PlanView };

  // Serviços
  probe_connector: { in: { kind: ConnectorKind; projectId: string | null }; out: ConnectorView };
  configure_connector: {
    in: Req & {
      kind: ConnectorKind;
      /** Blender: token da caixa nativa, ou nulo para detecção automática. */
      selectionToken: string | null;
      /** ComfyUI e Ollama: endereço em loopback, por exemplo `http://127.0.0.1:8188`. Nulo restaura o padrão. */
      baseUrl: string | null;
      /** Checkpoint ou modelo padrão. */
      model: string | null;
    };
    out: ConnectorView;
  };

  // Arte
  generate_concepts: {
    in: InProject & {
      assetId: string;
      prompt: string;
      negative: string;
      count: number; // 1..4
      seed: string | null; // inteiro em texto, quando o diretor fixa
      width: number;
      height: number;
      parentConceptId: string | null;
    };
    out: { batchId: string; conceptIds: string[]; jobIds: string[] };
  };
  list_concepts: { in: { projectId: string; assetId: string }; out: ConceptView[] };
  import_concept: {
    in: InProject & { assetId: string; selectionToken: string | null; name: string | null; dataBase64: string | null };
    out: ConceptView;
  };
  save_sketch: { in: InProject & { assetId: string; params: SketchParams; pngBase64: string }; out: ConceptView };
  save_markup: {
    in: InProject & { assetId: string; conceptId: string; sheetId: string | null; expectedRevision: number; payload: SheetPayload };
    out: SheetView;
  };
  approve_concept: { in: InProject & { assetId: string; sheetId: string; expectedRevision: number }; out: { sheet: SheetView; workId: string | null } };

  // Produção
  start_model: { in: InProject & { assetId: string; sheetId: string }; out: { workId: string } };
  cancel_job: { in: InProject & { jobId: string }; out: { status: JobStatus; remoteMayFinish: boolean } };
  retry_job: { in: InProject & { jobId: string }; out: { jobId: string } };
  /** Nova tentativa do trabalho a partir da base intacta ("Corrigir e revalidar", "Nova tentativa"). */
  retry_work: { in: InProject & { workId: string; reason: string }; out: { workId: string; revisionId: string | null } };
  cancel_work: { in: InProject & { workId: string }; out: { state: WorkState } };
  /** Revalida a mesma candidata em novo processo de QA. */
  run_qa: { in: InProject & { revisionId: string }; out: { jobId: string } };
  get_report: { in: { projectId: string; qaRunId: string }; out: QaRunView };

  // Revisão
  acknowledge_warning: { in: InProject & { revisionId: string; code: string }; out: RevisionView };
  request_changes: { in: InProject & { revisionId: string; comment: string; region: Region | null }; out: DecisionView };
  reject_revision: { in: InProject & { revisionId: string; comment: string }; out: DecisionView };
  /** `expectedRevision` é `head.lockVersion` da peça exibida. */
  approve_revision: { in: InProject & { revisionId: string; expectedRevision: number }; out: { decision: DecisionView; head: AssetHead } };
  restore_revision: { in: InProject & { assetId: string; revisionId: string; expectedRevision: number }; out: { decision: DecisionView; head: AssetHead } };
  /** Sem token usa a pasta do projeto ou a pasta padrão de exportações. Sempre cria subpasta nova. */
  export_release: { in: InProject & { revisionId: string; selectionToken: string | null }; out: ExportView };
  retry_export: { in: InProject & { exportId: string }; out: ExportView };

  // Piloto e diário
  save_pilot_run: { in: InProject & { run: Omit<PilotRun, 'id' | 'createdAt'> & { id: string | null } }; out: PilotRun };
  delete_pilot_run: { in: InProject & { runId: string }; out: { removed: boolean } };
  export_pilot_csv: { in: InProject & { selectionToken: string | null }; out: { destLabel: string; rows: number } };
  export_journal_csv: { in: InProject & { selectionToken: string | null }; out: { destLabel: string; rows: number } };
}

export type CommandName = keyof Commands;

/** Ponte entre a UI e o núcleo. Implementações: Tauri (produção) e ponte de teste (fora de `src/`). */
export interface Bridge {
  call<K extends CommandName>(command: K, payload: Commands[K]['in']): Promise<Commands[K]['out']>;
  /** Bytes decodificados de uma imagem do projeto. `maxSide` 0 devolve o tamanho real. */
  blob(projectId: string, digest: Digest, maxSide?: number): Promise<Blob>;
  /** Abre a caixa nativa no Rust. Devolve nulo se o usuário cancelar. */
  pick(purpose: PickPurpose): Promise<Selection | null>;
  /** Abre a pasta de uma exportação concluída no Explorador. */
  reveal(projectId: string, exportId: string): Promise<void>;
  onChange(handler: (event: ChangeEvent) => void): Promise<() => void>;
}
