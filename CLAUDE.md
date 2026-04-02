# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

This repository contains **infra-reg-ai** - an AI-Powered Compliance Intelligence Platform for banks, fintech companies, and payment providers operating under European financial regulations (AML, GDPR, EU AI Act, DORA, MiCA).

**Important**: This workspace is a clone of the `regl` WebGL library repository, but the actual project being developed is the fintech compliance platform. The `.kiro/` directory contains all project specifications, requirements, design documents, and development guidelines.

## Platform Architecture

The platform provides end-to-end compliance automation:
- **Transaction monitoring** (ISO 20022 validation, AML detection)
- **Sanctions screening** (OFAC, EU, UN lists with fuzzy matching)
- **AI risk scoring** (XGBoost/LightGBM + SHAP explainability)
- **Investigation workflow** (case management, four-eyes review)
- **Regulatory reporting** (SAR, XBRL, DORA incidents)
- **LLM investigation assistant** (RAG-based case summarization via Mistral 7B/Llama 3 8B)
- **GDPR automation** (DSAR, erasure, RoPA, DPIA, breach notification)
- **EU AI Act compliance** (Annex IV documentation, bias monitoring, FRIA)
- **Federated learning** (privacy-preserving cross-tenant ML with differential privacy)

### Technology Stack

**Backend Services**:
- **Go**: API Gateway, Transaction Ingestion, Audit Log, Data Sovereignty Enforcer
- **Python/FastAPI**: AI Analysis, LLM Assistant, Investigation Workflow, Regulatory Reporting, GDPR/AI Act services
- **Apache Flink**: Stream processing pipeline (KYC enrichment, rule evaluation)

**Data Stores**:
- **PostgreSQL**: Multi-tenant with per-tenant schemas + row-level security
- **TimescaleDB**: Risk score time-series data
- **Elasticsearch**: Case search, RAG retrieval with dense vectors
- **Redis**: Cache, rate limiting, deduplication (24h TTL)
- **Kafka**: Event streaming (`transactions.raw`, `alerts.generated`, `audit.events`, etc.)
- **MLflow**: Model registry with versioning and lineage

**AI/ML Stack**:
- **XGBoost/LightGBM**: Risk scoring models
- **Isolation Forest + LSTM Autoencoder**: Anomaly detection ensemble
- **Mistral 7B / Llama 3 8B**: LLM for case summarization (served via vLLM)
- **SHAP**: Model explainability (TreeExplainer)
- **Flower (flwr)**: Federated learning coordination with FedAvg + Gaussian DP

**Frontend**:
- **React + TypeScript**: Dashboard UI
- **D3.js**: SHAP waterfall charts, entity relationship graphs
- **TanStack Query**: Server state management

**Infrastructure**:
- **Kubernetes**: Multi-region orchestration with namespace isolation
- **Helm**: Service packaging with `sovereign-constraints` library chart
- **Terraform**: IaC for VPC, EKS/AKS, RDS, MSK, S3 with regional enforcement
- **HashiCorp Vault**: Secrets management, per-tenant encryption keys

## Key Project Files

### Specifications (.kiro/specs/infra-reg-ai/)
- [requirements.md](.kiro/specs/infra-reg-ai/requirements.md) - Detailed functional requirements with traceability
- [tasks.md](.kiro/specs/infra-reg-ai/tasks.md) - **18-month implementation plan** with 4 phases, 457 tasks, property-based test specs
- [design.md](.kiro/specs/infra-reg-ai/design.md) - **Complete technical architecture**: service diagrams, data models, API specs, 19 correctness properties

