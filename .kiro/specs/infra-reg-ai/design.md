# Design: infra-reg-ai — AI-Powered Compliance Intelligence Platform

## Overview

This platform provides AI-powered compliance intelligence for banks, fintech companies, and payment providers operating under European financial regulations. It covers the full compliance lifecycle: transaction monitoring, AML detection, suspicious activity investigation, regulatory reporting, sanctions screening, GDPR automation, and EU AI Act compliance — all within a multi-tenant, data-sovereign architecture.

The system is designed as a set of loosely coupled microservices communicating over event streams and synchronous APIs. Each service owns its data store and exposes a versioned REST or gRPC interface. Tenant isolation is enforced at every layer — network, storage, and application — to meet the strict data residency and confidentiality requirements of European financial regulation.

### Key Design Principles

- **Regulation-first**: Every component is designed around a specific regulatory obligation (AML, GDPR, EU AI Act, DORA, MiCA).
- **Tenant isolation by default**: No shared mutable state between tenants; per-tenant encryption keys, schemas, and audit trails.
- **Explainable AI**: All ML model outputs include SHAP feature importance values; LLM outputs are grounded in retrieved evidence.
- **Immutable audit trail**: Every state change produces a cryptographically chained audit log entry.
- **Data sovereignty**: Storage placement is enforced at the infrastructure layer; cross-border transfers require attestation.

---

## Architecture

### High-Level System Diagram

```mermaid
graph TB
    subgraph Clients
        FE[React Dashboard]
        EXT[External Systems / Banks]
        REG[Regulators / FIUs]
    end

    subgraph Gateway Layer
        GW[API Gateway\nGo — OAuth2/JWT/Rate Limiting]
    end

    subgraph Core Services
        TIS[Transaction Ingestion Service\nGo]
        TPP[Transaction Processing Pipeline\nApache Flink]
        AIE[AI Analysis Engine\nPython/FastAPI]
        LLM[LLM Investigation Assistant\nPython/FastAPI]
        IWS[Investigation Workflow Service\nPython/FastAPI]
        RRE[Regulatory Reporting Engine\nPython/FastAPI]
        TPS[Training Pipeline Service\nPython/FastAPI]
        INF[Inference Service\nPython/FastAPI]
        ALS[Audit Log Service\nGo]
        DSE[Data Sovereignty Enforcer\nGo]
        GCS[GDPR Compliance Service\nPython/FastAPI]
        ACS[AI Act Compliance Service\nPython/FastAPI]
        ANA[Analytics Dashboard Backend\nGo]
    end

    subgraph Messaging
        KFK[Apache Kafka]
    end

    subgraph Data Stores
        PG[(PostgreSQL\nper-tenant schemas)]
        TS[(TimescaleDB\ntime-series risk scores)]
        ES[(Elasticsearch\ncase search)]
        RD[(Redis\ncache / rate limiting)]
        S3[(MinIO / S3\ndocuments / exports)]
        MR[(Model Registry\nMLflow)]
    end

    EXT --> GW
    FE --> GW
    GW --> TIS
    GW --> IWS
    GW --> RRE
    GW --> INF
    GW --> GCS
    GW --> ACS
    GW --> ANA
    GW --> ALS

    TIS --> KFK
    KFK --> TPP
    TPP --> AIE
    TPP --> KFK
    AIE --> KFK
    KFK --> IWS
    IWS --> LLM
    IWS --> RRE
    RRE --> REG

    TIS --> PG
    AIE --> TS
    IWS --> PG
    IWS --> ES
    ALS --> PG
    GCS --> PG
    ACS --> PG
    TPS --> MR
    INF --> MR
    RRE --> S3
    GCS --> S3
    ACS --> S3
    GW --> RD
    DSE --> PG
```

### Service Communication

- **Asynchronous (event-driven)**: Transaction ingestion, processing pipeline, alert generation, and case creation use Kafka topics. This decouples producers from consumers and enables replay for audit purposes.
- **Synchronous REST**: The API Gateway routes client requests to services via HTTP/REST. Services expose versioned `/v1/` endpoints.
- **Synchronous gRPC**: Internal service-to-service calls where low latency is required (e.g., Inference Service called by AI Analysis Engine, LLM Assistant called by Investigation Workflow Service).
- **Async webhook delivery**: Regulatory report submission and breach notifications use outbound webhooks with retry logic and delivery receipts.

### Kafka Topic Design

| Topic | Producer | Consumers | Purpose |
|---|---|---|---|
| `transactions.raw` | Transaction Ingestion | Processing Pipeline | Raw validated transactions |
| `transactions.enriched` | Processing Pipeline | AI Analysis Engine | KYC-enriched transactions |
| `alerts.generated` | AI Analysis Engine | Investigation Workflow | New alerts |
| `cases.created` | Investigation Workflow | Audit Log, Reporting | Case lifecycle events |
| `reports.submitted` | Regulatory Reporting | Audit Log | Report submission events |
| `audit.events` | All services | Audit Log Service | Immutable audit stream |
| `gdpr.requests` | GDPR Service | All data-owning services | DSAR / erasure fan-out |
| `models.trained` | Training Pipeline | Inference Service | Model promotion events |

---

## Components and Interfaces

### API Gateway (Go)

Responsibilities: OAuth 2.0 + PKCE token validation, JWT verification, tenant routing, rate limiting, request logging.

- Validates JWT on every request; extracts `tenant_id` and `roles` claims
- Enforces per-tenant rate limits via Redis sliding window counters
- Routes requests to downstream services based on path prefix
- Rejects requests with expired tokens (access token TTL: 15 min)
- Emits request/response audit events to `audit.events` Kafka topic

### Transaction Ingestion Service (Go)

Responsibilities: Accept transactions via REST and PSD2 AISP webhooks, validate against ISO 20022 schema, deduplicate, publish to Kafka.

