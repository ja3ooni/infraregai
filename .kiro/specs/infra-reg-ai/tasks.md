# Implementation Plan: infra-reg-ai — AI-Powered Compliance Intelligence Platform

## Overview

Phased implementation across 4 development phases (18 months). Each phase builds on the previous, starting with core compliance infrastructure and progressing to AI risk engines, LLM/federated learning, and platform maturity. Tasks are ordered to ensure no orphaned code — each step integrates into the previous.

---

## Phase 1 — MVP (Months 1–4): Core Compliance Infrastructure

- [ ] 1. Set up Kubernetes base infrastructure and shared tooling
  - Create Kubernetes namespace manifests with network policies (deny-all default, explicit allow rules)
  - Define RBAC roles and service accounts per service
  - Set up Kafka cluster with topic definitions, ACLs, and schema registry
  - Configure HashiCorp Vault with per-tenant encryption key paths and Transit secrets engine
  - Create base Helm library chart `sovereign-constraints` with node affinity and storage class templates
  - _Requirements: 6.1, 6.2, 7.1_

- [ ] 2. Implement multi-tenant PostgreSQL schema isolation
  - Create per-tenant schema provisioning scripts with row-level security policies
  - Implement tenant schema migration tooling (one migration per tenant schema)
  - Write database connection pool manager that routes connections to the correct tenant schema
  - _Requirements: 6.1, 6.2_

- [ ] 3. Implement API Gateway (Go)
  - [ ] 3.1 Implement OAuth 2.0 + PKCE token validation and JWT verification middleware
    - Parse and validate RS256 JWT; extract `tenant_id` and `roles` claims
    - Reject expired tokens (access token TTL: 15 min)
    - _Requirements: 6.3_
  - [ ] 3.2 Implement per-tenant rate limiting via Redis sliding window counters
    - Enforce per-tenant request rate limits using Redis `INCR` + `EXPIRE`
    - Return `429 Too Many Requests` on limit breach
    - _Requirements: 6.3_
  - [ ] 3.3 Implement request routing to downstream services by path prefix
    - Route `/v1/transactions` → Transaction Ingestion Service
    - Route `/v1/alerts`, `/v1/cases` → Investigation Workflow Service
    - Route `/v1/reports` → Regulatory Reporting Engine
    - Route `/v1/audit` → Audit Log Service
    - _Requirements: 6.3_
  - [ ] 3.4 Emit request/response audit events to `audit.events` Kafka topic
    - _Requirements: 12.1_

- [ ] 4. Implement Transaction Ingestion Service (Go)
  - [ ] 4.1 Implement ISO 20022 schema validation for `pain.001` and `pacs.008` message types
    - Parse XML against ISO 20022 XSD schemas; return field-level validation errors on failure
    - Return `422 Unprocessable Entity` with `INVALID_ISO20022` error code
    - _Requirements: 1.1_
  - [ ] 4.2 Implement Redis-based deduplication using `SET NX` on `{tenant_id}:{transaction_id}` with 24h TTL
    - Return `409 Conflict` with `DUPLICATE_TRANSACTION` on second submission
    - _Requirements: 1.2_
  - [ ] 4.3 Implement Kafka publisher to `transactions.raw` topic with tenant partition key
    - Include retry with exponential backoff (3 attempts); dead-letter queue after exhaustion
    - Return `503` on Kafka publish failure
    - _Requirements: 1.3_
  - [ ] 4.4 Implement PSD2 AISP webhook receiver endpoint
    - Accept and validate inbound PSD2 AISP webhook payloads; normalise to internal transaction model
    - _Requirements: 1.4_
  - [ ] 4.5 Write property-based test for P1: Transaction ingestion deduplication
    - **Property 1: Transaction Ingestion Validation and Deduplication**
    - Generate random valid ISO 20022 transactions; submit each twice; verify second submission returns 409 and stored count is unchanged
    - Minimum 100 iterations; use `rapid` (Go)
    - **Validates: Requirements 1.1, 1.2, 1.3**