### Development Guidelines (.kiro/steering/)
Domain-specific compliance and engineering standards:
- [fintech.md](.kiro/steering/fintech.md) - **Financial precision** (no floats for money, ISO 4217, banker's rounding, UTC timestamps)
- [iso20022-best-practices.md](.kiro/steering/iso20022-best-practices.md) - ISO 20022 messaging (XSD validation, raw XML storage, error mapping)
- [mica-compliance-standards.md](.kiro/steering/mica-compliance-standards.md) - MiCA crypto-asset compliance (token classification, on-chain analytics)
- [security-best-practices.md](.kiro/steering/security-best-practices.md) - Security patterns (OAuth 2.0, mTLS, encryption)
- [development-standards.md](.kiro/steering/development-standards.md) - General coding standards
- Additional: `cdk-best-practices.md`, `docker-best-practices.md`, `python-best-practices.md`, `typescript-best-practices.md`, `react-best-practices.md`, `testing-best-practices.md`, `mcp-best-practices.md`, `git-best-practices.md`

## Critical Development Rules

### 1. Financial Data Handling
⚠️ **NEVER use `float` or `double` for monetary values**
- **Python**: Use `decimal.Decimal` class: `Decimal("100.05")`
- **Go**: Use `shopspring/decimal` or `math/big`
- **PostgreSQL**: Use `NUMERIC(20, 4)` type
- **Currency codes**: ISO 4217 3-letter strings ("EUR", "USD")
- **Rounding**: Banker's Rounding (Round Half to Even) by default
- **Timestamps**: UTC everywhere, microsecond precision for transactions, ISO 8601 format

### 2. ISO 20022 Messages
- Validate ALL `pacs.008`, `pain.001` messages against XSD schemas before business logic
- Store raw XML for audit trail (S3 or PostgreSQL)
- Preserve `MsgId` and `CreDtTm` throughout processing lifecycle
- Map validation errors to ISO 20022 codes (e.g., `RC01` for invalid format)
- Use strictly typed mapping functions (no generic dict/map parsing)

### 3. Idempotency & Transaction Safety
- ALL state-changing POST endpoints MUST support `Idempotency-Key` header
- Store idempotency keys in Redis with 24h TTL
- Return cached original response on retry with same key
- Implement **Exactly-Once Semantics** in Flink pipelines
- Use `transaction_id + tenant_id` as deduplication key
- Wrap money movements in database transactions with `SELECT ... FOR UPDATE` or OCC

### 4. Multi-Tenant Isolation
**Tenant ID MUST be in every query** - enforced at all layers:
- PostgreSQL: Per-tenant schemas + row-level security (RLS)
- Redis: Key prefixes with tenant_id
- Elasticsearch: Mandatory `tenant_id` filter at query construction level
- Kafka: Tenant partition keys + ACLs
- Network: Deny-all default, explicit allow rules per service
- Encryption: Per-tenant keys in Vault (90-day rotation)
- Data sovereignty: Regional placement enforced via sidecar proxy

### 5. Audit Trail
Every state change MUST emit event to `audit.events` Kafka topic:
- Hash chaining: `prev_hash = SHA-256(previous entry's canonical JSON)`
- Ed25519 signatures using Vault-managed signing key
- Append-only PostgreSQL table (no UPDATE/DELETE permissions)
- Schema: `entry_id`, `tenant_id`, `sequence_number`, `timestamp`, `actor_id`, `action`, `resource_type`, `resource_id`, `payload_hash`, `prev_hash`, `signature`
- Tamper detection via `/v1/audit/verify` endpoint

### 6. AI/ML Requirements
- **Explainability**: All risk scores MUST include SHAP feature attribution values
- **Bias monitoring**: Compute demographic parity + equalized odds every 30 days
- **Model versioning**: Store in MLflow with metrics, lineage, `dp_epsilon` tag
- **SLA**: p99 inference latency < 200ms (synchronous), p99 < 5s (LLM)
- **A/B testing**: Traffic split configuration in Redis
- **Federated learning**: FedAvg + Gaussian DP (ε ≈ 1.0 per round, δ=1e-5)

## Development Workflow (4 Phases - 18 Months)

Currently in **planning phase** - no implementation code exists yet.

### Phase 1 - MVP (Months 1-4)
Core compliance infrastructure with basic rules-based monitoring

**Infrastructure**:
- Kubernetes + Kafka + Vault + PostgreSQL multi-tenant setup
- Network policies (deny-all default)
- Per-tenant encryption keys

**Services to implement**:
- API Gateway (Go): OAuth 2.0 + PKCE, JWT validation, rate limiting, routing
- Transaction Ingestion (Go): ISO 20022 validation, Redis deduplication, Kafka publishing
- Transaction Processing Pipeline (Flink): KYC enrichment, rule evaluation (velocity/threshold/geography)
- Investigation Workflow (Python): Alert queue, case CRUD, four-eyes review enforcement
- Regulatory Reporting (Python): SAR generation (Jinja2 templates), XBRL validation
- Audit Log Service (Go): Hash chaining, append-only storage, tamper detection
- Basic React dashboard: Alert queue, case list, SAR status

**Property tests**: P1, P3, P4, P5, P8, P18, P19 (see design.md)

### Phase 2 - AI Risk Engine (Months 5-8)
Replace rules with ML-powered detection

**Infrastructure**:
- TimescaleDB for risk score time-series
- MLflow Model Registry

**Services to implement**:
- AI Analysis Engine (Python): XGBoost/LightGBM + SHAP, Isolation Forest + LSTM ensemble
- Sanctions Screening (Python): Jaro-Winkler + phonetic matching, Redis-cached lists
- Inference Service (Python): ONNX Runtime, versioned endpoints, A/B testing
- SHAP explainability UI (React + D3.js): Waterfall charts

**Property tests**: P2, P7, P15, P16, P17

### Phase 3 - LLM, Federated Learning, GDPR (Months 9-12)
Advanced AI + regulatory automation

**Infrastructure**:
- Elasticsearch with dense vector index (RAG)
- vLLM serving infrastructure

**Services to implement**:
- LLM Investigation Assistant (Python): RAG retrieval, vLLM client (Mistral 7B/Llama 3 8B)
- Training Pipeline (Python): Flower FL coordinator, FedAvg + DP, model evaluation
- GDPR Compliance Service (Python): DSAR fan-out, erasure, RoPA, DPIA, breach notification (72h)
- AI Act Compliance Service (Python): Annex IV CRUD, conformity assessment, FRIA, bias monitoring
- Data Sovereignty Enforcer (Go): Sidecar proxy, region validation, attestation

**Property tests**: P9, P10, P11, P12, P13, P14

### Phase 4 - Platform Maturity (Months 13-18)
Production readiness and advanced features

**Features**:
- TensorRT GPU inference (>1000 req/s)
- DORA incident automation (RTS-compliant reports)
- Cross-tenant threat intelligence network (opt-in)
- Entity relationship graphs (D3.js network analysis)
- Terraform IaC modules (VPC, EKS, RDS, S3 with regional residency)
- CI/CD with model governance gate (bias thresholds, performance regression checks)
- Observability: Prometheus + Grafana + Jaeger (OpenTelemetry)

## Testing Strategy

### Dual Testing Approach
Both unit tests AND property-based tests are **required** and complementary:

**Unit Tests**: Specific examples, integration points, edge cases, error paths
- ISO 20022 valid/invalid message parsing
- Deduplication logic (first accepted, second rejected)
- Four-eyes review (same user rejected, different user accepted)
- SAR template rendering
- XBRL structure validation
- Audit hash chain construction

**Property-Based Tests**: Universal properties across random inputs
- **Python services**: Use `hypothesis` library
- **Go services**: Use `gopter` or `rapid`
- **Minimum iterations**: 100 for standard properties, **500 for security-critical** (P8, P9, P19)
- **Tag format**: `# Feature: infra-reg-ai, Property {N}: {property_text}`

### 19 Critical Correctness Properties

(See [design.md](.kiro/specs/infra-reg-ai/design.md) for full specifications)

| Property | Description | Validates |
|----------|-------------|-----------|
| P1 | Transaction ingestion deduplication | Req 1.1, 1.2, 1.3 |
| P2 | Risk score completeness (score ∈ [0,1], SHAP present) | Req 2.2, 2.3 |
| P3 | Alert routing correctness (no cross-tenant leaks) | Req 3.1 |
| P4 | Four-eyes review enforcement | Req 3.2 |
| P5 | SAR field completeness | Req 4.1 |
| P6 | XBRL schema validity | Req 4.2 |
| P7 | Sanctions screening match consistency | Req 5.1, 5.2 |
| **P8** | **Tenant data isolation** (500 iterations) | Req 6.1, 6.2 |
| **P9** | **Data sovereignty boundary enforcement** (500 iterations) | Req 7.1 |
| P10 | DSAR export completeness | Req 8.1 |
| P11 | Erasure completeness | Req 8.2 |
| P12 | AI Act documentation completeness | Req 9.1 |
| P13 | Bias metrics presence | Req 9.3 |
| P14 | Federated aggregation correctness | Req 10.1 |
| P15 | Model registry round trip | Req 10.2 |
| P16 | Inference SLA (p99 < 200ms) | Req 11.1 |
| P17 | A/B traffic split accuracy | Req 11.2 |
| P18 | Audit log completeness | Req 12.1 |
| **P19** | **Audit log tamper detection** (500 iterations) | Req 12.2 |

## Commands (When Implementation Begins)

Currently **no implementation code exists** - project is in planning phase.

When development starts:

### Testing
```bash
# Python services
pytest -v tests/
pytest tests/test_risk_scorer.py -k "property"  # Property tests only
pytest --hypothesis-show-statistics

# Go services
go test ./... -v
go test -run TestProperty ./...  # Property tests only
```

### Running Services Locally
```bash
# Infrastructure
docker-compose up -d  # PostgreSQL, Redis, Kafka, Vault
# or
kubectl apply -f k8s/local/

# Python service (FastAPI)
uvicorn app.main:app --reload --port 8001

# Go service
go run cmd/api-gateway/main.go
```

### Model Training & Registry
```bash
# Train risk scorer
python scripts/train_risk_scorer.py --config config/model.yaml

# Register in MLflow
python scripts/register_model.py \
  --model-path models/risk-scorer-v1.0.0 \
  --metrics metrics.json \
  --tag dp_epsilon=1.0

# Deploy to inference service
kubectl rollout restart deployment/inference-service
```

## Data Models (Key Examples)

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
  "status": "OPEN | ASSIGNED | CLOSED"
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
  "action": "TRANSACTION_INGESTED | ALERT_CREATED | CASE_ESCALATED",
  "resource_type": "transaction | alert | case | report",
  "resource_id": "uuid",
  "payload_hash": "sha256:abc123...",
  "prev_hash": "sha256:def456...",
  "signature": "ed25519:..."
}
```

## API Design Patterns

### Synchronous REST
```http
POST /v1/transactions
Authorization: Bearer {jwt}
Idempotency-Key: {uuid}
Content-Type: application/json