- Validates incoming messages against ISO 20022 `pain.001` / `pacs.008` schemas
- Deduplication via Redis `SET NX` on `{tenant_id}:{transaction_id}` with 24h TTL
- Publishes validated transactions to `transactions.raw` topic with tenant partition key
- Returns `409 Conflict` for duplicate submissions

### Transaction Processing Pipeline (Apache Flink)

Responsibilities: Stream enrichment with KYC metadata, rule evaluation, feature extraction for ML models.

- Consumes `transactions.raw`, joins with KYC metadata from PostgreSQL (cached in Redis)
- Evaluates configurable rule sets (velocity checks, threshold rules, geographic rules)
- Extracts feature vectors for ML scoring
- Publishes enriched transactions to `transactions.enriched`
- Rule configurations stored per-tenant in PostgreSQL

### AI Analysis Engine (Python/FastAPI)

Responsibilities: Anomaly detection, risk scoring with SHAP explainability, model inference orchestration.

- Consumes `transactions.enriched`
- Runs isolation forest + LSTM autoencoder ensemble for anomaly detection
- Runs XGBoost/LightGBM risk scoring model; computes SHAP values via `shap` library
- Publishes alerts to `alerts.generated` when risk score exceeds tenant-configured threshold
- Calls Inference Service via gRPC for versioned model inference
- Stores risk scores in TimescaleDB with transaction timestamp

### LLM Investigation Assistant (Python/FastAPI)

Responsibilities: RAG-based case summarisation, SAR narrative generation, evidence synthesis.

- Retrieves case evidence from Elasticsearch using tenant-scoped index
- Constructs prompt with retrieved context (top-k chunks, k=5 by default)
- Calls vLLM-served Mistral 7B / Llama 3 8B fine-tuned model
- Returns structured narrative with source citations
- All retrieval is scoped to `tenant_id` — cross-tenant retrieval is blocked at query level

### Investigation Workflow Service (Python/FastAPI)

Responsibilities: Alert queue management, case lifecycle, four-eyes review enforcement, escalation.

- Consumes `alerts.generated`; creates cases in PostgreSQL
- Enforces four-eyes review: a case cannot be escalated unless a second reviewer (different `user_id`) has approved
- Exposes case CRUD endpoints and alert queue with filtering/sorting
- Calls LLM Assistant for case summaries on demand
- Publishes `cases.created` events

### Regulatory Reporting Engine (Python/FastAPI)

Responsibilities: SAR generation, XBRL report production, DORA incident reporting, regulator submission.

- Generates SAR documents from case data using Jinja2 templates
- Produces XBRL instance documents validated against EBA/ECB taxonomy
- Generates DORA incident reports per RTS requirements
- Submits reports to regulator endpoints via outbound webhooks with retry (exponential backoff, max 5 retries)
- Stores report artefacts in S3-compatible object storage

### Training Pipeline Service (Python/FastAPI)

Responsibilities: Federated learning coordination, model evaluation, model registry management.

- Coordinates FedAvg aggregation across tenant participants
- Injects Gaussian differential privacy noise (ε-DP) before aggregation
- Evaluates aggregated model on held-out validation set
- Registers approved models in MLflow Model Registry with version, metrics, and lineage metadata
- Publishes `models.trained` event on successful registration

### Inference Service (Python/FastAPI)

Responsibilities: Versioned model serving, synchronous and asynchronous inference, A/B testing.

- Loads models from MLflow Registry; serves via ONNX Runtime (CPU) or TensorRT (GPU)
- Exposes `/v1/inference/{model_name}` with version pinning support
- A/B test configuration stored in Redis; traffic split enforced at request routing layer
- Async inference mode: accepts request, returns `job_id`, result polled via `/v1/inference/jobs/{job_id}`
- SLA target: p99 < 200ms for synchronous risk score inference

### Audit Log Service (Go)

Responsibilities: Immutable append-only audit log, cryptographic hash chaining, tamper detection.

- Receives all audit events from `audit.events` Kafka topic
- Appends entries to append-only PostgreSQL table (no UPDATE/DELETE permissions on audit schema)
- Each entry includes: `entry_id`, `tenant_id`, `timestamp`, `actor_id`, `action`, `resource`, `payload_hash`, `prev_hash`
- `prev_hash` = SHA-256 of previous entry's canonical JSON; forms a hash chain per tenant
- Exposes `/v1/audit/verify` endpoint that recomputes and validates the chain

### Data Sovereignty Enforcer (Go)

Responsibilities: Enforce data residency rules, log cross-border transfers, generate attestations.

- Intercepts storage operations via sidecar proxy pattern
- Validates that write operations target storage regions permitted for the tenant's data residency policy
- Logs cross-border transfer events to `audit.events`
- Generates signed attestation records for compliance reporting

### GDPR Compliance Service (Python/FastAPI)

Responsibilities: DSAR automation, RoPA maintenance, DPIA management, breach notification workflow.

- DSAR: fans out data export requests to all data-owning services via `gdpr.requests` topic; aggregates responses; packages as encrypted ZIP in S3
- Erasure: fans out deletion requests; collects confirmation receipts; marks subject as erased in master registry
- RoPA: maintains record of processing activities per tenant
- DPIA: stores and versions data protection impact assessments
- Breach notification: triggers 72-hour notification workflow on breach event; tracks notification status to supervisory authority

### AI Act Compliance Service (Python/FastAPI)

Responsibilities: Technical documentation (Annex IV), conformity assessment, FRIA, bias monitoring.

- Maintains structured Annex IV documentation records per AI system version
- Generates conformity assessment documents from templates
- Stores Fundamental Rights Impact Assessments (FRIA)
- Computes demographic parity and equalised odds metrics over rolling 30-day prediction windows
- Stores bias metric time series in TimescaleDB; alerts when metrics breach configured thresholds

---

## Data Models

### Transaction