- [ ] 5. Implement Audit Log Service (Go)
  - [ ] 5.1 Implement append-only PostgreSQL writer with no UPDATE/DELETE permissions on audit schema
    - Schema: `entry_id`, `tenant_id`, `sequence_number`, `timestamp`, `actor_id`, `action`, `resource_type`, `resource_id`, `payload_hash`, `prev_hash`, `signature`
    - _Requirements: 12.1_
  - [ ] 5.2 Implement SHA-256 hash chaining: `prev_hash` = SHA-256 of previous entry's canonical JSON
    - _Requirements: 12.2_
  - [ ] 5.3 Implement Ed25519 signing of each entry using Vault-managed signing key
    - _Requirements: 12.2_
  - [ ] 5.4 Implement Kafka consumer for `audit.events` topic
    - _Requirements: 12.1_
  - [ ] 5.5 Implement `GET /v1/audit/verify` endpoint that recomputes and validates the hash chain
    - Return `{ "chain_valid": true/false }` with first mismatch position on failure
    - _Requirements: 12.2_
  - [ ] 5.6 Implement `GET /v1/audit/logs` query endpoint with filtering by resource type, resource ID, and time range
    - _Requirements: 12.1_
  - [ ] 5.7 Write property-based test for P18: Audit log completeness
    - **Property 18: Audit Log Completeness**
    - Perform random actions; verify exactly one audit log entry is written per action; no duplicates, no missing entries
    - Minimum 500 iterations; use `rapid` (Go)
    - **Validates: Requirements 12.1**
  - [ ] 5.8 Write property-based test for P19: Audit log tamper detection
    - **Property 19: Audit Log Tamper Detection**
    - Build a valid audit chain; mutate a random entry (modify, delete, or insert out of sequence); verify `chain_valid: false` is returned
    - Minimum 500 iterations; use `rapid` (Go)
    - **Validates: Requirements 12.2**

- [ ] 6. Checkpoint — Phase 1 infrastructure
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 7. Implement Transaction Processing Pipeline (Apache Flink)
  - [ ] 7.1 Implement Kafka source connector consuming `transactions.raw` topic
    - _Requirements: 1.3_
  - [ ] 7.2 Implement KYC enrichment join: look up KYC metadata from PostgreSQL (Redis-cached) by debtor/creditor `kyc_id`
    - _Requirements: 2.1_
  - [ ] 7.3 Implement configurable rule evaluation: velocity checks, threshold rules, geographic rules (per-tenant rule sets from PostgreSQL)
    - _Requirements: 2.1_
  - [ ] 7.4 Implement feature vector extraction for ML scoring
    - _Requirements: 2.2_
  - [ ] 7.5 Implement Kafka sink publishing enriched transactions to `transactions.enriched` topic
    - _Requirements: 2.1_

- [ ] 8. Implement Investigation Workflow Service (Python/FastAPI)
  - [ ] 8.1 Implement Kafka consumer for `alerts.generated` topic; create cases in PostgreSQL
    - Case model: `case_id`, `tenant_id`, `alert_ids`, `subject_entity_id`, `status`, `assigned_to`, `reviewer_id`, `four_eyes_approved`
    - _Requirements: 3.1_
  - [ ] 8.2 Implement four-eyes review enforcement: reject escalation if `reviewer_id == assigned_to`
    - Return `403 Forbidden` when same user attempts to approve their own case
    - _Requirements: 3.2_
  - [ ] 8.3 Implement case CRUD endpoints: `POST /v1/cases`, `GET /v1/cases/{case_id}`, `PATCH /v1/cases/{case_id}`
    - _Requirements: 3.1, 3.2_
  - [ ] 8.4 Implement alert queue endpoint `GET /v1/alerts` with filtering by status, min_risk_score, pagination
    - _Requirements: 3.1_
  - [ ] 8.5 Publish `cases.created` events to Kafka
    - _Requirements: 3.1, 12.1_
  - [ ] 8.6 Write property-based test for P3: Alert routing correctness
    - **Property 3: Alert Routing Correctness**
    - Generate alerts for random tenants; verify each alert appears only in its own tenant's queue and never in another tenant's queue
    - Minimum 100 iterations; use `hypothesis` (Python)
    - **Validates: Requirements 3.1**
  - [ ] 8.7 Write property-based test for P4: Four-eyes review enforcement
    - **Property 4: Four-Eyes Review Enforcement**
    - Generate cases in `PENDING_ESCALATION`; attempt escalation with same `user_id` as assignee; verify rejection; attempt with distinct `reviewer_id`; verify success
    - Minimum 100 iterations; use `hypothesis` (Python)
    - **Validates: Requirements 3.2**