{
  "message_type": "pacs.008",
  "amount": { "value": "50000.00", "currency": "EUR" },
  "debtor": { "iban": "DE89...", "name": "Acme GmbH" },
  "creditor": { "iban": "FR76...", "name": "Supplier SA" },
  "timestamp": "2024-01-15T10:30:00Z"
}

# Response:
# 202 Accepted: { "transaction_id": "...", "status": "ACCEPTED" }
# 409 Conflict: { "error": "DUPLICATE_TRANSACTION" }
# 422 Unprocessable Entity: { "error": "INVALID_ISO20022", "details": "..." }
```

### Kafka Event Streaming
**Topics**: `transactions.raw`, `transactions.enriched`, `alerts.generated`, `cases.created`, `reports.submitted`, `audit.events`, `gdpr.requests`, `models.trained`

Partitioning: By `tenant_id` for tenant isolation

## Security Model

- **Authentication**: OAuth 2.0 + PKCE, RS256 JWT (15 min expiry), 8h refresh tokens (rotated)
- **Authorization**: RBAC with tenant-scoped JWT claims (`roles`, `permissions`)
- **Encryption at rest**: AES-256-GCM, per-tenant Vault keys (90-day rotation)
- **Encryption in transit**: TLS 1.3 (TLS 1.2 deprecated)
- **Service-to-service**: mTLS with short-lived internal CA certificates
- **Database**: PostgreSQL TDE as secondary layer
- **Secrets**: Vault dynamic credentials, Transit encryption

## Regulatory Alignment

- **AML/CFT**: Transaction monitoring, risk scoring, SAR generation, sanctions screening
- **GDPR**: DSAR (max 1h for 10K records), erasure, RoPA, DPIA, breach notification (72h)
- **EU AI Act**: Annex IV documentation (7 mandatory fields), bias monitoring (30-day windows), FRIA, conformity assessment
- **DORA**: Incident reporting (RTS-compliant), circuit breakers, graceful degradation, CRR with sovereignty checks
- **MiCA**: Crypto-asset classification, on-chain analytics, wallet screening, market abuse detection

## Important Workflow

Before implementing any feature:

1. **Read [tasks.md](.kiro/specs/infra-reg-ai/tasks.md)** - Find your phase and task number
2. **Read [design.md](.kiro/specs/infra-reg-ai/design.md)** - Understand architecture, data models, API contracts
3. **Read relevant steering doc** in `.kiro/steering/` - Follow domain-specific compliance standards
4. **Implement with property test** - Write property test FIRST, then implementation
5. **Verify requirements** - Check task references (e.g., "Requirements: 1.1, 1.2") are satisfied

## Notes

- This is a **greenfield project** - no legacy code, no technical debt
- Follow **regulation-first design** - every component maps to a compliance obligation
- Prioritize **explainability** and **auditability** over raw performance
- **Data sovereignty** is non-negotiable - enforce at infrastructure layer via Terraform + sidecar
- Use **.kiro/steering/** docs as compliance guardrails - they prevent violations before code review