```json
{
  "transaction_id": "uuid",
  "tenant_id": "uuid",
  "message_type": "pacs.008",
  "amount": { "value": "10000.00", "currency": "EUR" },
  "debtor": { "iban": "DE89...", "name": "...", "kyc_id": "uuid" },
  "creditor": { "iban": "FR76...", "name": "...", "kyc_id": "uuid" },
  "timestamp": "2024-01-15T10:30:00Z",
  "channel": "SWIFT",
  "metadata": {},
  "ingested_at": "2024-01-15T10:30:01Z",
  "status": "ENRICHED | FLAGGED | CLEARED"
}
```

### Alert

```json
{
  "alert_id": "uuid",
  "tenant_id": "uuid",
  "transaction_id": "uuid",
  "risk_score": 0.87,
  "shap_values": { "amount": 0.42, "country_risk": 0.31, "velocity": 0.14 },
  "triggered_rules": ["VELOCITY_BREACH", "HIGH_RISK_JURISDICTION"],
  "model_version": "risk-scorer-v2.3.1",
  "status": "OPEN | ASSIGNED | CLOSED",
  "created_at": "2024-01-15T10:30:02Z"
}
```

### Case

```json
{
  "case_id": "uuid",
  "tenant_id": "uuid",
  "alert_ids": ["uuid"],
  "subject_entity_id": "uuid",
  "status": "OPEN | UNDER_REVIEW | PENDING_ESCALATION | ESCALATED | CLOSED",
  "assigned_to": "user_id",
  "reviewer_id": "user_id | null",
  "four_eyes_approved": false,
  "sar_id": "uuid | null",
  "created_at": "2024-01-15T10:31:00Z",
  "updated_at": "2024-01-15T11:00:00Z"
}
```

### Audit Log Entry

```json
{
  "entry_id": "uuid",
  "tenant_id": "uuid",
  "sequence_number": 1042,
  "timestamp": "2024-01-15T10:30:01.123Z",
  "actor_id": "user_id | service_id",
  "action": "TRANSACTION_INGESTED | ALERT_CREATED | CASE_ESCALATED | ...",
  "resource_type": "transaction | alert | case | report",
  "resource_id": "uuid",
  "payload_hash": "sha256:abc123...",
  "prev_hash": "sha256:def456...",
  "signature": "ed25519:..."
}
```

### Model Registry Entry (MLflow)

```
name: risk-scorer
version: 2.3.1
stage: Production | Staging | Archived
metrics: { auc_roc: 0.94, precision: 0.89, recall: 0.91 }
params: { n_estimators: 500, max_depth: 6 }
tags: { tenant_scope: global | {tenant_id}, dp_epsilon: 1.0 }
artifacts: model.onnx, shap_explainer.pkl, feature_schema.json
```

### GDPR Subject Record

```json
{
  "subject_id": "uuid",
  "tenant_id": "uuid",
  "data_categories": ["financial", "identity", "behavioral"],
  "processing_bases": ["contract", "legal_obligation"],
  "retention_until": "2031-01-15",
  "erasure_requested_at": "2024-01-15T09:00:00Z | null",
  "erasure_completed_at": "2024-01-15T09:05:00Z | null",
  "dsar_exports": [{ "export_id": "uuid", "requested_at": "...", "completed_at": "...", "s3_key": "..." }]
}
```

### AI Act Documentation Record

```json
{
  "system_id": "uuid",
  "tenant_id": "uuid",
  "system_name": "AML Risk Scorer",
  "risk_classification": "HIGH",
  "annex_iv": {
    "general_description": "...",
    "intended_purpose": "...",
    "version": "2.3.1",
    "training_data_description": "...",
    "performance_metrics": {},
    "human_oversight_measures": "...",
    "robustness_measures": "..."
  },
  "conformity_assessment_id": "uuid",
  "fria_id": "uuid",
  "bias_monitoring_enabled": true,
  "last_bias_report_at": "2024-01-01T00:00:00Z"
}
```

### Data Sovereignty Policy

```json
{
  "tenant_id": "uuid",
  "permitted_regions": ["eu-west-1", "eu-central-1"],
  "data_residency_country": "DE",
  "cross_border_transfer_allowed": false,
  "schrems_ii_safeguards": ["SCCs"],
  "attestation_required": true
}
```

---

## AI Architecture

### Transaction Anomaly Detection

An ensemble of two unsupervised models is used to detect anomalous transactions without requiring labelled fraud data:

1. **Isolation Forest**: Detects global outliers based on feature isolation depth. Fast, interpretable, effective for tabular features (amount, velocity, geography).
2. **LSTM Autoencoder**: Captures temporal behavioural patterns per entity. High reconstruction error signals anomalous sequences. Fine-tuned on per-tenant transaction history to establish behavioural baselines.

Ensemble scoring: `anomaly_score = 0.5 * isolation_score + 0.5 * lstm_reconstruction_error` (weights configurable per tenant). Scores are normalised to [0, 1].

### Risk Scoring with Explainability

XGBoost or LightGBM gradient boosted trees are trained on labelled datasets (confirmed SAR cases + cleared cases). SHAP (SHapley Additive exPlanations) values are computed for every prediction using the `shap` TreeExplainer, providing per-feature attribution that satisfies the EU AI Act's explainability requirements and supports investigator review.

### Sanctions Screening

Fuzzy name matching pipeline:
1. Normalise input name (Unicode normalisation, remove diacritics, lowercase)
2. Compute Jaro-Winkler similarity against all entries in the active sanctions list
3. Apply phonetic encoding (Soundex / Double Metaphone) for phonetic similarity
4. Combined score: `match_score = 0.7 * jaro_winkler + 0.3 * phonetic_similarity`
5. Block if `match_score >= threshold` (default 0.85, configurable per tenant)
6. Sanctions list cached in Redis; refreshed daily from OFAC, EU Consolidated List, UN Security Council

### LLM Investigation Assistant (RAG Architecture)

```
Evidence Documents (case notes, transaction records, KYC data)
        ↓ chunking + embedding (sentence-transformers)
Elasticsearch dense vector index (tenant-scoped)
        ↓ top-k retrieval (k=5) on query
Context window construction
        ↓
Mistral 7B / Llama 3 8B (fine-tuned on compliance domain, served via vLLM)
        ↓
Structured narrative with citations
```