- [ ] 9. Implement Regulatory Reporting Engine (Python/FastAPI)
  - [ ] 9.1 Implement SAR generation from case data using Jinja2 templates (PDF/XML output)
    - Mandatory fields: reporting entity LEI, subject identity, transaction details, narrative, submission timestamp
    - _Requirements: 4.1_
  - [ ] 9.2 Implement XBRL instance document generation validated against EBA/ECB taxonomy
    - _Requirements: 4.2_
  - [ ] 9.3 Implement regulator submission via outbound webhook with exponential backoff retry (max 5 retries, max delay 1h)
    - _Requirements: 4.3_
  - [ ] 9.4 Store report artefacts in S3-compatible object storage
    - _Requirements: 4.1, 4.2_
  - [ ] 9.5 Implement `POST /v1/reports/sar` endpoint
    - _Requirements: 4.1_
  - [ ] 9.6 Write property-based test for P5: SAR field completeness
    - **Property 5: SAR Field Completeness**
    - Generate random case data with sufficient evidence; produce SAR; verify all mandatory regulatory fields are non-null
    - Minimum 100 iterations; use `hypothesis` (Python)
    - **Validates: Requirements 4.1**
  - [ ] 9.7 Write property-based test for P6: XBRL schema validity
    - **Property 6: XBRL Schema Validity**
    - Generate random reporting data; produce XBRL instance document; validate against EBA/ECB taxonomy; verify zero schema validation errors
    - Minimum 100 iterations; use `hypothesis` (Python)
    - **Validates: Requirements 4.2**

- [ ] 10. Implement basic React + TypeScript dashboard (Phase 1)
  - [ ] 10.1 Implement alert queue view with filtering by status and risk score
    - _Requirements: 3.1_
  - [ ] 10.2 Implement case list view with case detail page and status transitions
    - _Requirements: 3.1, 3.2_
  - [ ] 10.3 Implement SAR status view showing submission state and regulator reference
    - _Requirements: 4.1_

- [ ] 11. Write property-based test for P8: Tenant data isolation
  - [ ] 11.1 Write property-based test for P8: Tenant data isolation
    - **Property 8: Tenant Data Isolation**
    - Generate data records for two distinct tenants; query each data store (PostgreSQL, Redis) authenticated as tenant A; verify zero records with `tenant_id` = B are returned
    - Minimum 500 iterations; use `rapid` (Go) for Go services, `hypothesis` (Python) for Python services
    - **Validates: Requirements 6.1, 6.2**

- [ ] 12. Checkpoint — Phase 1 complete
  - Ensure all tests pass, ask the user if questions arise.

---

## Phase 2 — AI Risk Engine (Months 5–8): ML-Powered Detection

- [ ] 13. Set up TimescaleDB and MLflow Model Registry
  - Create TimescaleDB hypertable for risk score time series (`transaction_id`, `tenant_id`, `risk_score`, `timestamp`)
  - Deploy MLflow tracking server and model registry; configure S3-compatible artifact store
  - Define model artifact schema: `model.onnx`, `shap_explainer.pkl`, `feature_schema.json`
  - _Requirements: 2.2, 10.2_

- [ ] 14. Implement Sanctions Screening Service
  - [ ] 14.1 Implement name normalisation pipeline: Unicode normalisation, diacritic removal, lowercase
    - _Requirements: 5.1_
  - [ ] 14.2 Implement Jaro-Winkler similarity scoring against sanctions list entries
    - _Requirements: 5.1_
  - [ ] 14.3 Implement phonetic encoding (Soundex / Double Metaphone) and combined score: `0.7 * jaro_winkler + 0.3 * phonetic_similarity`
    - _Requirements: 5.1_
  - [ ] 14.4 Implement Redis-cached sanctions list with daily refresh from OFAC, EU Consolidated List, UN Security Council
    - _Requirements: 5.2_
  - [ ] 14.5 Implement block logic: reject transaction and generate alert when `match_score >= threshold` (default 0.85, configurable per tenant)
    - _Requirements: 5.1, 5.2_
  - [ ] 14.6 Write property-based test for P7: Sanctions screening match consistency
    - **Property 7: Sanctions Screening Match Consistency**
    - Generate name variants above and below the configured threshold; verify names above threshold are blocked and alert generated; names below threshold proceed unblocked
    - Minimum 100 iterations; use `hypothesis` (Python)
    - **Validates: Requirements 5.1, 5.2**

