# InfraRegAI

Bootstrap repository scaffold for onboarding and environment validation.

## Prerequisites

- Node.js 22+
- pnpm 10+

## Quickstart

```bash
pnpm install --frozen-lockfile
pnpm dev
```

Service URL: `http://localhost:3000`
Health check: `http://localhost:3000/healthz`

## Quality Checks

```bash
pnpm lint
pnpm test
pnpm build
pnpm audit
```

## Pull Request Required Checks

Configure branch protection on `main` to require these GitHub Actions checks:

- `lint`
- `test`
- `build`
- `dependency-audit`