Tenant isolation: all Elasticsearch queries include a mandatory `tenant_id` filter. The retrieval layer enforces this at the query construction level — it is not possible to retrieve documents from another tenant's index.

### Federated Learning

- **Protocol**: FedAvg (McMahan et al.) — weighted average of participant model updates
- **Differential Privacy**: Gaussian mechanism with clipping norm C=1.0 and noise multiplier σ=1.1 (ε ≈ 1.0 per round at δ=1e-5)
- **Coordinator**: Flower (flwr) framework manages round lifecycle, participant selection, and aggregation
- **Minimum participants**: 3 tenants per round (configurable); rounds with fewer participants are skipped
- **Model evaluation**: Aggregated model evaluated on a held-out global validation set before promotion

### Model Serving

- **ONNX Runtime**: All models exported to ONNX format for CPU inference. Enables hardware-agnostic deployment.
- **TensorRT**: GPU-accelerated inference for high-throughput scenarios (>1000 req/s). Models compiled to TensorRT engine at deployment time.
- **vLLM**: LLM serving with continuous batching and PagedAttention for high-throughput LLM inference.

### Bias Monitoring

Computed per 30-day rolling window over model predictions:
- **Demographic Parity**: `|P(ŷ=1|group=A) - P(ŷ=1|group=B)| ≤ threshold`
- **Equalised Odds**: `|TPR_A - TPR_B| ≤ threshold` and `|FPR_A - FPR_B| ≤ threshold`

Protected attributes: nationality, country of residence (proxied from transaction geography). Metrics stored in TimescaleDB. Alerts generated when metrics breach configured thresholds. Required by EU AI Act Article 9 (risk management) and Article 10 (data governance).

---

## Security Model

### Authentication

- OAuth 2.0 with PKCE for all client-facing flows (prevents authorisation code interception)
- JWT access tokens: 15-minute expiry, signed with RS256
- JWT refresh tokens: 8-hour expiry, stored server-side (revocable), rotated on use
- MFA enforcement: configurable per tenant policy (TOTP or WebAuthn)
- Service-to-service: mTLS with short-lived certificates issued by internal CA

### Authorisation

RBAC with tenant-scoped claims in JWT:

```json
{
  "sub": "user_id",
  "tenant_id": "uuid",
  "roles": ["analyst", "reviewer"],
  "permissions": ["alerts:read", "cases:write", "reports:read"]
}
```

Roles: `admin`, `analyst`, `reviewer`, `auditor`, `compliance_officer`, `api_client`. All permission checks performed at the service layer, not only at the gateway.

### Encryption

- **At rest**: AES-256-GCM with per-tenant keys managed in HashiCorp Vault (or cloud KMS). Key rotation on a 90-day schedule.
- **In transit**: TLS 1.3 enforced on all connections; TLS 1.2 deprecated.
- **Database**: PostgreSQL Transparent Data Encryption (TDE) as a secondary layer.
- **Object storage**: Server-side encryption with tenant-specific KMS keys.
- **Kafka**: TLS + SASL/SCRAM authentication; per-topic ACLs.

### Secrets Management

HashiCorp Vault (or AWS KMS / Azure Key Vault in cloud deployments):
- Dynamic database credentials (short-lived, auto-rotated)
- API keys for external services (sanctions list providers, regulator endpoints)
- Encryption key material (never leaves Vault; services use Vault Transit for encrypt/decrypt operations)

### Audit Log Integrity

Each audit log entry includes:
- `payload_hash`: SHA-256 of the entry's canonical JSON (excluding `prev_hash` and `signature`)
- `prev_hash`: SHA-256 of the previous entry in the tenant's chain
- `signature`: Ed25519 signature over `payload_hash + prev_hash` using a Vault-managed signing key

Tamper detection: recomputing the chain and verifying signatures detects any modification, insertion, or deletion of entries.

---

## Deployment Architecture

### Kubernetes

All services run as Kubernetes Deployments with:
- Horizontal Pod Autoscaler (HPA) based on CPU and custom Kafka consumer lag metrics
- Pod Disruption Budgets to ensure availability during rolling updates
- Network Policies enforcing service-to-service communication rules (deny-all default, explicit allow rules)
- Resource requests and limits defined per service

### Multi-Region Data Sovereignty

```
EU-WEST-1 (Ireland)          EU-CENTRAL-1 (Frankfurt)
┌─────────────────────┐      ┌─────────────────────┐
│ Namespace: tenant-A │      │ Namespace: tenant-B  │
│ Namespace: tenant-C │      │ Namespace: tenant-D  │
│ PostgreSQL (tenant) │      │ PostgreSQL (tenant)  │
│ Kafka (tenant ACLs) │      │ Kafka (tenant ACLs)  │
└─────────────────────┘      └─────────────────────┘
```

Tenant-to-region mapping is stored in the Data Sovereignty Enforcer. Kubernetes node affinity rules and Helm chart values enforce that tenant workloads and storage are placed in the correct region. Cross-region replication is disabled by default; enabled only with explicit attestation.

### Helm Charts

Each service has a Helm chart with:
- `values.yaml` defaults
- `values-{region}.yaml` overrides for region-specific configuration (storage endpoints, KMS ARNs, network policies)
- `values-{tenant}.yaml` for tenant-specific overrides (model versions, thresholds)

A `sovereign-constraints` Helm library chart provides reusable templates for node affinity, network policies, and storage class selection based on data residency requirements.

### CI/CD Pipeline

```
Code Push → Unit Tests → Integration Tests → Security Scan (Trivy, Semgrep)
         → Model Governance Gate (bias metrics, performance regression check)
         → Build Container Image → Push to Registry
         → Helm Upgrade (staging) → Smoke Tests
         → Manual Approval Gate → Helm Upgrade (production)
```

Model governance gate: blocks deployment if bias metrics exceed thresholds or if model performance regresses by >2% AUC-ROC vs. current production model.