- [ ] 15. Implement AI Analysis Engine (Python/FastAPI)
  - [ ] 15.1 Implement Kafka consumer for `transactions.enriched` topic
    - _Requirements: 2.2_
  - [ ] 15.2 Implement Isolation Forest anomaly detector on transaction feature vectors
    - _Requirements: 2.2_
  - [ ] 15.3 Implement LSTM Autoencoder for temporal behavioural anomaly detection; fine-tune on per-tenant transaction history
    - _Requirements: 2.2_
  - [ ] 15.4 Implement ensemble scoring: `anomaly_score = 0.5 * isolation_score + 0.5 * lstm_reconstruction_error` (weights configurable per tenant); normalise to [0, 1]
    - _Requirements: 2.2_
  - [ ] 15.5 Implement XGBoost/LightGBM risk scoring model with SHAP TreeExplainer; compute per-feature SHAP values for every prediction
    - _Requirements: 2.2, 2.3_
  - [ ] 15.6 Store risk scores in TimescaleDB with transaction timestamp and tenant ID
    - _Requirements: 2.2_
  - [ ] 15.7 Publish alerts to `alerts.generated` Kafka topic when risk score exceeds tenant-configured threshold
    - Alert payload: `alert_id`, `tenant_id`, `transaction_id`, `risk_score`, `shap_values`, `triggered_rules`, `model_version`
    - _Requirements: 2.2, 3.1_
  - [ ] 15.8 Write property-based test for P2: Risk score completeness
    - **Property 2: Risk Score Completeness**
    - Generate random feature vectors; call risk scorer; verify score ∈ [0, 1] and SHAP values map is non-empty
    - Minimum 100 iterations; use `hypothesis` (Python)
    - **Validates: Requirements 2.2, 2.3**

- [ ] 16. Implement Inference Service (Python/FastAPI)
  - [ ] 16.1 Implement model loader from MLflow Registry; serve via ONNX Runtime (CPU)
    - _Requirements: 11.1_
  - [ ] 16.2 Implement `POST /v1/inference/{model_name}` with version pinning support
    - _Requirements: 11.1_
  - [ ] 16.3 Implement A/B test routing: read split configuration from Redis; route traffic to model version A or B accordingly
    - _Requirements: 11.2_
  - [ ] 16.4 Implement async inference mode: accept request, return `job_id`; expose `GET /v1/inference/jobs/{job_id}` for result polling
    - _Requirements: 11.1_
  - [ ] 16.5 Implement `POST /v1/inference/risk-score` synchronous endpoint returning risk score + SHAP values + `inference_latency_ms`
    - SLA target: p99 < 200ms
    - _Requirements: 11.1_
  - [ ] 16.6 Write property-based test for P16: Inference SLA
    - **Property 16: Inference SLA**
    - Generate random inference requests under normal load; measure response latency; verify p99 < 200ms
    - Minimum 100 iterations; use `hypothesis` (Python)
    - **Validates: Requirements 11.1**
  - [ ] 16.7 Write property-based test for P17: A/B traffic split accuracy
    - **Property 17: A/B Traffic Split Accuracy**
    - Configure A/B split at p%; send N=1000 requests; verify observed routing ratio is within 5 percentage points of configured split
    - Minimum 100 iterations (each with N=1000 requests); use `hypothesis` (Python)
    - **Validates: Requirements 11.2**

- [ ] 17. Implement Model Registry integration and round-trip validation
  - [ ] 17.1 Implement model registration in MLflow: store version, metrics (AUC-ROC, precision, recall), params, tags (`tenant_scope`, `dp_epsilon`), and artefacts
    - _Requirements: 10.2_
  - [ ] 17.2 Implement model query by name and version; verify artefact identity on retrieval
    - _Requirements: 10.2_
  - [ ] 17.3 Write property-based test for P15: Model registry round trip
    - **Property 15: Model Registry Round Trip**
    - Register random model artefacts with metadata; query by name and version; verify returned artefact, metrics, and metadata are identical to what was registered
    - Minimum 100 iterations; use `hypothesis` (Python)
    - **Validates: Requirements 10.2**

- [ ] 18. Implement SHAP explainability UI in React dashboard
  - [ ] 18.1 Implement SHAP waterfall chart component using D3.js showing per-feature attribution for a selected alert
    - _Requirements: 2.3_
  - [ ] 18.2 Wire SHAP chart to alert detail page; fetch SHAP values from Inference Service response
    - _Requirements: 2.3_

- [ ] 19. Checkpoint — Phase 2 complete
  - Ensure all tests pass, ask the user if questions arise.

---

## Phase 3 — LLM, Federated Learning, GDPR, EU AI Act (Months 9–12)

- [ ] 20. Set up Elasticsearch for case search and RAG vector index
  - Create tenant-scoped Elasticsearch indices with mandatory `tenant_id` filter enforced at query construction level
  - Configure dense vector field for sentence-transformer embeddings (RAG retrieval)
  - Implement index provisioning per tenant on onboarding
  - _Requirements: 8.1, 13.1_

- [ ] 21. Implement LLM Investigation Assistant (Python/FastAPI)
  - [ ] 21.1 Implement document chunking and embedding pipeline using `sentence-transformers`; index case evidence into tenant-scoped Elasticsearch dense vector index
    - _Requirements: 13.1_
  - [ ] 21.2 Implement top-k retrieval (k=5) from Elasticsearch with mandatory `tenant_id` filter; block cross-tenant retrieval at query construction level
    - _Requirements: 13.1, 6.1_
  - [ ] 21.3 Implement context window construction and prompt assembly with retrieved chunks
    - _Requirements: 13.1_
  - [ ] 21.4 Implement vLLM client calling Mistral 7B / Llama 3 8B fine-tuned model; return structured narrative with source citations
    - Handle LLM generation timeout (return 503; no partial output); handle context window exceeded (truncate chunks; log truncation)
    - _Requirements: 13.1_
  - [ ] 21.5 Implement `GET /v1/cases/{case_id}/summary` endpoint; wire to Investigation Workflow Service
    - _Requirements: 13.1_

- [ ] 22. Implement Training Pipeline Service (Python/FastAPI)
  - [ ] 22.1 Implement Flower (flwr) federated learning coordinator: round lifecycle, participant selection (minimum 3 tenants), FedAvg aggregation
    - _Requirements: 10.1_
  - [ ] 22.2 Implement Gaussian differential privacy noise injection before aggregation (clipping norm C=1.0, noise multiplier σ=1.1, ε ≈ 1.0 per round at δ=1e-5)
    - _Requirements: 10.1_
  - [ ] 22.3 Implement aggregated model evaluation on held-out global validation set before promotion
    - _Requirements: 10.1, 10.2_
  - [ ] 22.4 Register approved models in MLflow Model Registry with version, metrics, lineage metadata, and `dp_epsilon` tag
    - _Requirements: 10.2_
  - [ ] 22.5 Publish `models.trained` event to Kafka on successful registration; Inference Service consumes and hot-reloads model
    - _Requirements: 10.2, 11.1_
  - [ ] 22.6 Write property-based test for P14: Federated aggregation correctness
    - **Property 14: Federated Aggregation Correctness**
    - Generate random participant model updates with dataset sizes; aggregate via FedAvg + DP noise; verify aggregated weights equal weighted average of updates plus noise consistent with configured σ
    - Minimum 100 iterations; use `hypothesis` (Python)
    - **Validates: Requirements 10.1**

- [ ] 23. Implement GDPR Compliance Service (Python/FastAPI)
  - [ ] 23.1 Implement DSAR fan-out: publish `gdpr.requests` Kafka events to all data-owning services; collect responses; aggregate into encrypted ZIP in S3
    - Handle unavailable services: mark as `PENDING`, retry, note missing service in export manifest
    - _Requirements: 8.1_
  - [ ] 23.2 Implement erasure fan-out: publish deletion requests; collect confirmation receipts; mark subject as erased in master registry
    - Escalate to compliance officer if confirmation not received within SLA; log as `ERASURE_INCOMPLETE`
    - _Requirements: 8.2_
  - [ ] 23.3 Implement RoPA (Record of Processing Activities) CRUD endpoints per tenant
    - _Requirements: 8.3_
  - [ ] 23.4 Implement DPIA (Data Protection Impact Assessment) storage and versioning endpoints
    - _Requirements: 8.3_
  - [ ] 23.5 Implement breach notification workflow: trigger 72-hour notification on breach event; track notification status to supervisory authority
    - _Requirements: 8.4_
  - [ ] 23.6 Implement `GET /v1/gdpr/dsar/{subject_id}` endpoint returning export status and signed download URL
    - _Requirements: 8.1_
  - [ ] 23.7 Write property-based test for P10: DSAR export completeness
    - **Property 10: DSAR Export Completeness**
    - Store random personal data records for a subject across services; request DSAR export; verify all records present in the completed export
    - Minimum 100 iterations; use `hypothesis` (Python)
    - **Validates: Requirements 8.1**
  - [ ] 23.8 Write property-based test for P11: Erasure completeness
    - **Property 11: Erasure Completeness**
    - Store random records for a subject; request erasure; after completion, query all data stores for that `subject_id`; verify zero results (subject to legal hold exceptions)
    - Minimum 100 iterations; use `hypothesis` (Python)
    - **Validates: Requirements 8.2**