### Infrastructure as Code

Terraform modules for:
- VPC and subnet configuration per region
- EKS / AKS cluster provisioning with sovereign cloud region targeting
- RDS PostgreSQL (Multi-AZ), ElastiCache Redis, MSK Kafka
- S3 / Azure Blob Storage with bucket policies enforcing regional data residency
- HashiCorp Vault cluster
- IAM roles and policies with least-privilege principle

---

## API Design

### POST /v1/transactions

Ingest a new transaction.

```http
POST /v1/transactions
Authorization: Bearer {jwt}
Content-Type: application/json

{
  "message_type": "pacs.008",
  "transaction_id": "TXN-2024-001234",
  "amount": { "value": "50000.00", "currency": "EUR" },
  "debtor": { "iban": "DE89370400440532013000", "name": "Acme GmbH" },
  "creditor": { "iban": "FR7630006000011234567890189", "name": "Supplier SA" },
  "timestamp": "2024-01-15T10:30:00Z",
  "channel": "SWIFT"
}
```

```json
// 202 Accepted
{
  "transaction_id": "TXN-2024-001234",
  "status": "ACCEPTED",
  "ingested_at": "2024-01-15T10:30:01.042Z"
}

// 409 Conflict (duplicate)
{ "error": "DUPLICATE_TRANSACTION", "transaction_id": "TXN-2024-001234" }

// 422 Unprocessable Entity (schema validation failure)
{ "error": "INVALID_ISO20022", "details": "Missing mandatory field: CdtTrfTxInf/Amt" }
```

### GET /v1/alerts

Retrieve alerts with filtering.

```http
GET /v1/alerts?status=OPEN&min_risk_score=0.7&page=1&page_size=20
Authorization: Bearer {jwt}
```

```json
// 200 OK
{
  "alerts": [
    {
      "alert_id": "a1b2c3d4-...",
      "transaction_id": "TXN-2024-001234",
      "risk_score": 0.87,
      "triggered_rules": ["VELOCITY_BREACH"],
      "status": "OPEN",
      "created_at": "2024-01-15T10:30:02Z"
    }
  ],
  "total": 142,
  "page": 1,
  "page_size": 20
}
```

### POST /v1/cases

Create a new investigation case.

```http
POST /v1/cases
Authorization: Bearer {jwt}
Content-Type: application/json

{
  "alert_ids": ["a1b2c3d4-..."],
  "subject_entity_id": "entity-uuid",
  "notes": "Initial review triggered by velocity breach"
}
```

```json
// 201 Created
{
  "case_id": "case-uuid",
  "status": "OPEN",
  "assigned_to": "analyst-user-id",
  "created_at": "2024-01-15T10:35:00Z"
}
```

### GET /v1/cases/{case_id}/summary

Request LLM-generated case summary.

```http
GET /v1/cases/case-uuid/summary
Authorization: Bearer {jwt}
```

```json
// 200 OK
{
  "case_id": "case-uuid",
  "summary": "The subject entity conducted 14 transactions totalling EUR 420,000 over 48 hours, representing a 340% deviation from their 90-day baseline. Three transactions were routed through high-risk jurisdictions (Iran, North Korea). KYC records indicate the entity is registered as a sole trader with declared annual turnover of EUR 80,000...",
  "evidence_sources": [
    { "type": "transaction", "id": "TXN-2024-001234" },
    { "type": "kyc_record", "id": "kyc-uuid" }
  ],
  "generated_at": "2024-01-15T10:36:01Z",
  "model_version": "mistral-7b-compliance-v1.2"
}
```

### POST /v1/inference/risk-score

Synchronous risk score inference.

```http
POST /v1/inference/risk-score
Authorization: Bearer {jwt}
Content-Type: application/json

{
  "transaction_id": "TXN-2024-001234",
  "features": {
    "amount_eur": 50000.0,
    "country_risk_score": 0.8,
    "velocity_7d": 14,
    "days_since_kyc_refresh": 180
  },
  "model_version": "risk-scorer-v2.3.1"
}
```

```json
// 200 OK
{
  "transaction_id": "TXN-2024-001234",
  "risk_score": 0.87,
  "shap_values": {
    "amount_eur": 0.42,
    "country_risk_score": 0.31,
    "velocity_7d": 0.14,
    "days_since_kyc_refresh": 0.00
  },
  "model_version": "risk-scorer-v2.3.1",
  "inference_latency_ms": 12
}
```

### POST /v1/reports/sar

Generate and submit a SAR.

```http
POST /v1/reports/sar
Authorization: Bearer {jwt}
Content-Type: application/json

{
  "case_id": "case-uuid",
  "reporting_entity": { "name": "Acme Bank AG", "lei": "529900T8BM49AURSDO55" },
  "submission_target": "BaFin",
  "narrative_override": null
}
```

```json
// 202 Accepted
{
  "sar_id": "sar-uuid",
  "status": "SUBMITTED",
  "submitted_at": "2024-01-15T11:00:00Z",
  "regulator_reference": "BaFin-2024-REF-001234"
}
```

### GET /v1/audit/logs

Query audit logs.

```http
GET /v1/audit/logs?resource_type=case&resource_id=case-uuid&from=2024-01-15T00:00:00Z
Authorization: Bearer {jwt}
```

```json
// 200 OK
{
  "entries": [
    {
      "entry_id": "entry-uuid",
      "timestamp": "2024-01-15T10:35:00Z",
      "actor_id": "analyst-user-id",
      "action": "CASE_CREATED",
      "resource_type": "case",
      "resource_id": "case-uuid",
      "payload_hash": "sha256:abc123..."
    }
  ],
  "chain_valid": true
}
```

### GET /v1/gdpr/dsar/{subject_id}

Initiate or retrieve a DSAR export.

```http
GET /v1/gdpr/dsar/subject-uuid
Authorization: Bearer {jwt}
```