- [ ] 24. Implement AI Act Compliance Service (Python/FastAPI)
  - [ ] 24.1 Implement Annex IV documentation record CRUD: store all seven mandatory fields (`general_description`, `intended_purpose`, `version`, `training_data_description`, `performance_metrics`, `human_oversight_measures`, `robustness_measures`)
    - _Requirements: 9.1_
  - [ ] 24.2 Implement conformity assessment document generation from templates
    - _Requirements: 9.2_
  - [ ] 24.3 Implement FRIA (Fundamental Rights Impact Assessment) storage and versioning
    - _Requirements: 9.2_
  - [ ] 24.4 Implement bias monitoring: compute demographic parity and equalised odds over rolling 30-day prediction windows; store metrics in TimescaleDB
    - Protected attributes: nationality, country of residence (proxied from transaction geography)
    - Alert when metrics breach configured thresholds
    - _Requirements: 9.3_
  - [ ] 24.5 Write property-based test for P12: AI Act documentation completeness
    - **Property 12: AI Act Documentation Completeness**
    - Generate AI system registrations with random field values; verify all seven Annex IV mandatory fields are non-null in the stored record
    - Minimum 100 iterations; use `hypothesis` (Python)
    - **Validates: Requirements 9.1**
  - [ ] 24.6 Write property-based test for P13: Bias metrics presence
    - **Property 13: Bias Metrics Presence**
    - Generate prediction windows for a high-risk AI model; verify both demographic parity and equalised odds metrics are computed and stored for each 30-day window
    - Minimum 100 iterations; use `hypothesis` (Python)
    - **Validates: Requirements 9.3**

- [ ] 25. Implement Data Sovereignty Enforcer (Go)
  - [ ] 25.1 Implement sidecar proxy intercepting storage write operations; validate target region against tenant's `permitted_regions` policy
    - Reject writes to non-permitted regions; return `403 Forbidden`
    - _Requirements: 7.1_
  - [ ] 25.2 Implement cross-border transfer logging to `audit.events` Kafka topic
    - _Requirements: 7.1, 12.1_
  - [ ] 25.3 Implement signed attestation record generation for compliance reporting
    - _Requirements: 7.2_
  - [ ] 25.4 Write property-based test for P9: Data sovereignty boundary enforcement
    - **Property 9: Data Sovereignty Boundary Enforcement**
    - Generate write operations for tenants with various residency policies; verify writes to permitted regions succeed and writes to non-permitted regions are rejected and logged
    - Minimum 500 iterations; use `rapid` (Go)
    - **Validates: Requirements 7.1**

- [ ] 26. Checkpoint — Phase 3 complete
  - Ensure all tests pass, ask the user if questions arise.

---

## Phase 4 — Inference API, DORA, Cross-Tenant Intelligence (Months 13–18)

- [ ] 27. Implement GPU/TensorRT inference serving
  - [ ] 27.1 Implement TensorRT engine compilation at deployment time for GPU-accelerated inference (>1000 req/s target)
    - _Requirements: 11.1_
  - [ ] 27.2 Extend Inference Service to select ONNX Runtime (CPU) or TensorRT (GPU) backend based on deployment configuration
    - _Requirements: 11.1_

- [ ] 28. Implement DORA incident reporting automation
  - [ ] 28.1 Implement DORA incident report data model and RTS-compliant report generation
    - _Requirements: 4.4_
  - [ ] 28.2 Implement automated submission to competent authority endpoints with retry logic
    - _Requirements: 4.4_
  - [ ] 28.3 Implement DORA incident lifecycle tracking (detection, classification, notification, resolution)
    - _Requirements: 4.4_

- [ ] 29. Implement cross-tenant intelligence network
  - [ ] 29.1 Implement opt-in federated threat intelligence sharing: tenant consent model, data contribution controls
    - _Requirements: 10.3_
  - [ ] 29.2 Implement threat intelligence aggregation pipeline: collect anonymised threat signals from opted-in tenants; aggregate and redistribute
    - _Requirements: 10.3_
  - [ ] 29.3 Implement threat intelligence consumption in Transaction Processing Pipeline (enrich rules with cross-tenant signals)
    - _Requirements: 10.3_

- [ ] 30. Implement data sovereignty attestation dashboard
  - [ ] 30.1 Implement backend endpoints for querying attestation records and sovereignty policy compliance status per tenant
    - _Requirements: 7.2_
  - [ ] 30.2 Implement React dashboard view showing per-tenant data residency compliance, cross-border transfer log, and attestation history
    - _Requirements: 7.2_

- [ ] 31. Implement advanced analytics backend and UI
  - [ ] 31.1 Implement entity relationship graph API: build graph of entities, transactions, and cases from PostgreSQL
    - _Requirements: 13.2_
  - [ ] 31.2 Implement D3.js entity relationship graph visualisation in React dashboard
    - _Requirements: 13.2_
  - [ ] 31.3 Implement network analysis endpoints (connected components, centrality scores) for AML typology detection
    - _Requirements: 13.2_

- [ ] 32. Implement observability and SLA monitoring
  - [ ] 32.1 Instrument all services with Prometheus metrics: request rate, error rate, latency histograms, Kafka consumer lag
    - _Requirements: 11.1_
  - [ ] 32.2 Implement OpenTelemetry distributed tracing across all services; export to Jaeger
    - _Requirements: 11.1_
  - [ ] 32.3 Create Grafana dashboards: SLA compliance (p50/p99 latency), alert queue depth, case throughput, model inference latency, bias metric trends
    - _Requirements: 11.1_

- [ ] 33. Implement Terraform IaC modules
  - [ ] 33.1 Write Terraform module for VPC and subnet configuration per EU region (eu-west-1, eu-central-1)
    - _Requirements: 7.1_
  - [ ] 33.2 Write Terraform module for EKS/AKS cluster provisioning with sovereign cloud region targeting
    - _Requirements: 7.1_
  - [ ] 33.3 Write Terraform modules for RDS PostgreSQL (Multi-AZ), ElastiCache Redis, MSK Kafka, S3/Azure Blob with regional data residency bucket policies
    - _Requirements: 7.1_
  - [ ] 33.4 Write Terraform module for HashiCorp Vault cluster with IAM roles and least-privilege policies
    - _Requirements: 6.3_

- [ ] 34. Implement CI/CD pipeline with model governance gate
  - [ ] 34.1 Implement CI pipeline: unit tests → integration tests → security scan (Trivy, Semgrep) → container image build and push
    - _Requirements: 10.2_
  - [ ] 34.2 Implement model governance gate: block deployment if bias metrics exceed thresholds or model performance regresses >2% AUC-ROC vs. current production model
    - _Requirements: 9.3, 10.2_
  - [ ] 34.3 Implement CD pipeline: Helm upgrade to staging → smoke tests → manual approval gate → Helm upgrade to production
    - _Requirements: 10.2_

- [ ] 35. Implement performance testing suite
  - [ ] 35.1 Write transaction ingestion throughput test: sustain 10,000 TPS; verify no message loss and p99 ingestion latency < 500ms
    - _Requirements: 1.3_
  - [ ] 35.2 Write inference latency test: p50 < 50ms, p99 < 200ms at 500 concurrent requests
    - _Requirements: 11.1_
  - [ ] 35.3 Write LLM summary generation latency test: p99 < 5s
    - _Requirements: 13.1_
  - [ ] 35.4 Write DSAR export performance test: complete within 1 hour for subjects with up to 10,000 records
    - _Requirements: 8.1_

- [ ] 36. Final checkpoint — Platform complete
  - Ensure all tests pass, ask the user if questions arise.

---

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP delivery
- Each task references specific requirements for traceability
- Property-based tests use `hypothesis` (Python services) and `rapid` (Go services)
- Each property test must include the comment: `# Feature: infra-reg-ai, Property {N}: {property_text}`
- Critical security properties (P8, P9, P19) require minimum 500 iterations
- All other property tests require minimum 100 iterations
- Checkpoints ensure incremental validation at the end of each phase