```json
// 200 OK (export ready)
{
  "subject_id": "subject-uuid",
  "export_id": "export-uuid",
  "status": "COMPLETE",
  "download_url": "https://storage.../dsar-export-uuid.zip?signed=...",
  "expires_at": "2024-01-16T11:00:00Z",
  "data_categories": ["financial_transactions", "kyc_records", "audit_events"],
  "completed_at": "2024-01-15T11:05:00Z"
}

// 202 Accepted (export in progress)
{
  "subject_id": "subject-uuid",
  "export_id": "export-uuid",
  "status": "IN_PROGRESS",
  "estimated_completion": "2024-01-15T11:05:00Z"
}
```

---

## Technology Stack

| Layer | Technology | Rationale |
|---|---|---|
| API Gateway | Go (custom) | High throughput, low latency; native goroutine concurrency for connection handling |
| Transaction Ingestion | Go | High-throughput message processing; ISO 20022 XML parsing |
| AI/ML Services | Python (FastAPI) | Ecosystem compatibility with PyTorch, XGBoost, SHAP, Flower |
| Stream Processing | Apache Flink | Stateful stream processing with exactly-once semantics; native Kafka integration |
| Message Broker | Apache Kafka | Durable, replayable event log; per-tenant topic partitioning |
| ML Models | PyTorch, XGBoost, LightGBM | PyTorch for LSTM autoencoder; XGBoost/LightGBM for gradient boosted risk scoring |
| Explainability | SHAP | Industry standard for tree model and deep learning explanations; EU AI Act alignment |
| Model Serving | ONNX Runtime, TensorRT | Hardware-agnostic (ONNX); GPU acceleration (TensorRT) |
| LLM | Mistral 7B / Llama 3 8B (fine-tuned) | Open weights; fine-tunable on compliance domain; deployable on-premises for data sovereignty |
| LLM Serving | vLLM | Continuous batching; PagedAttention; high throughput |
| RAG Orchestration | LangChain | Retrieval chain construction; prompt management |
| Federated Learning | Flower (flwr) | Production-grade FL framework; supports FedAvg, DP noise injection |
| Primary Database | PostgreSQL (per-tenant schemas) | ACID compliance; row-level security for tenant isolation |
| Time-Series | TimescaleDB | PostgreSQL extension; efficient time-series queries for risk scores and bias metrics |
| Search | Elasticsearch | Full-text and dense vector search for case evidence and LLM RAG retrieval |
| Cache / Rate Limiting | Redis | Sub-millisecond latency; atomic operations for deduplication and rate limiting |
| Object Storage | MinIO / AWS S3 / Azure Blob | S3-compatible API; sovereign cloud compatible |
| Frontend | React + TypeScript | Type safety; component ecosystem |
| Data Visualisation | D3.js | Entity relationship graphs; custom compliance dashboards |
| Frontend Data Fetching | TanStack Query | Server state management; caching; background refetch |
| Container Orchestration | Kubernetes | Industry standard; namespace isolation for multi-tenancy |
| Package Management | Helm | Kubernetes application packaging; environment-specific values |
| Infrastructure as Code | Terraform | Multi-cloud; sovereign cloud region targeting |
| Secrets Management | HashiCorp Vault | Dynamic secrets; Transit encryption; cloud KMS integration |
| Observability | Prometheus + Grafana | Metrics collection; alerting; compliance SLA dashboards |
| Distributed Tracing | OpenTelemetry + Jaeger | Request tracing across services |
| Cloud | AWS EU regions / Azure EU regions | GDPR-compliant EU data residency; sovereign cloud options available |

---

## Development Roadmap

### Phase 1 — MVP (Months 1–4)

Core compliance infrastructure: transaction ingestion, rule-based monitoring, case management, SAR generation, audit logging.

- Transaction Ingestion Service (ISO 20022 validation, deduplication, Kafka publishing)
- Transaction Processing Pipeline (rule evaluation: velocity, threshold, geography)
- Alert queue and basic case management UI
- SAR generation from case data (Jinja2 templates, PDF/XML output)
- Audit Log Service (append-only, hash chaining)
- API Gateway (OAuth 2.0, JWT, rate limiting)
- Multi-tenant PostgreSQL schema isolation
- Basic React dashboard (alert queue, case list, SAR status)

Deliverable: A working compliance platform that can ingest transactions, generate rule-based alerts, manage cases, and produce SAR documents.

### Phase 2 — AI Risk Engine (Months 5–8)

Replace rule-only detection with ML-powered risk scoring and anomaly detection.

- AI Analysis Engine (XGBoost/LightGBM risk scoring with SHAP)
- Isolation Forest + LSTM Autoencoder anomaly detection
- Sanctions screening service (Jaro-Winkler + phonetic matching)
- Model Registry (MLflow) with versioning and lineage
- TimescaleDB for risk score time series
- Explainability UI (SHAP waterfall charts in dashboard)
- Per-tenant model fine-tuning pipeline (supervised)

Deliverable: AI-powered risk scoring with explainability, sanctions screening, and model governance.

### Phase 3 — LLM, Federated Learning, GDPR (Months 9–12)

Advanced AI capabilities and regulatory automation.

- LLM Investigation Assistant (RAG over case evidence, vLLM serving)
- Federated Learning Pipeline (Flower, FedAvg, differential privacy)
- GDPR Compliance Service (DSAR automation, erasure, RoPA, DPIA, breach notification)
- EU AI Act Compliance Service (Annex IV documentation, conformity assessment, FRIA)
- Bias monitoring (demographic parity, equalised odds, 30-day windows)
- Data Sovereignty Enforcer (storage boundary enforcement, attestation)

Deliverable: LLM-assisted investigations, privacy-preserving collaborative learning, full GDPR and EU AI Act compliance automation.

### Phase 4 — Inference API, DORA, Cross-Tenant Intelligence (Months 13–18)

Platform maturity: external inference API, DORA reporting, cross-tenant network.

- Inference Service API (versioned endpoints, A/B testing, async mode)
- DORA incident reporting automation (RTS-compliant report generation and submission)
- Cross-tenant intelligence network (opt-in federated threat intelligence sharing)
- Data sovereignty attestation dashboard
- XBRL reporting for prudential supervisors
- Advanced analytics (entity graph, network analysis, export)
- SLA monitoring and compliance dashboards

Deliverable: A fully productionised platform with external API, automated DORA reporting, and cross-tenant threat intelligence.

---

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Transaction Ingestion Validation and Deduplication

*For any* transaction submitted to the ingestion service, if the transaction conforms to the ISO 20022 schema it should be accepted and stored exactly once — submitting the same `transaction_id` a second time should return a `409 Conflict` and leave the stored transaction count unchanged.

**Validates: Requirements 1.1, 1.2, 1.3**

### Property 2: Risk Score Completeness

*For any* transaction processed by the AI Analysis Engine, the resulting risk score output should contain a numeric score in [0, 1] and a non-empty map of SHAP feature importance values whose absolute values sum to approximately the model's base value plus the score (within floating-point tolerance).

**Validates: Requirements 2.2, 2.3**

### Property 3: Alert Routing Correctness

*For any* alert generated by the AI Analysis Engine, the alert should appear in exactly one investigator queue corresponding to the alert's tenant and risk tier — it should not appear in queues belonging to other tenants.

**Validates: Requirements 3.1**

### Property 4: Four-Eyes Review Enforcement

*For any* case in `PENDING_ESCALATION` status, attempting to escalate it with the same `user_id` as the original assignee should be rejected — escalation should only succeed when a distinct `reviewer_id` has approved.

**Validates: Requirements 3.2**

### Property 5: SAR Field Completeness

*For any* case with sufficient evidence, the generated SAR document should contain all mandatory regulatory fields (reporting entity LEI, subject identity, transaction details, narrative, submission timestamp) — no mandatory field should be absent or null.

**Validates: Requirements 4.1**

### Property 6: XBRL Schema Validity

*For any* XBRL instance document produced by the Regulatory Reporting Engine, validating it against the applicable EBA/ECB taxonomy should produce zero schema validation errors.

**Validates: Requirements 4.2**

### Property 7: Sanctions Screening Match Consistency

*For any* name submitted for sanctions screening, if the name is present in the sanctions list (or a fuzzy variant above the configured threshold), the transaction should be blocked and an alert generated — and if the name is clearly absent (score below threshold), the transaction should proceed unblocked.

**Validates: Requirements 5.1, 5.2**

### Property 8: Tenant Data Isolation

*For any* two distinct tenants A and B, a query authenticated as tenant A should never return data records whose `tenant_id` is B — tenant isolation must hold across all data stores (PostgreSQL, Elasticsearch, TimescaleDB, Redis, S3).

**Validates: Requirements 6.1, 6.2**

### Property 9: Data Sovereignty Boundary Enforcement

*For any* write operation targeting a tenant's data, the storage region of the written data should be within the set of permitted regions defined in that tenant's data sovereignty policy — writes targeting non-permitted regions should be rejected and logged.

**Validates: Requirements 7.1**

### Property 10: DSAR Export Completeness

*For any* data subject with records stored across the platform, a completed DSAR export should contain all personal data records associated with that subject's `subject_id` — no record present before the DSAR request should be absent from the export.

**Validates: Requirements 8.1**

### Property 11: Erasure Completeness

*For any* data subject for whom an erasure request has been completed, querying any data store for records associated with that `subject_id` should return zero results (subject to legal hold exceptions explicitly recorded in the system).

**Validates: Requirements 8.2**

### Property 12: AI Act Documentation Completeness

*For any* high-risk AI system registered in the platform, its Annex IV documentation record should contain non-null values for all seven mandatory fields defined in EU AI Act Annex IV (general description, intended purpose, version, training data description, performance metrics, human oversight measures, robustness measures).

**Validates: Requirements 9.1**

### Property 13: Bias Metrics Presence

*For any* 30-day window in which a high-risk AI model has produced predictions, the bias monitoring service should have computed and stored both demographic parity and equalised odds metrics for that window — neither metric should be absent.

**Validates: Requirements 9.3**

### Property 14: Federated Aggregation Correctness

*For any* federated learning round with N participating tenants, the aggregated model weights should equal the weighted average of participant updates (weighted by dataset size) plus Gaussian noise — the deviation from the unnoised weighted average should be consistent with the configured noise multiplier σ.

**Validates: Requirements 10.1**

### Property 15: Model Registry Round Trip

*For any* model that completes training and passes evaluation, registering it in the Model Registry and then querying the registry by name and version should return the same model artefact, metrics, and metadata that were registered.

**Validates: Requirements 10.2**

### Property 16: Inference SLA

*For any* synchronous risk score inference request, the response latency (measured from request receipt to response sent) should be below the configured SLA threshold (default p99 < 200ms) under normal load conditions.

**Validates: Requirements 11.1**

### Property 17: A/B Traffic Split Accuracy

*For any* A/B test configuration specifying a traffic split of p% to model version A and (100-p)% to model version B, over a sufficiently large sample of requests (N ≥ 1000), the observed routing ratio should be within 5 percentage points of the configured split.

**Validates: Requirements 11.2**

### Property 18: Audit Log Completeness

*For any* action performed on any resource in the system, exactly one audit log entry should be written for that action — no action should produce zero entries, and no action should produce duplicate entries.

**Validates: Requirements 12.1**

### Property 19: Audit Log Tamper Detection

*For any* audit log chain, if any entry is modified, deleted, or inserted out of sequence, recomputing the hash chain should produce a mismatch at the point of tampering — the integrity verification endpoint should return `chain_valid: false`.

**Validates: Requirements 12.2**

---

## Error Handling

### Transaction Ingestion Errors

| Error | HTTP Status | Behaviour |
|---|---|---|
| Invalid ISO 20022 schema | 422 | Reject with field-level validation errors; do not publish to Kafka |
| Duplicate transaction | 409 | Reject with `DUPLICATE_TRANSACTION` error; idempotent |
| Tenant not found | 403 | Reject; log to audit |
| Kafka publish failure | 503 | Return 503; retry with exponential backoff (3 attempts); dead-letter queue after exhaustion |

### AI Inference Errors

| Error | Behaviour |
|---|---|
| Model not found / version unavailable | Return 404; fall back to previous stable version if configured |
| Inference timeout (>500ms) | Return 503; log latency breach; alert on-call |
| SHAP computation failure | Return risk score without SHAP values; flag `shap_available: false` in response |
| Feature schema mismatch | Return 422 with schema diff |

### LLM Assistant Errors

| Error | Behaviour |
|---|---|
| Retrieval returns zero documents | Return summary with `evidence_sources: []` and a disclaimer |
| LLM generation timeout | Return 503; do not return partial output |
| Context window exceeded | Truncate retrieved chunks to fit; log truncation event |

### Regulatory Reporting Errors

| Error | Behaviour |
|---|---|
| Regulator endpoint unavailable | Retry with exponential backoff (max 5 attempts, max delay 1h); alert compliance officer |
| XBRL validation failure | Block submission; return validation errors; require manual review |
| SAR narrative generation failure | Fall back to template-only narrative; flag for manual review |

### GDPR / Erasure Errors

| Error | Behaviour |
|---|---|
| Data-owning service unavailable during DSAR fan-out | Mark service as `PENDING`; retry; complete export with available data; note missing service in export manifest |
| Erasure confirmation not received within SLA | Escalate to compliance officer; log as `ERASURE_INCOMPLETE` |

### General Patterns

- All services return structured error responses: `{ "error": "ERROR_CODE", "message": "...", "request_id": "uuid" }`
- All errors are emitted to the `audit.events` Kafka topic
- Circuit breakers (via Resilience4j / Go `circuitbreaker`) protect downstream service calls
- Dead-letter queues capture unprocessable Kafka messages for manual review

---

## Testing Strategy

### Dual Testing Approach

Both unit tests and property-based tests are required. They are complementary:

- **Unit tests** verify specific examples, integration points, edge cases, and error conditions. They are fast and deterministic.
- **Property-based tests** verify universal properties across many randomly generated inputs. They catch edge cases that example-based tests miss and provide stronger correctness guarantees.

### Unit Testing

Focus areas:
- ISO 20022 schema validation logic (valid and invalid message examples)
- Deduplication logic (first submission accepted, second rejected)
- Four-eyes review enforcement (same user rejected, different user accepted)
- SAR template rendering (known case data produces expected output fields)
- XBRL document structure (known input produces valid XBRL)
- Audit log hash chain construction (known sequence produces expected hashes)
- Sanctions screening (known name variants against test list)
- DSAR fan-out and aggregation (mock service responses produce complete export)
- Bias metric computation (known prediction distributions produce expected metric values)

Avoid writing unit tests for every permutation of inputs — property tests handle that.

### Property-Based Testing

**Library selection by language**:
- Python services: `hypothesis` (mature, well-documented, integrates with pytest)
- Go services: `gopter` or `rapid`

**Configuration**: Each property test must run a minimum of **100 iterations**. For critical security properties (tenant isolation, audit log tamper detection), use a minimum of **500 iterations**.

**Tag format**: Each property test must include a comment referencing the design property:
```
# Feature: infra-reg-ai, Property {N}: {property_text}
```

**Property test implementations** (one test per property):

| Property | Test Approach |
|---|---|
| P1: Transaction ingestion deduplication | Generate random valid ISO 20022 transactions; submit twice; verify second returns 409 and count unchanged |
| P2: Risk score completeness | Generate random feature vectors; call risk scorer; verify score ∈ [0,1] and SHAP values present |
| P3: Alert routing correctness | Generate alerts for random tenants; verify each alert appears only in its tenant's queue |
| P4: Four-eyes review enforcement | Generate cases; attempt escalation with same user; verify rejection; attempt with different user; verify success |
| P5: SAR field completeness | Generate random case data; produce SAR; verify all mandatory fields non-null |
| P6: XBRL schema validity | Generate random reporting data; produce XBRL; validate against taxonomy |
| P7: Sanctions screening consistency | Generate name variants above/below threshold; verify block/pass behaviour |
| P8: Tenant data isolation | Generate data for two tenants; query as each tenant; verify no cross-tenant results |
| P9: Data sovereignty enforcement | Generate write operations for tenants with various residency policies; verify region placement |
| P10: DSAR export completeness | Store random records for a subject; request DSAR; verify all records present in export |
| P11: Erasure completeness | Store random records; request erasure; verify zero records remain |
| P12: AI Act documentation completeness | Generate AI system registrations; verify all Annex IV fields non-null |
| P13: Bias metrics presence | Generate prediction windows; verify both metrics computed for each window |
| P14: Federated aggregation correctness | Generate random participant updates; aggregate; verify weighted average + noise bounds |
| P15: Model registry round trip | Register random model artefacts; query by version; verify artefact identity |
| P16: Inference SLA | Generate random inference requests under load; verify p99 latency < 200ms |
| P17: A/B traffic split accuracy | Send N=1000 requests with configured split; verify observed ratio within 5pp of configured |
| P18: Audit log completeness | Perform random actions; verify exactly one audit entry per action |
| P19: Audit log tamper detection | Build valid chain; mutate random entry; verify `chain_valid: false` |

### Integration Testing

- End-to-end transaction flow: ingest → enrich → score → alert → case → SAR
- Federated learning round: participant updates → aggregation → registry → inference
- GDPR flow: store data → DSAR request → export → erasure → verify empty
- Audit chain: perform actions → export chain → verify integrity

### Performance Testing

- Transaction ingestion throughput: target 10,000 TPS sustained
- Inference latency: p50 < 50ms, p99 < 200ms at 500 concurrent requests
- LLM summary generation: p99 < 5s
- DSAR export: complete within 1 hour for subjects with up to 10,000 records
