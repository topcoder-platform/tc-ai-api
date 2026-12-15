# tc-ai-api — Comprehensive Technical Documentation

## Table of Contents

1. [Overview](#overview)
2. [Technology Stack](#technology-stack)
3. [Project Structure](#project-structure)
4. [Environment Variables](#environment-variables)
5. [Framework Setup — Mastra](#framework-setup--mastra)
6. [Database Layer](#database-layer)
7. [Authentication & Middleware](#authentication--middleware)
8. [Observability & Logging](#observability--logging)
9. [AI Model Provider — Ollama](#ai-model-provider--ollama)
10. [Agents](#agents)
11. [Tools](#tools)
12. [Scorers (Evaluation)](#scorers-evaluation)
13. [Workflows — Skill Extraction](#workflows--skill-extraction)
14. [Challenges Vector RAG](#challenges-vector-rag)
15. [System One — decision API](#system-one--decision-api)
16. [Let's talk classification](#lets-talk-classification)
17. [Sequence Diagrams](#sequence-diagrams)
18. [External API Interactions](#external-api-interactions)
19. [CI/CD Pipeline](#cicd-pipeline)
20. [Deployment](#deployment)

---

## Overview

**tc-ai-api** is a Topcoder AI microservice built on the [Mastra](https://mastra.ai) AI orchestration framework. Its primary capability today is **Skill Extraction** — given a free-text job description, it identifies and matches relevant skills against Topcoder's Standardized Skills taxonomy using a multi-stage pipeline that combines LLM-based term extraction, fuzzy matching, and semantic search.

The service exposes a Hono-based HTTP API (managed by Mastra's built-in server), is authenticated via Auth0 JWTs, uses PostgreSQL for storage and agent memory, runs local LLM inference through Ollama, and ships with built-in observability and evaluation scorers.

---

## Technology Stack

| Layer               | Technology                                                  |
| ------------------- | ----------------------------------------------------------- |
| **Runtime**         | Node.js ≥ 22.13.0 (`.nvmrc`: v24.13.0)                      |
| **Language**        | TypeScript 5.9+ (ES2022, ESM)                               |
| **Package Manager** | pnpm 10.28.0                                                |
| **AI Framework**    | Mastra (`@mastra/core` ^1.2.0)                              |
| **AI SDK**          | Vercel AI SDK (`ai` ^6.0.71)                                |
| **LLM Provider**    | Ollama via `ai-sdk-ollama` ^3.4.0                           |
| **HTTP Server**     | Hono (embedded in Mastra)                                   |
| **Database**        | PostgreSQL via `@mastra/pg` ^1.2.0                          |
| **Auth**            | Auth0 via `@mastra/auth-auth0` ^1.0.0                       |
| **Observability**   | Not configured — `@mastra/observability`/OpenTelemetry deps are installed but unused (see [Observability](#observability--logging)) |
| **Logging**         | Pino via `@mastra/loggers` ^1.0.1                           |
| **Evals**           | `@mastra/evals` ^1.1.0 (Answer Relevancy, Prompt Alignment) |
| **Schema**          | Zod 4.3+                                                    |
| **Linting**         | ESLint 9 + typescript-eslint                                |
| **Formatting**      | Prettier 3.8+                                               |
| **CI/CD**           | CircleCI → AWS ECS (Fargate)                                |
| **Container**       | Docker (node:26.13.1-alpine)                                |

---

## Project Structure

```
tc-ai-api/
├── .circleci/config.yml          # CircleCI build/deploy pipeline
├── .github/workflows/            # GitHub Actions (code reviewer)
├── .mastra/                      # Mastra build artifacts (git-ignored)
├── src/
│   ├── mastra/
│   │   ├── index.ts              # ★ Mastra instance — wires everything together
│   │   ├── agents/
│   │   │   └── skills/
│   │   │       └── skills-matching-agent.ts   # LLM agent for term extraction
│   │   ├── tools/
│   │   │   └── skills/
│   │   │       ├── standardized-skills-fuzzy-tool.ts    # Fuzzy-match API tool
│   │   │       └── standardized-skills-semantic-tool.ts # Semantic-search API tool
│   │   ├── workflows/
│   │   │   └── skills/
│   │   │       └── skill-extraction-workflow.ts  # ★ Main orchestration workflow
│   │   ├── scorers/
│   │   │   └── skills-matching-scorers.ts        # Evaluation scorers
│   │   └── public/                               # Static assets (empty)
│   ├── config/
│   │   └── tool-auth-fallback.config.ts  # Per-tool M2M fallback opt-in (off by default)
│   └── utils/
│       ├── index.ts              # Barrel re-exports
│       ├── logger.ts             # Pino logger configuration
│       ├── server-routes.ts      # API_PREFIX / CHAT_ROUTE_PATH — shared by auth + middleware
│       ├── tc-api-client.ts      # Requestor-token-first TC_API_BASE client, with M2M fallback
│       ├── auth/
│       │   ├── index.ts          # Auth0 composite auth setup (protected paths, mapUserToResourceId)
│       │   └── m2m.service.ts    # Service M2M token acquisition
│       ├── middleware/
│       │   ├── index.ts          # Middleware registration
│       │   └── resourceIdMiddleware.ts  # Resource isolation middleware
│       └── providers/
│           └── ollama.ts         # Ollama AI provider config
├── docs/
│   └── adr/                      # Architecture decision records
├── Dockerfile                    # Production container image
├── appStartUp.sh                 # Container entrypoint
├── package.json
├── tsconfig.json
├── eslint.config.mjs
├── .prettierrc / .prettierignore
└── .env                          # Local environment variables
```

---

## Environment Variables

| Variable                            | Required | Default                                | Description                                                      |
| ----------------------------------- | -------- | -------------------------------------- | ---------------------------------------------------------------- |
| `PORT`                              | No       | `3000`                                 | HTTP server port                                                 |
| `MASTRA_DB_CONNECTION`              | **Yes**  | —                                      | PostgreSQL connection string for Mastra storage and agent memory |
| `MASTRA_DB_SCHEMA`                  | No       | `ai`                                   | PostgreSQL schema name for Mastra tables                         |
| `TC_API_BASE`                       | **Yes**  | —                                      | Topcoder API base URL (e.g. `https://api.topcoder-dev.com`)      |
| `OLLAMA_API_URL`                    | No       | `http://ollama.topcoder-dev.com:11434` | Ollama API endpoint for LLM inference. Also System One's host — but read directly there, **without** the dev fallback |
| `SYS1_PROVIDER`                     | No       | `ollama`                               | System One backend; only `ollama` in v1 ([ADR 0009](docs/adr/0009-system-one-tool.md)) |
| `SYS1_OLLAMA_BASE_URL`              | No       | `OLLAMA_API_URL`                       | Overrides the Ollama host for System One only. Both unset ⇒ every call fails `503 SYS1_NOT_CONFIGURED` |
| `SYS1_MODEL`                        | No       | `nimble`                               | Default System One model when a request omits `model`; always allowed |
| `SYS1_ALLOWED_MODELS`               | No       | `= SYS1_MODEL`                         | Comma list of extra models callers may pick. Add `clef-flash`/`clef` to enable images |
| `SYS1_TIMEOUT_MS`                   | No       | `30000`                                | Per System One provider call                                      |
| `SYS1_KEEP_ALIVE`                   | No       | Ollama server default (5m)             | Sent as `keep_alive` (`5m`, or seconds; `0` unloads, negative pins). Callers can't set it |
| `LETS_TALK_CLASSIFIER_AI_PROVIDER`  | No       | `AWSBedrock`                           | Model provider for `lets-talk-classifier-agent` ([ADR 0010](docs/adr/0010-lets-talk-classification.md)) |
| `LETS_TALK_CLASSIFIER_AI_MODEL_ID`  | No       | `us.anthropic.claude-haiku-5-5` | Model id for `lets-talk-classifier-agent`                  |
| `LETS_TALK_CLASSIFIER_MAX_OUTPUT_TOKENS` | No  | `4096`                                 | Output token cap per classification call                          |
| `LETS_TALK_CLASSIFIER_MAX_RETRIES`  | No       | `2`                                    | L0 — AI SDK transport retries (throttling, 5xx, network)          |
| `LETS_TALK_CLASSIFIER_MAX_PROCESSOR_RETRIES` | No | `2`                                 | L2 — feedback retries of an invalid model answer, per call        |
| `LETS_TALK_CLASSIFY_MAX_ATTEMPTS`   | No       | `2`                                    | L4 — corrective attempts in total; then the run fails             |
| `LETS_TALK_CLASSES_JSON`            | No       | the 7 default classes                  | JSON array of `{"id","description","examples"?,"counterExamples"?}` — 2–20 unique `UPPER_SNAKE` ids; invalid ⇒ boot fails. Changing it changes the output contract |
| `LETS_TALK_MAX_MESSAGE_CHARS`       | No       | `5000`                                 | `message` is truncated to this before the model call              |
| `LETS_TALK_MIN_CONFIDENCE`          | No       | `0.5`                                  | Below this top confidence the output sets `needsReview: true`     |
| `MASTRA_EVAL_MODEL`                 | No       | `mistral:latest`                       | Ollama model used for evaluation scorers                         |
| `AUTH0_DOMAIN`                      | Yes\*    | —                                      | Auth0 domain for member JWT validation                           |
| `AUTH0_AUDIENCE`                    | Yes\*    | —                                      | Auth0 audience (client ID) for member tokens                     |
| `AUTH0_M2M_DOMAIN`                  | Yes\*    | —                                      | Auth0 domain for M2M JWT validation                              |
| `AUTH0_M2M_AUDIENCE`                | Yes\*    | —                                      | Auth0 audience for M2M tokens                                    |
| `DISABLE_AUTH`                      | No       | `false`                                | Set to `"true"` to disable all authentication (dev mode)         |
| `SWAGGER_UI_ENABLED`                | No       | `false`                                | `"true"` serves Swagger UI at `/v6/ai-api/docs` and the spec at `/v6/ai-api/docs/openapi.json`, both unauthenticated. Read at startup; enable in dev only (see [API docs](#api-docs-swagger-ui)) |
| `M2M_AUTH_CLIENT_ID`                | No\*\*   | —                                       | Client id for tc-ai-api's own service M2M credential (`M2MService`) |
| `M2M_AUTH_CLIENT_SECRET`            | No\*\*   | —                                       | Client secret for tc-ai-api's own service M2M credential            |
| `M2M_AUTH_URL`                      | No       | `https://topcoder-dev.auth0.com/oauth/token` | Token endpoint used to obtain the service M2M token             |
| `M2M_AUTH_DOMAIN`                   | No       | `topcoder-dev.auth0.com`               | Auth0 domain for the service M2M credential                        |
| `M2M_AUTH_AUDIENCE`                 | No       | `https://m2m.topcoder-dev.com/`        | Auth0 audience for the service M2M credential                      |
| `M2M_AUTH_PROXY_SERVER_URL`         | No       | `https://auth0proxy.topcoder-dev.com/token` | Proxy used to request the service M2M token                    |
| `JD_MAX_CHARS`                      | No       | `6000`                                 | Max character length for job description preprocessing           |
| `SKILL_MATCHING_FUZZY_MATCH_SIZE`   | No       | `3`                                    | Number of candidates returned per fuzzy-match query              |
| `SKILL_MATCHING_CONCURRENCY`        | No       | `5`                                    | Concurrency limit for parallel skill-matching requests           |
| `SKILL_MATCHING_SEMANTIC_THRESHOLD` | No       | `0.45`                                 | Max cosine distance for semantic matches (lower = stricter)      |
| `SKILL_DISCOVERY_EVAL_SAMPLE_RATE`  | No       | -                                      | Fraction of agent interactions sampled for evaluation scoring    |
| `RAG_EMBEDDING_PROVIDER`            | No       | `TC-Ollama`                            | Embedding provider for challenge RAG (`TC-Ollama` \| `AWSBedrock`) |
| `RAG_EMBEDDING_MODEL_ID`            | No       | `nomic-embed-text`                     | Embedding model id (768d locally; `amazon.titan-embed-text-v2:0`, 1024d, in prod) |
| `VECTOR_INDEX_NAME`                 | No       | `challenge_embeddings`                 | Vector table name (SQL-identifier validated) — override per environment when reindexing |
| `VECTOR_SEARCH_THRESHOLD`           | No       | `0.25`                                 | Minimum similarity score, applied after retrieval                |
| `RAG_CHUNK_MAX_SIZE`                | No       | `512`                                  | Max characters per chunk before recursive splitting               |
| `RAG_CHUNK_OVERLAP`                 | No       | `50`                                   | Character overlap between recursively-split chunks                |
| `RAG_TOP_K`                         | No       | `10`                                   | Default result count for challenge vector search                  |
| `CHALLENGE_SEARCH_AI_PROVIDER`      | No       | `AWSBedrock`                           | Model provider for `challenge-search-agent`                       |
| `CHALLENGE_SEARCH_AI_MODEL_ID`      | No       | `us.anthropic.claude-haiku-5-5`        | Model id for `challenge-search-agent`                              |
| `CHALLENGE_SEARCH_SCOPE_GUARD_MODE` | No       | `redirect`                             | How `challenge-search-agent` handles out-of-scope requests — `redirect` (model replies with a fixed decline, no tools), `block` (tripwire, nothing stored; client must render the reason), `off` |
| `CHALLENGE_SEARCH_SCOPE_GUARD_MODEL_ID` | No   | `CHALLENGE_SEARCH_AI_MODEL_ID`         | Model id for the scope guard's judge call                         |
| `BEDROCK_PROMPT_CACHE_ENABLED`      | No       | `true`                                 | Global kill switch for Bedrock prompt caching (see below)         |
| `BEDROCK_PROMPT_CACHE_TTL`          | No       | `5m`                                   | Bedrock cache checkpoint TTL — `5m` or `1h`                       |
| `BEDROCK_CLAUDE_INFERENCE_PROFILE_ARNS` | No | — | Comma-separated application inference profile ARNs backed by a Claude 3.5+ model. Required when an `*_AI_MODEL_ID` is such an ARN: enables Claude handling (structured output without forced tool use) and prompt caching for it |
| `ACCESS_CONTROL_DEFAULT_POLICY`     | No       | `public`                               | Global fallback policy for any agent/workflow/tool with no explicit policy — `public` or `deny` |
| `ACCESS_CONTROL_ROLES_CLAIM`        | No       | `https://<TC_API_BASE domain>/roles`   | JWT claim key carrying member role names — override only if a tenant diverges from the convention |
| `ACCESS_CONTROL_BLOCKED_SUBJECTS`   | No       | empty                                  | Comma-separated JWT subjects denied across protected API routes, before role/scope policies |
| `ACCESS_POLICY_<CATEGORY>_<TARGET_KEY>_MODE` | No | —                              | Per-target override: `public` or `deny`. See [Access control](#access-control) |
| `ACCESS_POLICY_<CATEGORY>_<TARGET_KEY>_ROLES` | No | —                             | Per-target override: comma-separated member roles (implies `restricted`) |
| `ACCESS_POLICY_<CATEGORY>_<TARGET_KEY>_SCOPES` | No | —                            | Per-target override: comma-separated M2M scopes (implies `restricted`) |

> \* Auth0 variables are required unless `DISABLE_AUTH=true`.
> \*\* `M2M_AUTH_CLIENT_ID`/`M2M_AUTH_CLIENT_SECRET` are needed whenever tc-ai-api uses its own service M2M token: tools opted into `TOOL_M2M_FALLBACK_CONFIG` (`src/config/tool-auth-fallback.config.ts`) or passing `forceM2M`, the `challenge-context` workflow's challenge fetch, and — under `DISABLE_AUTH=true` — every Topcoder platform call made without a requestor token.

---

## Framework Setup — Mastra

The application is bootstrapped in `src/mastra/index.ts` by instantiating a single `Mastra` object that wires together every subsystem:

```typescript
export const mastra = new Mastra({
  workflows:    { skillExtractionWorkflow },
  agents:       { skillsMatchingAgent },
  scorers:      { ...evalScorers },
  storage:      new PostgresStore({ connectionString, schemaName }),
  logger:       tcAILogger,          // Pino
  // no `observability` — tracing is not configured (see Observability & Logging)
  server: {
    port: 3000,
    apiPrefix: API_PREFIX,            // '/v6/ai' — built-in Mastra routes live here
    auth: apiAuthLayer,               // CompositeAuth (Auth0)
    middleware: middlewareConfig,     // resourceIdMiddleware, registered per-route (see below)
    apiRoutes: [
      chatRoute({ path: CHAT_ROUTE_PATH }),  // '/chat/:agentId' — NOT under apiPrefix
    ],
  },
});
```

`API_PREFIX` and `CHAT_ROUTE_PATH` come from `src/utils/server-routes.ts` — the single source of truth both the auth config and the middleware paths are built from, so they can't drift out of sync (see [Authentication & Middleware](#authentication--middleware)).

### NPM Scripts

| Script         | Command              | Description                                                     |
| -------------- | -------------------- | --------------------------------------------------------------- |
| `dev`          | `mastra dev`         | Start dev server with hot-reload and Mastra Studio at `/studio` |
| `build`        | `mastra build`       | Production build (bundles into `.mastra/output/`)               |
| `start`        | `mastra start`       | Start production server from build output                       |
| `studio`       | `mastra studio`      | Launch Mastra Studio UI standalone                              |
| `lint`         | `eslint .`           | Run ESLint across the project                                   |
| `lint:fix`     | `eslint . --fix`     | Auto-fix lint issues                                            |
| `format`       | `prettier . --write` | Format all files                                                |
| `format:check` | `prettier . --check` | Check formatting without writing                                |

---

## Database Layer

### Storage Backend: PostgreSQL (`@mastra/pg`)

The application uses a **single PostgreSQL database** with a configurable schema (default: `ai`). Two `PostgresStore` instances are created:

1. **Global Mastra Storage** (`src/mastra/index.ts`)
   - ID: `tc-ai-api-store`
   - Stores: workflow run state, step execution logs, evaluation results, and general Mastra metadata.

2. **Agent Memory Storage** (`src/mastra/agents/skills/skills-matching-agent.ts`)
   - ID: `skills-matching-agent-memory`
   - Stores: conversation threads and message history for the `skillsMatchingAgent`, enabling multi-turn memory when interacting with the agent directly.

Both point to the same connection string (`MASTRA_DB_CONNECTION`) and schema (`MASTRA_DB_SCHEMA`), but are logically separate stores within Mastra's storage abstraction.

### Schema Management

Mastra automatically manages table creation and migrations within the configured PostgreSQL schema. No manual migration steps are required.

### Connection String Format

```
postgresql://<user>:<password>@<host>:<port>/<database>?schema=<schema>
```

---

## Authentication & Middleware

> See [ADR 0002](docs/adr/0002-tc-api-requestor-token-with-m2m-fallback.md) for the design rationale behind the outbound tool-call token flow described below.

### Auth0 Composite Authentication

Authentication is handled by `CompositeAuth` from `@mastra/core/server` (`src/utils/auth/index.ts`), with two `SharedJwtAuth` adapters that call `createJwtVerifier` from `tc-core-library-js`. Incoming JWTs are checked against **two** configured Auth0 tenants, in order:

1. **Member tokens** — issued by `AUTH0_DOMAIN` with audience `AUTH0_AUDIENCE`
2. **M2M (machine-to-machine) tokens** — issued by `AUTH0_M2M_DOMAIN` with audience `AUTH0_M2M_AUDIENCE`

The shared verifier pins RS256, the exact issuer (`https://<domain>/`) and each tenant's configured audience. It verifies signatures using cached JWKS keys, requires expiration, and checks not-before and issued-at timestamps. Client-credentials tokens must also match `AUTH0_M2M_AUDIENCE`; a scope claim or missing member ID alone does not establish machine identity. Conflicting machine/human claims are rejected. The existing `AUTH0_*` settings remain required; this service retains its explicit tenant policies rather than adopting the broader shared issuer allowlist.

A request is authenticated if it passes validation against **either** tenant. Route authorization still uses `authorizeAccessPolicy`. Both providers declare `protected: ['/v6/ai/*', '/v6/ai-chat/*', '/v6/ai-api/*']` (the server's `apiPrefix` plus each custom-route base path — see [Framework Setup](#framework-setup--mastra)); Mastra's built-in `protected`/`public` defaults only cover `/api/*`, so without this override every built-in route would be silently unauthenticated once `apiPrefix` is changed from the default. `/v6/ai-chat/*` has to be listed explicitly because `chatRoute()` is registered outside `apiPrefix` and never sets `requiresAuth`, so Mastra's `isProtectedPath` check would otherwise skip it — including its authorization step (see [Access control](#access-control)).

Both providers also set `mapUserToResourceId`, deriving the caller's Topcoder user id from the JWT claim `https://<domain>/userId` (member tokens) or `sub` (M2M tokens) — see `tcUserIdClaimKey()` / `mapUserToResourceId` in `src/utils/auth/index.ts`. Mastra's core auth flow stores that value under `MASTRA_RESOURCE_ID_KEY` in the request context automatically, and it takes precedence over any client-supplied `resourceId`/`memory.resource` — this is what actually enforces per-user memory/thread isolation; the `Resource ID Middleware` below is a belt-and-suspenders check on top of it, not the primary mechanism.

The same core auth flow also stores the **raw bearer token** that authenticated the request under `MASTRA_AUTH_TOKEN_KEY` in the request context. This is the "requestor token" referenced throughout this section and in ADR 0002 — see [Requestor Token Propagation to Topcoder Platform Tools](#requestor-token-propagation-to-topcoder-platform-tools) below.

Authentication can be fully disabled by setting `DISABLE_AUTH=true` (useful for local development).

The dependency is pinned to `github:topcoder-platform/tc-core-library-js#v4.0.0-rc.1`, matching the other v6 service migrations. The build restores this GitHub reference in Mastra's generated manifest before installing output dependencies; Mastra otherwise rewrites it to an unpublished npm version. Run `pnpm build` to include this packaging step. Outbound service credentials use its typed `createM2MClient` API with the existing `M2M_AUTH_*` settings. One client is reused across `M2MService` instances so token caching and concurrent request deduplication remain effective. Requestor-token forwarding and each tool's explicit fallback policy are unchanged.

There is no Bus API publisher or `tc-bus-api-wrapper` dependency in this service. The new release includes `createBusApiClient` for future publishers, but this migration adds no event publishing behavior. See the [shared library migration guide](https://github.com/topcoder-platform/tc-core-library-js/blob/v4.0.0-rc.1/MIGRATION.md) for its JWT, M2M, and bus contracts.

### Resource ID Middleware

`resourceIdMiddleware` (`src/utils/middleware/resourceIdMiddleware.ts`) is a secondary, explicit check on top of `mapUserToResourceId` above. When auth is enabled it's registered against the two real route surfaces the server actually exposes (`src/utils/server-routes.ts` is the single source of truth for both):

- `${API_PREFIX}/*` (i.e. `/v6/ai/*`) — the built-in Mastra routes (agents, workflows, memory, threads)
- `${CHAT_ROUTE_BASE_PATH}/*` (i.e. `/v6/ai-chat/*`) — `chatRoute()`, which is registered *outside* `apiPrefix` (custom API routes aren't prefixed by Mastra), so it needs its own entry

For each matching request it:

1. Extracts the authenticated `user` object from the request context (or authenticates the bearer/`apiKey` token itself if the framework hasn't populated it yet).
2. Derives the Topcoder domain from `TC_API_BASE` (e.g., `topcoder-dev.com`).
3. Reads the user ID from the JWT claim `https://<domain>/userId`, falling back to `sub` for M2M tokens.
4. Sets `MASTRA_RESOURCE_ID_KEY` in the request context (redundant with `mapUserToResourceId`, but fails the request with a `401` if no user/id can be resolved at all).
5. Logs `'Auth resolved for request'` at `info` level with `authType` (`member`/`m2m`) and the resolved `resourceId`, for auth verification during rollout.

This ensures **resource isolation** — each user's agent memory and workflow state are segregated.

### Attachment and optional-route handling

`skillsMatchingAgent` accepts text only: image/file parts and legacy attachments,
including inline data, trigger a processor rejection before model execution.
All agents reject remote attachment URLs before any download, including URLs in
recalled thread history. The processor rejection is returned through Mastra's
tripwire response; clients should display its reason instead of retrying.

Workspace file reads return `400` for directories, `404` for missing files, and
`403` for paths outside the workspace. Tool-provider routes return `404` when
the optional Mastra editor is not configured.

### Access control

> See [ADR 0004](docs/adr/0004-role-based-access-for-agents-workflows-tools.md) for the design rationale.

Authentication answers *"is this a valid caller?"*; access control answers *"may **this** caller invoke **this** agent / workflow / tool / admin route?"*. All are off the same policy core in `src/utils/auth/access-control.ts`.

`ACCESS_CONTROL_BLOCKED_SUBJECTS` denies exact, case-sensitive JWT `sub` values
before any route policy, including administrator access and routes that allow
any authenticated caller. Separate multiple subjects with commas; whitespace
and empty entries are ignored. An unset or empty value adds no subject blocks.
Manage the production value in SSM Parameter Store at
`/config/tc-ai-api/appvar/ACCESS_CONTROL_BLOCKED_SUBJECTS`. The deployment loads
app variables into the container environment, so changing the parameter requires
a new deployment to take effect; it is not polled on each request.

**Policy model** — every target resolves to exactly one policy:

| Mode | Meaning |
| --- | --- |
| `public` | Any authenticated caller (the default) |
| `deny` | Nobody, regardless of role or scope |
| `restricted` | Member callers must hold one of `roles`; M2M callers must hold one of `scopes` |

`restricted` uses the shared verifier's `isMachine` flag to distinguish caller types and keeps the two dimensions **separate**: a member token is checked only against `roles`, an M2M token only against `scopes`. A policy that configures just one dimension therefore implicitly denies the other credential type.

**Three-layer resolution**, per `(category, targetId)`, resolved lazily and memoised:

1. **Env override** — `ACCESS_POLICY_<CATEGORY>_<TARGET_KEY>_MODE` / `_ROLES` / `_SCOPES`
2. **Code default** — `DEFAULT_ACCESS_POLICIES` in `src/config/access-control.config.ts`
3. **Global default** — `ACCESS_CONTROL_DEFAULT_POLICY` (`public` unless set to `deny`)

`<CATEGORY>` is `AGENT`, `WORKFLOW`, `TOOL` or `ROUTE`. `<TARGET_KEY>` is the resource's own **`.id`**, upper-snake-cased — `challenge-bulk-ingestion` → `CHALLENGE_BULK_INGESTION`, `skillsMatchingAgent` → `SKILLS_MATCHING_AGENT`. Always the `.id` passed to `new Agent`/`createWorkflow`/`createTool`, **never** the object-property name it's registered under in `src/mastra/index.ts` — 12 of the 13 registrations (5 agents, 8 workflows) differ; only `skillsMatchingAgent`'s key equals its `.id`. A policy keyed on the wrong one silently never matches. An invalid `_MODE` throws an actionable error on first resolution rather than falling back silently.

Because Mastra's `getAgentById`/`getWorkflowById` fall back to the registry key, **both spellings reach the same resource over HTTP** — `/v6/ai/workflows/challenge-ingestion/start` and `/v6/ai/workflows/challengeIngestionWorkflow/start` are the same workflow. `TARGET_ID_ALIASES` maps every differing registry key to its canonical `.id`, and `resolveAccessPolicy()` canonicalises through it before any lookup, so a restriction can't be bypassed by addressing the target the other way. **Adding a restricted policy for a resource whose registry key differs from its `.id` means adding its alias entry too**; the unit tests assert both spellings resolve identically.

**Shipped defaults.** These targets are restricted out of the box:

```
skillsMatchingAgent        roles: [administrator, Talent Manager, Copilot, Project Manager]  scopes: none — all M2M denied    (agent)
skill-extraction-workflow  roles: [administrator, Talent Manager, Copilot, Project Manager]  scopes: none — all M2M denied    (workflow)
challenge-parser-agent     roles: [administrator, Talent Manager, Copilot]  scopes: [ai:context-workflow:create]  (agent)
challenge-context          roles: [administrator, Talent Manager, Copilot]  scopes: [ai:context-workflow:create]  (workflow)
challenge-search-agent     roles: [administrator, Talent Manager]  scopes: none — all M2M denied    (agent)
challenge-search           roles: [administrator, Talent Manager]  scopes: none — all M2M denied    (workflow)
jd-rewriter-agent          roles: [administrator, Talent Manager]  scopes: none — all M2M denied    (agent)
jd-autowrite               roles: [administrator, Talent Manager]  scopes: none — all M2M denied    (workflow)
challenge-ingestion        roles: [administrator]                  scopes: [challengesRAG:admin]   (workflow)
challenge-bulk-ingestion   roles: [administrator]                  scopes: [challengesRAG:admin]   (workflow)
rag-challenges             roles: [administrator]                  scopes: [challengesRAG:admin]   (route)
challenge-vector-query     roles: [administrator, Talent Manager]  scopes: none — all M2M denied    (tool)
openai-compat              deny — /v6/ai/v1/*                                                       (route)
schedules                  deny — /v6/ai/schedules/*                                                (route)
datasets                   deny — /v6/ai/datasets/*, /v6/ai/experiments/*                           (route)
catalog                    roles: [administrator]                  scopes: none — all M2M denied    (route: bare GET /agents, /workflows, /tools, /system)
system-one                 roles: [administrator]                  scopes: [sys1:use]              (workflow AND tool)
lets-talk-classification   roles: none — all members denied        scopes: [ai:letstalk:classify]  (workflow)
lets-talk-classifier-agent roles: none — all members denied        scopes: [ai:letstalk:classify]  (agent)
search-members             roles: [administrator, Talent Manager]  scopes: none — all M2M denied    (tool)
fetch-member-insights      roles: [administrator, Talent Manager]  scopes: none — all M2M denied    (tool)
fetch-challenge-resources  roles: [administrator, Talent Manager]  scopes: none — all M2M denied    (tool)
fetch-project-by-id        roles: [administrator, Talent Manager]  scopes: none — all M2M denied    (tool)
fetch-client-projects      roles: [administrator, Talent Manager]  scopes: none — all M2M denied    (tool)
```

The first eight pair each member-facing agent with the workflow that invokes it in-process, so the agent route isn't a bypass of the workflow gate (and vice versa): skills extraction allows administrators, Talent Managers, Copilots, and Project Managers. Challenge context allows administrators, Talent Managers, and Copilots. Challenge search and JD autowrite allow administrators and Talent Managers. None configures `scopes`, so every M2M caller is denied on all eight. If a service client ever needs one of them, set **both** `ACCESS_POLICY_<CATEGORY>_<TARGET_KEY>_ROLES` (repeating the role list) **and** `_SCOPES` — an env override *replaces* the code default rather than merging with it, so a `_SCOPES`-only override drops the roles and locks every member out.

`challenge-ingestion`, `challenge-bulk-ingestion` and `rag-challenges` all rewrite the shared challenge vector index. The last three (`fetch-challenge-resources`, `fetch-project-by-id`, `fetch-client-projects`) are different: they're `restricted` to match the RBAC platform-ui already enforces one layer up on the only UI surface that reaches them, not because the underlying data is sensitive to write. `fetch-project-by-id` was `public` before [ADR 0007](docs/adr/0007-client-billing-account-project-visibility.md) — it's now restricted because it also surfaces a project's client/billing identity, not just project detail.

`system-one` ([ADR 0009](docs/adr/0009-system-one-tool.md)) has the same policy in two categories — the workflow (the service entry point, gated at the auth hook) and the tool (re-checked inside the workflow's `evaluate` step). **Override both together** (`ACCESS_POLICY_WORKFLOW_SYSTEM_ONE_*` and `ACCESS_POLICY_TOOL_SYSTEM_ONE_*`): widening only the workflow yields runs that start and then fail with `Access denied for tool "system-one"`. The `sys1:use` permission must exist on the `AUTH0_M2M_AUDIENCE` API and be granted to the consuming service clients.

`challenge-vector-query` is reachable directly at `POST /v6/ai/tools/challenge-vector-query/execute` and returns indexed challenge text with caller-chosen `groups`/`projectId` filters and no server-side tenant scoping (see the ADR 0001 security note), so it carries the same roles as `challenge-search-agent` and `challenge-search` — the direct tool route must never be weaker than the agent and workflow that wrap it.

The three `deny` route slugs close Mastra's built-in families that run an agent or workflow named in the request **body** or in a stored record (`agent_id` on the OpenAI-compatible `/v1/responses`, `workflowId`/`agentId` on `POST /schedules`, dataset experiment targets), which the auth hook cannot resolve to a per-target policy. Open one with `ACCESS_POLICY_ROUTE_<SLUG>_MODE` / `_ROLES` / `_SCOPES` only once a consumer is named. `catalog` covers the bare listings, whose responses include every agent's full system prompt and tool schemas.

Everything else — the remaining tools (`fetch-challenge-by-id`, `search-challenges`, the two standardized-skills tools) — is `public`, i.e. unchanged from pre-ADR-0004 behavior. Every registered agent and workflow now ships `restricted`. Note that `challengesRAG:admin` must exist as a permission on the `AUTH0_M2M_AUDIENCE` API resource in Auth0 and be granted to the relevant M2M client(s), otherwise every M2M caller is denied on those two workflows.

**Three enforcement points:**

- **Agents & workflows** — `authorizeAccessPolicy` is supplied as `authorizeUser` to both Auth0 providers. Mastra's own `coreAuthMiddleware` already invokes that hook on every protected request and returns **403** when it returns `false`. It parses the request path into `('agent', id)` / `('workflow', id)`, covering `/v6/ai/agents/:id/*`, `/v6/ai/workflows/:id/*`, `/v6/ai-chat/:agentId` and Mastra's A2A endpoint `/v6/ai/a2a/:agentId/*` (which runs the named agent and therefore resolves to that agent's policy). **Everything that parses to no target fails closed**: only `/v6/ai/memory/*` (per-user, Mastra enforces thread ownership) and `/v6/ai/workspaces/*` (mounted read-only) are allowlisted for any authenticated caller; every other uncategorised Mastra family — stored resources, editor, agent-builder, agent-controller, observability, logs, scores, vector, MCP, auth — is denied for everyone and logged. New route families that arrive with Mastra upgrades are therefore closed until deliberately opened via `ROUTE_PATH_TARGETS` or the allowlist. Mastra Studio uses these same paths, so it gets no bypass.
- **Custom admin routes** (`ROUTE`) — this repo's own `registerApiRoute` entries are neither agents nor workflows, so they match none of the patterns above and would otherwise stay open to any authenticated caller. `ROUTE_PATH_TARGETS` maps a path prefix to a route slug, which then resolves like any other target. Entries: `/v6/ai-api/rag/challenges` → `rag-challenges` (restricted to `administrator` / `challengesRAG:admin`); `/v6/ai/v1` → `openai-compat`, `/v6/ai/schedules` → `schedules`, `/v6/ai/datasets` + `/v6/ai/experiments` → `datasets` (all `deny`, see above); and the exact list paths `/v6/ai/agents`, `/v6/ai/workflows`, `/v6/ai/tools`, `/v6/ai/system` → `catalog` (`administrator` only). The `/:id` forms of those last four are matched by the agent/workflow/tool regexes first, so the slug only ever sees the bare listing.
- **Tools** — `withAccessPolicy()` wraps each tool's `execute` at its **export site** (e.g. the last line of `challenge-vector-query-tool.ts`). The guard travels with the exported tool object, so a future agent that adds the tool to its `tools:` map can't forget it. It reads the verified caller from `RequestContext` — the reserved `mastra__user` key first, which a request body cannot set, then `user` for in-process callers — and throws `ToolAccessDeniedError` (`status: 403`) on denial: surfaced to the LLM as a failed tool call, to a workflow step as a rejected `execute()`, or over HTTP as a **403**. Tools **are** URL-addressable: Mastra's `POST /v6/ai/tools/:toolId/execute` resolves any tool attached to a registered agent, so `authorizeAccessPolicy` also matches `/v6/ai/tools/:toolId` for an early 403 at the auth hook (ADR 0009 C1–C3).

Nested, in-process invocations (`challenge-bulk-ingestion` → `challenge-ingestion`, `challenge-context` → `challenge-parser-agent`) are **not** re-gated: they never re-enter the HTTP router, and you can't reach them without passing the outer check first.

Every denial logs one `tcAILogger.warn` line with the category, target id and whether a user was present.

**Common operations, all zero-code-change:**

```bash
# Loosen ingestion for a staging environment
ACCESS_POLICY_WORKFLOW_CHALLENGE_INGESTION_MODE="public"

# Lock down a currently-open workflow
ACCESS_POLICY_WORKFLOW_CHALLENGE_SEARCH_ROLES="administrator,copilot"

# Temporarily hard-block a tool
ACCESS_POLICY_TOOL_SEARCH_CHALLENGES_MODE="deny"

# Flip the whole system to closed-by-default
ACCESS_CONTROL_DEFAULT_POLICY="deny"
```

Access control is inert when `DISABLE_AUTH=true` — there is no authenticated caller to check.

### Requestor Token Propagation to Topcoder Platform Tools

Mastra tools that call `TC_API_BASE` (fetching challenges/projects) are authorized as the **requesting user**, not a shared service account, by default. The mechanism (`src/utils/tc-api-client.ts`, `callTcApi()`):

1. Reads the requestor's own token from `context.requestContext.get(MASTRA_AUTH_TOKEN_KEY)` — the same value the core auth flow set (see above). This works uniformly for a TC member JWT or an M2M JWT; the client makes no distinction between token types, it just forwards whatever authenticated the caller of `tc-ai-api`.
2. Calls the Topcoder platform endpoint with `Authorization: Bearer <requestor token>`.
3. Optionally, **only for a tool id explicitly listed as `true`** in `TOOL_M2M_FALLBACK_CONFIG` (`src/config/tool-auth-fallback.config.ts`, off/empty by default), retries **once** with tc-ai-api's own service M2M token (`M2MService.getM2MToken()`) if the requestor-token attempt came back `401`/`403`. Every fallback attempt is logged at `warn` level with the tool id and status code.
4. A tool can instead force the M2M token proactively, bypassing the requestor-token attempt entirely, by passing `forceM2M: true` to `callTcApi()` — added in ADR 0005 for `fetch-challenge-resources`, whose upstream API silently degrades by credential rather than erroring, so there's no `401`/`403` for the reactive fallback in point 3 to react to. `forceM2M` defaults to falsy; every other tool below omits it and is unaffected.

| Tool | Auth |
| --- | --- |
| `fetch-challenge-by-id` | Requestor token only — no fallback configured. The `challenge-context` workflow does **not** go through the tool for its fetch: it calls the same `fetchChallenge` helper in-process with `forceM2M` (service M2M token), gated by the workflow's own access policy — see the [ADR 0002 addendum](docs/adr/0002-tc-api-requestor-token-with-m2m-fallback.md#addendum--2026-11-10-challenge-context-workflow-reads-with-m2m-disable_auth-uses-m2m) |
| `search-challenges` | Requestor token only — no fallback configured |
| `fetch-project-by-id` | Requestor token only — no fallback configured, and **never** `forceM2M` for any caller, including its billing-account client enrichment call (ADR 0007) |
| `fetch-challenge-resources` | Requestor token when the caller is `administrator`; tc-ai-api's own M2M token (`forceM2M`) for any other RBAC-allowed caller (e.g. `Talent Manager`) — see [ADR 0005](docs/adr/0005-challenge-resources-tool-for-challenge-search-agent.md) |
| `fetch-client-projects` | Requestor token only for every caller, with no M2M fallback; non-admins only receive billing accounts with caller-visible projects — see [ADR 0007](docs/adr/0007-client-billing-account-project-visibility.md#addendum--pm-6517-caller-scoped-client-discovery) |
| `standardized-skills-fuzzy-match` | Unauthenticated (public endpoint) — unaffected by this mechanism |
| `standardized-skills-semantic-search` | Unauthenticated (public endpoint) — unaffected by this mechanism |

`TOOL_M2M_FALLBACK_CONFIG` currently has **no entries** — none of the tools above use the reactive fallback-on-401/403 path. The fallback path exists as reusable infrastructure for a future tool that needs it (see ADR 0002's "Resolution of open questions" for why the three original Challenge/Project tools deliberately ship without a safety net: correctness of authorization was prioritized over availability). `fetch-challenge-resources` uses the proactive `forceM2M` branch (ADR 0005), driven by the caller's RBAC-checked role rather than an upstream error response. `fetch-project-by-id` and `fetch-client-projects` do **not** escalate to M2M: both preserve the caller's upstream permissions (ADR 0007, including the PM-6517 addendum).

---

## Observability & Logging

### Logging

A Pino logger (`@mastra/loggers`) is configured at `info` level with the service name `TC AI API`. It is injected into the Mastra instance and made available to all agents, tools, and workflow steps via context.

### Observability (tracing)

**Not configured.** `src/mastra/index.ts` sets no `observability`, and nothing else wires an exporter — the `@mastra/observability` and `@opentelemetry/*` packages in `package.json` are installed but unused. The `traceId`/`spanId` fields in workflow results therefore correlate to nothing. The persisted **workflow run** (Postgres `workflow_snapshots`) is the tracking record today — see [System One](#system-one--decision-api) for how a service call is recorded. Enabling tracing repo-wide is a separate ADR (ADR 0009, W7).

---

## AI Model Provider — Ollama

LLM inference runs through a self-hosted [Ollama](https://ollama.com) instance. The provider is configured in `src/utils/providers/ollama.ts`:

```typescript
export const ollama = createOllama({
  baseURL: process.env.OLLAMA_API_URL || 'http://ollama.topcoder-dev.com:11434',
});
```

The default model is `mistral:latest` with conservative generation parameters:

| Parameter        | Value | Purpose                                                   |
| ---------------- | ----- | --------------------------------------------------------- |
| `temperature`    | 0.1   | Near-deterministic output for consistent skill extraction |
| `top_p`          | 0.5   | Nucleus sampling cutoff                                   |
| `repeat_penalty` | 1.1   | Reduces repetitive outputs                                |
| `num_predict`    | 2048  | Maximum tokens to generate                                |

---

## Agents

Four agents are registered in `src/mastra/index.ts`, all built via the shared `createModel(provider, modelId, agentId)` factory (`src/utils/providers/model-factory.ts`), which switches on `TC-Ollama` / `AWSBedrock` / `OpenAI`.

| Agent (registry key) | ID | Default model | Memory | Tools |
| --- | --- | --- | --- | --- |
| `skillsMatchingAgent` | `skillsMatchingAgent` | AWSBedrock `us.anthropic.claude-haiku-5-5` | PostgreSQL-backed | — (workflow calls skill tools directly) |
| `challengeParserAgent` | `challenge-parser-agent` | AWSBedrock `us.anthropic.claude-sonnet-5-5` | — | — (structured-output extractor) |
| `challengeSearchAgent` | `challenge-search-agent` | AWSBedrock `us.anthropic.claude-haiku-5-5` | In-memory, last 10 messages | `challengeVectorQueryTool`, `fetchProjectTool`, `fetchChallengeTool`, `fetchChallengeResourcesTool`, `fetchClientProjectsTool` |
| `jdRewriterAgent` | `jd-rewriter-agent` | AWSBedrock `us.anthropic.claude-haiku-5-5` | — | — (structured-output rewriter) |

Every default is overridable per-agent via `<AGENT>_AI_PROVIDER` / `<AGENT>_AI_MODEL_ID` env vars (e.g. `SKILLS_EXTRACTOR_AI_PROVIDER`, `CHALLENGE_PARSER_AI_PROVIDER`, `CHALLENGE_SEARCH_AI_PROVIDER`, `JD_REWRITER_AI_PROVIDER`).

**Bedrock prompt caching:** every agent's static system-prompt instructions are cached automatically via AWS Bedrock prompt caching, applied centrally by `createBedrockChatModel` (`src/utils/providers/bedrock.ts`) — no per-agent code. This cuts cost and time-to-first-token for the (often large) system-prompt portion on every call after the first cached one. It's gated by an allowlist of confirmed cache-capable model IDs (current-generation Claude 3.5+/Sonnet 4-5/Haiku 4.5 and Amazon Nova), so overriding an agent's model to something else (e.g. an older Claude 3 model, or Titan) degrades gracefully to no caching rather than erroring. Set `BEDROCK_PROMPT_CACHE_ENABLED=false` to disable it globally, or `BEDROCK_PROMPT_CACHE_TTL=1h` to trade a higher cache-write cost for a longer idle window between requests (default `5m`). Cache read/write token counts are logged at `debug` level per call (`[Bedrock cache] agent=... model=... cacheReadTokens=... cacheWriteTokens=...`).

### `skillsMatchingAgent`

| Property    | Value                                        |
| ----------- | -------------------------------------------- |
| **ID**      | `skillsMatchingAgent`                        |
| **Model**   | `createModel('AWSBedrock', 'us.anthropic.claude-haiku-5-5')` by default |
| **Memory**  | PostgreSQL-backed conversation memory        |
| **Scorers** | Answer Relevancy, Prompt Alignment — sampled, only when `LOCAL_DEV=true` |
| **Access**  | `restricted` — `roles: ['administrator', 'Talent Manager', 'Copilot', 'Project Manager']`, no `scopes` (all M2M callers denied) — same gate as `skill-extraction-workflow` |

**System Prompt Behavior:**

The agent is instructed to:

- Parse free text (job descriptions, resumes, etc.) to identify skill candidates.
- Prioritize specific multi-word terms (e.g., "React Native" over "React").
- Aggressively split combined technologies (e.g., "PostgreSQL with Prisma ORM" → two separate terms).
- Output strict JSON arrays of strings — no prose, no markdown.

The agent is used within the workflow's `generateSkillCandidateTerms` step via its `.stream()` method, producing incremental text output that is then parsed into a JSON array.

### `challengeParserAgent`

| Property   | Value                                                          |
| ---------- | --------------------------------------------------------------- |
| **ID**     | `challenge-parser-agent`                                       |
| **Model**  | `createModel('AWSBedrock', 'us.anthropic.claude-sonnet-5-5')` by default |
| **Memory** | None                                                            |
| **Tools**  | None — pure structured-output extractor                        |
| **Access** | `restricted` — `roles: ['administrator', 'Talent Manager', 'Copilot']`, `scopes: ['ai:context-workflow:create']` (the AI reviewer's M2M token) — same gate as `challenge-context` |

Reads a full challenge specification (public + private description, skills, metadata) and returns structured JSON: requirements (grouped), tech stack, runtime environment, existing-codebase status, and submission guidelines. Used by `challenge-context-workflow`'s `parse-challenge-context` step, invoked as four focused, partly-parallel extraction calls (requirements+grouping, then tech/runtime + codebase + guidelines in parallel) via `generateWithStructuredOutputFallback`, each validated against the source text afterward to prune hallucinated items.

### `challengeSearchAgent` ("Topcoder Challenge Assistant")

| Property   | Value                                                          |
| ---------- | --------------------------------------------------------------- |
| **ID**     | `challenge-search-agent`                                       |
| **Model**  | `createModel('AWSBedrock', 'us.anthropic.claude-haiku-5-5')` by default |
| **Memory** | In-memory only (`Memory({ options: { lastMessages: 10 } })`) — no persistent storage backend, unlike `skillsMatchingAgent` |
| **Tools**  | `challengeVectorQueryTool`, `fetchProjectTool`, `fetchChallengeTool`, `fetchChallengeResourcesTool`, `fetchClientProjectsTool` |
| **Access** | `restricted` — `roles: ['administrator', 'Talent Manager']`, no `scopes` (all M2M callers denied) — same gate as `challenge-search` |

Answers natural-language questions about indexed Topcoder challenges. Infers `skills`/`type`/`track`/`groups` filters from the query and calls `challenge-vector-query`; never infers `projectId` from query text (it must arrive from the caller's context — see [Challenges Vector RAG](#challenges-vector-rag)). Grounds every answer solely in tool results. For callers needing raw ranked results with no LLM latency/cost/non-determinism, the `challenge-search` workflow shares the same underlying tool.

Can also answer "who's on this challenge" questions — copilot, reviewers, registrants, managers, observers — via `fetchChallengeResourcesTool` (ADR 0005), and "find me all the work done for client X" questions — walking clients → billing accounts → projects — via `fetchClientProjectsTool` (ADR 0007). Both tools, plus `fetchProjectTool` (also restricted since ADR 0007), are `restricted` (see [Access control](#access-control)): only callers with the `administrator` or `Talent Manager` role can invoke them, matching the RBAC platform-ui already enforces on the customer-portal page that hosts this agent.

### `jdRewriterAgent`

| Property   | Value                                                                       |
| ---------- | ----------------------------------------------------------------------------- |
| **ID**     | `jd-rewriter-agent`                                                          |
| **Model**  | `createModel('AWSBedrock', 'us.anthropic.claude-haiku-5-5')` by default |
| **Memory** | None                                                                         |
| **Tools**  | None — pure structured-output rewriter                                      |
| **Access** | `restricted` — `roles: ['administrator', 'Talent Manager']`, no `scopes` (all M2M callers denied) — same gate as `jd-autowrite` |

Rewrites a raw/rough job description into Topcoder's canonical structured format (formatted description + extracted skill keywords) for `jd-autowrite-workflow`.

### `letsTalkClassifierAgent`

| Property   | Value                                                                       |
| ---------- | ----------------------------------------------------------------------------- |
| **ID**     | `lets-talk-classifier-agent`                                                 |
| **Model**  | `createModel('AWSBedrock', 'us.anthropic.claude-haiku-5-5')` by default |
| **Memory** | None — stateless                                                             |
| **Tools**  | None. Output processor: `StructuredOutputValidator` (L2 feedback retries)    |

Scores one "Let's talk" form submission against the configured classes, in any language, for the `lets-talk-classification` workflow. Its instructions are generated from the class config. M2M-only (`ai:letstalk:classify`), like its workflow — see [Let's talk classification](#lets-talk-classification).

---

## Tools

Eight tools are defined under `src/mastra/tools/`, each a `createTool()` with a Zod input/output schema. The five Challenge/Project/Client tools call `TC_API_BASE` authorized as the requesting user or tc-ai-api's own M2M credential depending on the tool (see [Requestor Token Propagation to Topcoder Platform Tools](#requestor-token-propagation-to-topcoder-platform-tools)); the two Skills tools call unauthenticated public endpoints.

| Tool ID | Purpose | Called by |
| --- | --- | --- |
| `standardized-skills-fuzzy-match` | Fuzzy-match skill names | `skill-extraction-workflow` |
| `standardized-skills-semantic-search` | Vector-based skill search | `skill-extraction-workflow` |
| `fetch-challenge-by-id` | Fetch one challenge by UUID | `challenge-context-workflow`, `challenge-ingestion-workflow` |
| `search-challenges` | Paginated/filtered challenge search | `challenge-bulk-ingestion-workflow` |
| `challenge-vector-query` | Semantic + metadata-filtered vector search | `challengeSearchAgent`, `challenge-search` workflow |
| `fetch-project-by-id` | Resolve a `projectId` reference to project detail and team members, plus its client/subcontracting end customer | `challengeSearchAgent` (on-demand enrichment) — **restricted**: `administrator`/`Talent Manager` only (ADR 0007) |
| `fetch-challenge-resources` | List a challenge's resources (copilot/reviewers/registrants/managers/observers) | `challengeSearchAgent` — **restricted**: `administrator`/`Talent Manager` only (ADR 0005) |
| `fetch-client-projects` | Find a client's delivered work: client search → its billing accounts → their projects | `challengeSearchAgent` — **restricted**: `administrator`/`Talent Manager` only (ADR 0007) |

### `standardized-skills-fuzzy-match`

| Property   | Value                                                        |
| ---------- | ------------------------------------------------------------ |
| **ID**     | `standardized-skills-fuzzy-match`                            |
| **API**    | `GET {TC_API_BASE}/v5/standardized-skills/skills/fuzzymatch` |
| **Input**  | `{ term: string, size?: number }`                            |
| **Output** | `{ matches: [{ id: string, name: string }] }`                |

Performs fuzzy string matching against Topcoder's standardized skills taxonomy. Returns up to `size` matches for the given term.

### `standardized-skills-semantic-search`

| Property   | Value                                                                    |
| ---------- | ------------------------------------------------------------------------ |
| **ID**     | `standardized-skills-semantic-search`                                    |
| **API**    | `POST {TC_API_BASE}/v5/standardized-skills/skills/semantic-search`       |
| **Input**  | `{ text: string }`                                                       |
| **Output** | `{ matches: [{ id: string, name: string, weighted_distance: number }] }` |

Performs vector-based semantic search against the skills taxonomy. Returns matches ranked by cosine distance.

### `fetch-challenge-by-id`

| Property   | Value                                                              |
| ---------- | -------------------------------------------------------------------- |
| **ID**     | `fetch-challenge-by-id`                                             |
| **API**    | `GET {TC_API_BASE}/v6/challenges/:challengeId` (requestor token)    |
| **Input**  | `{ challengeId: uuid }`                                             |
| **Output** | Full challenge object — `name`, `description`, `privateDescription`, `descriptionFormat`, `status`, `track`, `type`, `tags`, `skills`, `projectId`, `groups`, timeline dates, `prizeSets`, `reviewers`, `discussions`, `overview`, `task`, `legacy` |

Fetches one challenge's full detail, including the reviewer-only `privateDescription` (consumers must be deliberate about never embedding or exposing it — the RAG ingestion path explicitly discards it).

### `search-challenges`

| Property   | Value                                                              |
| ---------- | -------------------------------------------------------------------- |
| **ID**     | `search-challenges`                                                  |
| **API**    | `GET {TC_API_BASE}/v6/challenges` (requestor token)                  |
| **Input**  | `{ projectId?, projectIds?, status?, approvalStatus?, types?, tracks?, tags?, groups?, updatedDateStart?, updatedDateEnd?, ids?, page?, perPage?, sortBy?, sortOrder? }` |
| **Output** | `{ challenges: [...], total, page, perPage }`                       |

Wraps the v6 endpoint's bare JSON array into a paginated envelope. Always requests `isLightweight: false` (the lightweight form omits `description`). `privateDescription` is intentionally excluded from every mapped result.

### `challenge-vector-query`

| Property   | Value                                                              |
| ---------- | -------------------------------------------------------------------- |
| **ID**     | `challenge-vector-query`                                             |
| **Input**  | `{ query?: string, skills?: string[], type?: string, track?: string, groups?: string[], projectId?: string \| string[], topK?: number, minScore?: number }` |
| **Output** | `{ success: boolean, count?: number, results?: [{ text, score, metadata }], error?: string }` |
| **Access** | `restricted` — `roles: ['administrator', 'Talent Manager']`, no `scopes` (all M2M callers denied) — same gate as `challenge-search-agent` / `challenge-search`; was `public` |

The shared retrieval primitive behind both the search agent and the deterministic `challenge-search` workflow — see [Challenges Vector RAG → Retrieval](#challenges-vector-rag) for filter composition and the metadata-only lookup path.

### `fetch-project-by-id`

| Property   | Value                                                              |
| ---------- | -------------------------------------------------------------------- |
| **ID**     | `fetch-project-by-id`                                                |
| **API**    | `GET {TC_API_BASE}/v6/projects/:projectId` (requestor token), plus `GET {TC_API_BASE}/v6/billing-accounts/:id` (requestor token — **never** `forceM2M`) when the project has a `billingAccountId` |
| **Input**  | `{ projectId: string, fields?: string }`                            |
| **Output** | `{ project: { id, name?, status?, type?, billingAccountId?, directProjectId?, techStack?, lastActivityAt?, lastActivityUserId?, members?: [{ userId, handle?, role?, isPrimary?, createdAt? }], client?: { id, name?, codeName? }, subcontractingEndCustomer? } }` |
| **Access** | `restricted` — `roles: ['administrator', 'Talent Manager']`, no `scopes` (all M2M callers denied) — was `public` before ADR 0007 |

Retrieval-time enrichment only (not used by ingestion): resolves the opaque `projectId` a challenge-search hit carries into project name/status/tech stack/last activity (`lastActivityAt`, `lastActivityUserId` — both optional, passed through as strings, same as `fetch-client-projects`' project rows) and project team `members` (`userId`, `handle`, project `role` such as `manager`/`copilot`/`customer`, `isPrimary`, `createdAt` — passed through from the project detail response when present; soft-deleted rows and audit fields are dropped, and name-search `matches` never carry them), under the caller's own authorization. The agent uses `members` for "who manages/copilots/is the customer on this project" questions and to put a handle on `lastActivityUserId` — distinct from `fetch-challenge-resources`, which lists who is on a single challenge. Since [ADR 0007](docs/adr/0007-client-billing-account-project-visibility.md), also enriches the result with the project's billing-account `client` and `subcontractingEndCustomer` (a plain string, not an object — confirmed against a real response) when the project has a `billingAccountId`. This enrichment is **fail-soft**: a missing `billingAccountId`, a non-2xx billing-account response, or a thrown error is logged and swallowed, returning the base project data without `client`/`subcontractingEndCustomer` rather than failing the whole call — and it **never** escalates to tc-ai-api's own M2M token, for any caller, so a `Talent Manager` whose own JWT can't see a given billing account silently gets the project back without client data rather than the tool escalating privilege on their behalf.

### `fetch-challenge-resources`

| Property   | Value                                                              |
| ---------- | -------------------------------------------------------------------- |
| **ID**     | `fetch-challenge-resources`                                          |
| **API**    | `GET {TC_API_BASE}/v6/resources?challengeId=...` (requestor token for `administrator`, tc-ai-api's own M2M token otherwise) |
| **Input**  | `{ challengeId: uuid, role?: 'copilot' \| 'reviewers' \| 'registrants' \| 'managers' \| 'observers' \| 'all', roleId?: uuid }` |
| **Output** | `{ challengeId, role, resources: [{ memberId, memberHandle, roleId, roleName, created? }], total, truncated }` |
| **Access** | `restricted` — `roles: ['administrator', 'Talent Manager']`, no `scopes` (all M2M callers denied) |

Lists who's on a challenge by role. `role` is a caller-facing category resolved server-side (`src/config/challenge-resource-roles.config.ts`) to the actual, possibly multi-valued, set of upstream resource-role names it covers (e.g. `reviewers` spans `Reviewer`, `Iterative Reviewer`, `Final Reviewer`, and several more) — the model never has to guess or supply a raw `roleId` UUID unless it already has one from a prior lookup, in which case `roleId` takes precedence. `truncated: true` means the challenge has more than 1000 total resources and the response is a partial list, not the full set. See [ADR 0005](docs/adr/0005-challenge-resources-tool-for-challenge-search-agent.md) for why credential selection branches on the caller's role instead of reacting to a `401`/`403` (the upstream API silently returns an empty result for privileged roles when unauthenticated/under-privileged, rather than erroring).

### `fetch-client-projects`

| Property   | Value                                                              |
| ---------- | -------------------------------------------------------------------- |
| **ID**     | `fetch-client-projects`                                              |
| **API**    | `GET {TC_API_BASE}/v6/clients` → `GET {TC_API_BASE}/v6/billing-accounts?clientId=` → `GET {TC_API_BASE}/v6/projects?billingAccountId=` (requestor token for every caller; no M2M escalation) |
| **Input**  | `{ codeName?: string, name?: string }` — at least one required |
| **Output** | `{ clients: [{ id, name?, codeName?, billingAccountsTruncated, billingAccounts: [{ id, name?, projectsTruncated, projects: [{ id, name?, status?, lastActivityAt?, lastActivityUserId? }] }] }], clientsTruncated }` |
| **Access** | `restricted` — `roles: ['administrator', 'Talent Manager']`, no `scopes` (all M2M callers denied) |

Finds the work delivered for a client/customer by walking Topcoder's v6 clients → billing accounts → projects hierarchy for a `codeName`/`name` search term, so `challengeSearchAgent` can answer "find me all the work done for client X" and then let the caller pick one project to resolve further with `fetch-project-by-id`. Each level is capped at 50 rows per invocation (bounding upstream fan-out), with a `...Truncated` flag surfacing when more exists than was fetched rather than looping through further pages. Each project row also carries the upstream `lastActivityAt` / `lastActivityUserId` (both optional, passed through as strings) so the agent can say which of a client's projects are active or most recent without a per-project follow-up call. The three list endpoints don't share one pagination shape: `clients` and `billing-accounts?clientId=` return the `{ page, perPage, total, totalPages, data }` envelope, while `projects?billingAccountId=` returns a bare array with pagination communicated via the same `X-Total`/`X-Page`/`X-Per-Page` headers `GET /v6/resources` uses (ADR 0005) — both confirmed against live responses, see [ADR 0007](docs/adr/0007-client-billing-account-project-visibility.md). Every upstream call forwards the requestor's token without M2M escalation, including on missing credentials or HTTP 401/403. The Projects API applies its configured internal billing account exclusions and active-membership exceptions. For non-admin callers, accounts without any visible projects are omitted entirely, including their IDs and names; this also omits genuinely empty accounts because the billing-account list alone cannot establish project visibility. Administrators retain empty accounts. Pagination flags still describe the upstream pages, so an empty filtered page can have `billingAccountsTruncated: true`.

---

## Scorers (Evaluation)

Two LLM-based scorers evaluate agent output quality at runtime (sampled):

### `skillDiscoveryAnswerRelevancyScorer`

Uses `createAnswerRelevancyScorer` from `@mastra/evals`. Measures whether the agent's response is relevant to the user's input query.

### `skillDiscoveryPromptAlignmentScorer`

Uses `createPromptAlignmentScorerLLM` from `@mastra/evals`. Measures whether the agent's response adheres to the system prompt instructions (evaluation mode: `user`).

Both scorers run on the same Ollama model (`MASTRA_EVAL_MODEL`, default `mistral:latest`) and are sampled at a configurable rate (`SKILL_DISCOVERY_EVAL_SAMPLE_RATE`, default 50%).

---

## Workflows — Skill Extraction

The core business logic lives in `skill-extraction-workflow.ts`, organized as a **main workflow** with **nested sub-workflows**.

### Workflow: `skill-extraction-workflow` (Main)

**Input:** `{ jobDescription: string }`  
**Output:** `{ jobDescription, matches: [{ id, name, score }], skillCandidateTerms: string[] }`  
**Access:** `restricted` — `roles: ['administrator', 'Talent Manager', 'Copilot', 'Project Manager']`, no `scopes` (all M2M callers denied) — same gate as `skillsMatchingAgent`, which it invokes in-process

#### Step Pipeline

| #   | Step ID                                            | Description                                                                   |
| --- | -------------------------------------------------- | ----------------------------------------------------------------------------- |
| 1   | `preprocess-job-description`                       | Normalize whitespace and truncate to `JD_MAX_CHARS` (default 6000)            |
| 2   | `generate-skill-candidate-terms`                   | Use `skillsMatchingAgent` (LLM) to extract skill search terms as a JSON array |
| 3   | `fuzzy-match-term-skills` (foreach)                | For each candidate term, call the fuzzy-match API tool (concurrency: 5)       |
| 4   | `skill-selection-and-refinement-workflow` (nested) | Split results into direct matches vs. terms needing semantic search           |
| 5   | `output-final-state`                               | Sort all matches by score (descending) and return final state                 |

### Sub-Workflow: `skill-selection-and-refinement-workflow`

Runs two branches **in parallel**:

| Branch              | Steps                                                                                                 |
| ------------------- | ----------------------------------------------------------------------------------------------------- |
| **Direct Match**    | `map-direct-matches-to-state` — Skills with exact name match get `score: 1.0`                         |
| **Semantic Search** | `filter-out-direct-matches` → `foreach(semantic-match-term-skills)` → `map-semantic-matches-to-state` |

### Scoring Logic

- **Direct matches** (fuzzy match name === search term, case-insensitive): `score = 1.0`
- **Semantic matches**: `score = max(0, min(1, 1 - (weighted_distance / threshold)))` where threshold defaults to `0.45`. Matches above the threshold are discarded.

---

## Challenges Vector RAG

Retrieval-Augmented Generation over Topcoder challenge descriptions: an ingestion pipeline that chunks and embeds challenge text into `pgvector`, and a retrieval surface exposed both as an LLM-backed agent and as a deterministic, LLM-free workflow. Ported from the `tc-challenges-vector-rag` prototype (see [ADR 0001](docs/adr/0001-integrate-challenges-vector-rag.md) for the full design record and rationale — decisions below are cited as `D#`).

### Overview

| Concern | Summary |
| --- | --- |
| **Vector store** | `PgVector` (`@mastra/pg`), same `MASTRA_DB_CONNECTION` database and `MASTRA_DB_SCHEMA` as the rest of Mastra (D3) — no new infrastructure. |
| **Embeddings** | Provider-switched: Ollama `nomic-embed-text` (768d) locally, AWS Bedrock `amazon.titan-embed-text-v2:0` (1024d) in production (D2). |
| **Ingestion source** | Primary: the Challenge Search API (`GET /v6/challenges`), via `searchChallengesTool` and the `challenge-bulk-ingestion` workflow (D11). Secondary: CSV backfill CLI, for offline/air-gapped environments. |
| **Retrieval** | Two paths sharing one tool (`challengeVectorQueryTool`) so they cannot diverge: `challenge-search-agent` (synthesised NL answers) and `challenge-search` workflow (raw ranked results, no LLM) (D8). |
| **Project scoping** | Vector metadata carries only an opaque `projectId` reference — no project attributes are denormalized in. Callers resolve project detail via a separate `GET /v6/projects/:projectId` call (D10). |

### Ingestion

**`challenge-ingestion`** (workflow) — ingests one challenge, by `challengeId` (fetched via `fetchChallengeTool`) or an inline record:

1. `resolve-challenge` — fetch or validate the inline record; `projectId` is carried through as a string reference only, never dereferenced (D10).
2. `chunk-and-embed` — `processDescription` (line-ending normalization, BOM-aware trim, HTML→Markdown, frontmatter strip) → `chunkChallengeDescription` (two-pass chunking, see below) → `enrichChunksWithChallengeName` → `embedMany` via the embedding-provider factory, wrapped in retry-with-backoff.
3. `upsert-vectors` — `ensureChallengeIndex()` (idempotent create/dimension-guard, D7), then `upsert({ deleteFilter: { challengeId } })` — delete-then-insert as one transaction, so a challenge is never left partially indexed.

Only the challenge's **public** `description` is ever embedded — `privateDescription` is never read by the ingestion path.

**`challenge-bulk-ingestion`** (workflow, D11) — paginates `searchChallengesTool` (filterable by `projectId`/`projectIds`, `status`, `types`, `tracks`, `tags`, `groups`, `updatedDateStart` for incremental sync) and fans out to `challenge-ingestion` per challenge with bounded concurrency (default 3). One bad challenge cannot abort the run — failures are captured per-challenge in the aggregated report.

**CLI (secondary path, D11):**

```bash
# CSV backfill — offline/air-gapped environments, or CSV exports that predate the search API
pnpm run ingest -- --file path/to/challenges.csv [--dry-run]
pnpm run ingest -- --folder path/to/csvs
pnpm run ingest -- --clear-all --folder path/to/csvs   # confirms, then drops the vector index

# Incremental sync / project-scoped backfill — thin wrapper around challenge-bulk-ingestion
pnpm run sync -- --project-id 17423 [--dry-run]
pnpm run sync -- --status ACTIVE --updated-since 2026-08-01 --concurrency 5
```

Both CLIs invoke the same workflows the API exposes (via `mastra.getWorkflowById(...).createRun().start(...)`), so the CLI and API paths cannot drift onto separate implementations. `ingest-challenges.ts` writes per-run logs to `logs/ingestion-<timestamp>/{output.log,error.log,report.json}` (git-ignored).

### Index administration API

Two custom routes for inspecting and pruning what the index currently holds — the backend for the **TopScout RAG** admin page. Both are **administrator-only** (`route`/`rag-challenges` policy, see [Access control](#access-control)).

```
GET    /v6/ai-api/rag/challenges                 list indexed challenges
DELETE /v6/ai-api/rag/challenges/:challengeId    remove one challenge's vectors
```

> **Why `/v6/ai-api/rag` and not `/v6/ai/rag`?** Mastra reserves its `apiPrefix` exclusively for built-in routes and **refuses to start** if a custom `apiRoutes` entry is registered at or beneath it — `validateCustomRoutePaths()` throws during `createHonoServer`, so the container crash-loops rather than failing a request. Custom routes therefore sit beside the prefix (`/v6/ai-chat`, `/v6/ai-api/*`) rather than under it, which is also why each base path needs its own entry in `apiAuthLayer`'s `protected` list. Their paths are absolute — Mastra mounts an `apiRoutes` entry at its literal `path`, unlike built-ins which it registers with `{ prefix: apiPrefix }`. `src/utils/routes/rag-index.routes.test.ts` asserts the collision rule, so a bad path fails a test instead of a deploy.

`GET` aggregates `challenge_embeddings` by `metadata->>'challengeId'` — the ingestion path writes one row per *chunk*, while an operator thinks in *challenges*. Query params: `page` (1-based, default 1), `perPage` (default 25, max 100), `projectId`, `track`, `type`, `search` (case-insensitive substring on challenge name **or** id). Empty/whitespace params are treated as absent.

The response body is a **bare JSON array**, with pagination in `X-Page` / `X-Per-Page` / `X-Total` / `X-Total-Pages` response headers — the Topcoder platform convention (already listed in this server's CORS `exposeHeaders`, so browsers can read them):

```json
[{ "challengeId": "…", "name": "…", "type": "Challenge", "track": "Development",
   "projectId": "17423", "chunks": 9, "ingestedAt": "2026-08-25T10:00:00.000Z" }]
```

Retrieval goes through PgVector's similarity API, which can't express "list distinct challenges, filtered and paginated", so these two queries run directly on the shared `PgVector.pool`. Every filter value is a bound parameter; the only interpolated identifiers are `VECTOR_INDEX_NAME` and `MASTRA_DB_SCHEMA`, both validated by `validateSqlIdentifier()`. `DELETE` counts the challenge's chunks, then removes them via `deleteVectors({ filter: { challengeId } })` (so metadata-filter translation stays in `@mastra/pg`), and responds `{ challengeId, deletedChunks }` — or **404** when the challenge holds no vectors, rather than reporting a successful no-op.

### Retrieval

- **`challengeVectorQueryTool`** — the shared retrieval primitive. Composes an `$and` metadata filter from `skills` (`$in`), `type`/`track` (`$eq`, free-form strings per D12 — not enums), `groups` (`$in`), and `projectId` (`$in`, D10). `query` is optional: with at least one filter and no query text, it performs a metadata-only lookup (`query({ filter })`, no `queryVector`) — e.g. "everything indexed for project 17423". The relevance threshold (`VECTOR_SEARCH_THRESHOLD`) is applied **after** retrieval in application code rather than passed to `query({ minScore })`, because passing `minScore` forces `@mastra/pg` off the HNSW ANN fast path onto a full exact scan.
- **`challenge-search-agent`** ("Topcoder Challenge Assistant") — infers `skills`/`type`/`track`/`groups` filters from natural language and calls the tool. Never infers `projectId` from the query text — that must come from the caller's context, and **scope filters must be enforced server-side**, not left to the model (see the ADR's security note).
- **`challenge-search`** (workflow, D8) — the deterministic, LLM-free path: same tool, same filter composition, so results cannot diverge from the agent path. Input adds `groupBy` (`chunk` | `challenge` | `project`, default `challenge`): `chunk` returns raw hits ungrouped; `challenge` groups hits by `challengeId` (best chunk score becomes the challenge score, contributing chunks listed underneath); `project` rolls the same hits up by `projectId`.
- **`fetchProjectTool`** (optional, D10) — retrieval-time enrichment: resolves a `projectId` from a hit to project name/status/tech stack/last activity/team members via `GET /v6/projects/:projectId`, under the caller's own authorization — plus, since ADR 0007, its billing account's client/subcontracting end customer. Not used by, and nothing in, the ingestion or retrieval path depends on it. Restricted to `administrator`/`Talent Manager` since ADR 0007 (see [Access control](#access-control)).

### Chunking strategy

Two-pass, mirroring the source prototype:

1. **Markdown-header pass** — splits on `#`/`##` headers, keeping code blocks and tables as atomic units.
2. **Size-based pass** — chunks over `RAG_CHUNK_MAX_SIZE` (default 512 chars) are recursively split (`RAG_CHUNK_OVERLAP`, default 50). Atomic blocks (code/tables) are kept intact if they fit the embedding model's context window; if an atomic block still exceeds it, it is force-split and reported (`forceSplits` in every ingestion report) — a rare safety fallback, not expected in real Topcoder data.

### Metadata schema

Every row is one challenge chunk. There is no separate text column — the chunk text lives in `metadata.text` (named `text`, not the prototype's `content`, to match `@mastra/rag`'s convention — see ADR 0001 for the full rationale):

| Field | Type | Notes |
| --- | --- | --- |
| `challengeId` | `string` | The `deleteFilter` key for per-challenge replacement. |
| `name` | `string` | Challenge title. |
| `type` | `string` | Free-form (`ChallengeType` reference table, D12) — not an enum. |
| `track` | `string` | Free-form (`ChallengeTrack.name`, D12) — not an enum. |
| `skills` | `string[]` | Filterable via `$in`. |
| `groups` | `string[]` | Filterable via `$in`. |
| `projectId` | `string \| null` | The **only** project field (D10). Stored as a string — `@mastra/pg` compares metadata scalars as text. |
| `chunkIndex` / `totalChunks` | `number` | 1-based position / total chunk count, for reassembly. |
| `text` | `string` | The chunk text, prefixed with `# Challenge: <name>`. |
| `ingestedAt` | `string` | ISO-8601. Compensates for Mastra's table having no `created_at` column. |

### Embedding models

| Provider | Model | Dimension | Context window | Use |
| --- | --- | --- | --- | --- |
| `TC-Ollama` | `nomic-embed-text` | 768 | 2048 | Local development default |
| `AWSBedrock` | `amazon.titan-embed-text-v2:0` | 1024 | 8192 | Production default |

Switching a given environment's embedding provider requires a full reindex — `VECTOR_INDEX_NAME` is environment-overridable, and `ensureChallengeIndex()` throws an actionable error if the configured model's dimension doesn't match an existing index (D7).

### Database bootstrap

Per D3, there is **no hand-maintained DDL script** — `PgVector.createIndex()` performs all schema/table/index creation on first use (schema, table, HNSW vector index, and btree `metadataIndexes` on `challengeId`/`projectId`/`track`). This assumes the `vector` extension is enabled and the runtime database role holds DDL privileges. Local development uses the same `docker/docker-compose.yml` (`pgvector/pgvector:pg16`) as the rest of the project — no separate `init-db` step.

---

## System One — decision API

> See [ADR 0009](docs/adr/0009-system-one-tool.md) for the design and the Mastra behaviours it is built around.

Ollama's System One (`POST /v1/systemone`, Ollama ≥ 0.35) scores a fixed set of caller-defined answers with a small local decision model and returns **probabilities** instead of text. It handles three question types: `choice` (one of N labels), `noul` (yes/no, returns P(yes)) and `score` (position on an ordered rubric, a weighted index in `[0, N-1]`).

**Services call the `system-one` workflow, never the tool.** Every call is then a persisted run (input, per-step payload/output/error/timing, result, caller identity). The `system-one` tool (`src/mastra/tools/system-one/`) holds the logic and is the future agent interface. It is deliberately not registered on Mastra or on any agent, so `/v6/ai/tools/system-one/execute` answers `404`. Access: `administrator` members or M2M tokens with `sys1:use`.

```bash
curl -X POST "$TC_AI_API/v6/ai/workflows/system-one/start-async?runId=$(uuidgen)" \
  -H "Authorization: Bearer $M2M_TOKEN_WITH_sys1:use" -H 'Content-Type: application/json' \
  -d '{ "inputData": {
        "state": {"ticket": "I was charged twice. Please refund the extra payment."},
        "questions": {
          "refund": { "type": "noul",   "instructions": "Is the customer requesting a refund?" },
          "label":  { "type": "choice", "instructions": "Which queue owns this ticket?",
                      "criteria": {"billing": "Payments and refunds", "bug": "Software errors", "other": null} } } } }'
```

- `inputData` is Ollama's request body. Two differences: `model` is optional and must be in `SYS1_ALLOWED_MODELS`, and `keep_alive` is ignored because the server sets it.
- `result` is Ollama's response verbatim, plus `provider`.
- **Failures arrive as HTTP 200** with `{ "status": "failed", "error": { "message": "[SYS1_…] …", "status": <code> } }`, and they are recorded. Branch on `status` first, then on the `[SYS1_…]` prefix or `error.status`:

  | Code | `error.status` | Meaning |
  | --- | --- | --- |
  | `SYS1_INVALID_INPUT` | 400 | Request failed the schema (message lists each field path) |
  | `SYS1_MODEL_NOT_ALLOWED` | 400 | `model` not allowlisted (message lists allowed models) |
  | `SYS1_INVALID_REQUEST` | 400 | Rejected upstream (context overflow, image to a non-vision model, …) |
  | `SYS1_REQUEST_TOO_LARGE` | 413 | > 64 KiB without images / > 32 MiB with images |
  | `SYS1_MODEL_UNAVAILABLE` | 503 | Allowed model not pulled on the Ollama host (ops fault) |
  | `SYS1_PROVIDER_UNAVAILABLE` / `SYS1_NOT_CONFIGURED` | 503 | Ollama unreachable / no Ollama URL configured |
  | `SYS1_UPSTREAM_ERROR` | 502 | Upstream 5xx, or a response that breaks the contract |
  | `SYS1_TIMEOUT` | 504 | No answer within `SYS1_TIMEOUT_MS` |

- HTTP-level errors happen before any run exists: `403` (missing role/scope), `413` (body over Mastra's 4.5 MB limit, i.e. ~3.3 MB of raw image), and `409 SYS1_RUN_ID_CONFLICT` (a `runId` that is already in use; omit it or send a fresh UUID).
- Read runs back with `GET /v6/ai/workflows/system-one/runs[/:runId]`. Callers see only their own runs; Studio and the database see all of them.
- Images are stored in run records as `{ sha256, bytes }`, never as base64. Such runs can't be restarted or time-travelled, and the `start-async` response still echoes the caller's own images. Run records include the caller's `state` and are kept indefinitely until a retention policy lands.

---

## Let's talk classification

> See [ADR 0010](docs/adr/0010-lets-talk-classification.md) for the design, the verification layers and the spike results.

Sorts inbound "Let's talk" form submissions into predefined buckets with no manual triage: `JUNK`, `COMMUNITY_OPPORTUNITY` (looking for work), `COMMUNITY_SKILLS` (learning or improving skills), `COMMUNITY_SUPPORT` (a problem to fix), `COMMUNITY_GENERAL` (no defined direction), `WIPRO_QUERIES` (Wipro employees and Wipro-internal matters) and `SALES_LEAD` by default (configurable through `LETS_TALK_CLASSES_JSON`). The `lets-talk-classification` workflow (validate-submission → classify-submission → finalize-classification) wraps `lets-talk-classifier-agent`. Access is **M2M-only**: a token with the `ai:letstalk:classify` scope. Every member is denied, administrator included, on both the workflow and the agent routes. The scope must exist on the `AUTH0_M2M_AUDIENCE` API and be granted to the triggering client.

```bash
curl -X POST "$TC_AI_API/v6/ai/workflows/lets-talk-classification/start-async" \
  -H "Authorization: Bearer $M2M_TOKEN_WITH_ai:letstalk:classify" -H 'Content-Type: application/json' \
  -d '{ "inputData": {
        "submissionId": "3f1c2a9e-6b7d-4e8f-9a01-2b3c4d5e6f70", "submittedAt": "2026-10-20T06:15:57Z",
        "memberId": "88774411", "interestedIn": "Hiring talent",
        "firstName": "Ana", "lastName": "García", "workEmail": "ana.garcia@acme.es", "companyName": "Acme S.L.",
        "message": "Buscamos un equipo de desarrolladores React para un proyecto de 6 meses..." } }'
```

```json
{ "status": "success", "result": {
    "submissionId": "3f1c2a9e-6b7d-4e8f-9a01-2b3c4d5e6f70",
    "classification": "SALES_LEAD", "confidence": 0.9,
    "confidences": { "JUNK": 0.02, "COMMUNITY_OPPORTUNITY": 0.02, "COMMUNITY_SKILLS": 0, "COMMUNITY_SUPPORT": 0.01,
                     "COMMUNITY_GENERAL": 0.03, "WIPRO_QUERIES": 0.02, "SALES_LEAD": 0.9 },
    "needsReview": false, "detectedLanguage": "es",
    "rationale": "A company asks for a React development team for a six-month project." } }
```

- **Input.** `submissionId` (UUID v4), `submittedAt` (UTC, `Z` suffix), optional `memberId`, plus `interestedIn`, `firstName`, `lastName`, `workEmail`, `companyName` and an **optional** `message` (empty in about half of real submissions). Unknown keys such as UTM parameters are dropped silently, so the raw form payload can be forwarded as-is.
- **What the model sees.** The name, company, selector value and message, plus the email **domain** with code-computed free-mail / disposable / Wipro (`wipro.com`) flags, and `isTopcoderMember`. It never sees the email address, the member id, the submission id or the timestamp.
- **Output.** `classification` is always the argmax of `confidences`, computed in code (ties go to the earlier configured class). `confidences` covers every configured class and sums to 1. `needsReview` is `true` when the message was empty, when the top confidence is below `LETS_TALK_MIN_CONFIDENCE`, or when the top two are within 0.1 of each other.
- **Verification and retries.** A broken model answer goes through layers: transport retries, tolerant coercions, processor feedback retries, strategy fallback with JSON repair, then a code-side check with one corrective re-run. A run that still has no usable answer **fails**; no class is ever guessed. At most 18 model calls per run with the defaults; typically 1. The classify step's output in the run record carries `meta` (`strategy`, `attempts`, `processorRetries`, `repaired`, `issuesFixedInCode`, `tokenUsage`).
- **Failures arrive as HTTP 200** with `{ "status": "failed", "error": { "message": "[LETS_TALK_…] …", "status": <code> } }`: `LETS_TALK_INVALID_INPUT` (400, lists each field path) or `LETS_TALK_INVALID_MODEL_OUTPUT` (502, lists the issues). Provider errors (e.g. Bedrock unreachable after retries) fail the run with the provider's message. Re-triggering is the caller's job.
- **Eval.** `LETS_TALK_EVAL=true pnpm test:integration tests/integration/lets-talk` runs 206 labeled samples against real Bedrock: 194 pseudonymized real submissions from the HubSpot export plus 12 synthetic gap-fillers (`tests/fixtures/lets-talk-samples.json`). It reports accuracy per source, L2/L4 retry rates and tokens per run. Raw CRM exports hold personal data and are git-ignored; commit only pseudonymized fixtures.

---

## Sequence Diagrams

### Skill Extraction Workflow — End-to-End

```mermaid
sequenceDiagram
    participant Client
    participant MastraServer as Mastra HTTP Server
    participant Auth as Auth0 Middleware
    participant ResID as Resource ID Middleware
    participant WF as skill-extraction-workflow
    participant PreProc as preprocess-job-description
    participant Agent as skillsMatchingAgent (LLM)
    participant FuzzyStep as fuzzy-match-term-skills
    participant FuzzyAPI as TC Standardized Skills API<br/>(Fuzzy Match)
    participant DirectMap as map-direct-matches-to-state
    participant FilterStep as filter-out-direct-matches
    participant SemanticStep as semantic-match-term-skills
    participant SemanticAPI as TC Standardized Skills API<br/>(Semantic Search)
    participant SemanticMap as map-semantic-matches-to-state
    participant Output as output-final-state

    Client->>MastraServer: POST /api/workflows/skill-extraction-workflow/start<br/>{ jobDescription: "..." }
    MastraServer->>Auth: Validate JWT (Auth0 Member or M2M)
    Auth-->>MastraServer: ✓ Authenticated user
    MastraServer->>ResID: Extract userId from JWT claims
    ResID-->>MastraServer: Set MASTRA_RESOURCE_ID_KEY
    MastraServer->>WF: Trigger workflow with input

    Note over WF: Step 1 — Preprocess
    WF->>PreProc: { jobDescription }
    PreProc-->>WF: Normalized & truncated JD (≤6000 chars)

    Note over WF: Step 2 — LLM Term Extraction
    WF->>Agent: Stream prompt with JD
    Agent->>Agent: Ollama mistral:latest inference
    Agent-->>WF: JSON array of skill candidate terms<br/>["React Native", "PostgreSQL", "Prisma ORM", ...]

    Note over WF: Step 3 — Fuzzy Match (parallel foreach)
    loop For each candidate term (concurrency: 5)
        WF->>FuzzyStep: term
        FuzzyStep->>FuzzyAPI: GET /v5/standardized-skills/skills/fuzzymatch?term=...&size=3
        FuzzyAPI-->>FuzzyStep: [{ id, name }, ...]
        FuzzyStep-->>WF: { term, matches }
    end

    Note over WF: Step 4 — Selection & Refinement (parallel branches)

    par Direct Match Branch
        WF->>DirectMap: All fuzzy results
        DirectMap->>DirectMap: Filter exact name matches → score: 1.0
        DirectMap-->>WF: Direct matches added to state
    and Semantic Search Branch
        WF->>FilterStep: All fuzzy results
        FilterStep-->>WF: Terms without direct matches
        loop For each unmatched term (concurrency: 5)
            WF->>SemanticStep: term
            SemanticStep->>SemanticAPI: POST /v5/standardized-skills/skills/semantic-search<br/>{ text: term }
            SemanticAPI-->>SemanticStep: [{ id, name, weighted_distance }, ...]
            SemanticStep-->>WF: { term, matches }
        end
        WF->>SemanticMap: All semantic results
        SemanticMap->>SemanticMap: Filter by threshold (0.45)<br/>Score = 1 - (distance/threshold)
        SemanticMap-->>WF: Semantic matches added to state
    end

    Note over WF: Step 5 — Output
    WF->>Output: Merge & sort all matches by score desc
    Output-->>WF: Final state

    WF-->>MastraServer: { jobDescription, skillCandidateTerms, matches }
    MastraServer-->>Client: 200 OK — Workflow result
```

### Authentication Flow

```mermaid
sequenceDiagram
    participant Client
    participant Server as Mastra HTTP Server
    participant CoreAuth as Mastra core auth flow
    participant MemberAuth as Shared JWT verifier (Member)
    participant M2MAuth as Shared JWT verifier (M2M)
    participant ResMiddleware as resourceIdMiddleware

    Client->>Server: Request to /v6/ai/* or /chat/:agentId<br/>Authorization: Bearer <JWT>
    Server->>CoreAuth: checkRouteAuth() — CompositeAuth

    alt Member Token
        CoreAuth->>MemberAuth: Verify JWT (domain: AUTH0_DOMAIN)
        MemberAuth-->>CoreAuth: ✓ Valid — user claims
    else M2M Token
        CoreAuth->>M2MAuth: Verify JWT (domain: AUTH0_M2M_DOMAIN)
        M2MAuth-->>CoreAuth: ✓ Valid — M2M claims
    end

    CoreAuth->>CoreAuth: mapUserToResourceId(user)<br/>→ set MASTRA_RESOURCE_ID_KEY
    CoreAuth->>CoreAuth: Store raw token<br/>→ set MASTRA_AUTH_TOKEN_KEY
    CoreAuth-->>Server: Authenticated — requestContext populated

    Server->>ResMiddleware: /v6/ai/* or /chat/* interceptor
    ResMiddleware->>ResMiddleware: Extract userId from<br/>https://<domain>/userId<br/>or fallback to 'sub' claim
    ResMiddleware->>ResMiddleware: Confirm/set MASTRA_RESOURCE_ID_KEY<br/>log authType + resourceId
    ResMiddleware-->>Server: Continue to handler
```

### Topcoder Platform Tool Call — Requestor Token Flow

`MASTRA_AUTH_TOKEN_KEY`, set once during authentication above, is threaded automatically by Mastra core all the way from the HTTP request into every tool a triggered agent run calls — no extra plumbing required. This is what lets `callTcApi()` forward the requestor's own token instead of a shared service credential:

```mermaid
sequenceDiagram
    participant Client
    participant ChatRoute as chatRoute() handler
    participant Agent as Mastra Agent
    participant Tool as fetch-challenge-by-id /<br/>search-challenges /<br/>fetch-project-by-id
    participant TcApiClient as callTcApi()
    participant TC as Topcoder Platform API
    participant M2M as M2MService (fallback only)

    Client->>ChatRoute: POST /chat/:agentId<br/>Authorization: Bearer <requestor JWT>
    Note over ChatRoute: MASTRA_AUTH_TOKEN_KEY already set<br/>on requestContext by core auth
    ChatRoute->>Agent: stream(messages, { requestContext })
    Agent->>Tool: execute(inputData, { requestContext })
    Tool->>TcApiClient: callTcApi({ toolId, url, requestContext })
    TcApiClient->>TcApiClient: token = requestContext.get(MASTRA_AUTH_TOKEN_KEY)
    TcApiClient->>TC: GET/POST ... Authorization: Bearer <requestor JWT>

    alt 2xx / non-401/403
        TC-->>TcApiClient: Response
    else 401 or 403 AND toolId listed in TOOL_M2M_FALLBACK_CONFIG
        TcApiClient->>TcApiClient: log warn (toolId, status)
        TcApiClient->>M2M: getM2MToken()
        M2M-->>TcApiClient: service M2M token
        TcApiClient->>TC: Retry once — Authorization: Bearer <M2M token>
        TC-->>TcApiClient: Response
    end

    TcApiClient-->>Tool: Response
    Tool-->>Agent: Mapped result
```

`fetch-challenge-by-id`, `search-challenges`, and `fetch-project-by-id` are **not** listed in `TOOL_M2M_FALLBACK_CONFIG` today, so for them the "else" branch never fires — a 401/403 from the requestor's own token is returned as-is.

With `DISABLE_AUTH=true` (local development) no request carries a bearer token at all, so `callTcApi()` uses the service M2M token for **any** tool when there is no requestor token — including the tools above that otherwise never escalate. This needs working `M2M_AUTH_CLIENT_ID`/`M2M_AUTH_CLIENT_SECRET` locally, never applies when a requestor token is present, and never applies with auth enabled.

`fetch-challenge-resources` (ADR 0005) doesn't fit this diagram: its upstream API returns `200` with a silently empty result for an under-privileged caller rather than a `401`/`403`, so there's nothing for the reactive fallback above to react to. It instead decides the credential *before* calling `callTcApi()` — `forceM2M: true` unless the caller is `administrator` — via `shouldForceM2M`, then calls once with whichever credential it picked. See [ADR 0005](docs/adr/0005-challenge-resources-tool-for-challenge-search-agent.md) Decision 3/4.

### Agent Interaction — Term Extraction Detail

```mermaid
sequenceDiagram
    participant WorkflowStep as generate-skill-candidate-terms
    participant Mastra as Mastra Runtime
    participant Agent as skillsMatchingAgent
    participant Ollama as Ollama (mistral:latest)
    participant Memory as PostgreSQL Memory Store
    participant Scorer as Eval Scorers (sampled)

    WorkflowStep->>Mastra: getAgent('skillsMatchingAgent')
    Mastra-->>WorkflowStep: Agent instance

    WorkflowStep->>Agent: stream([{ role: 'user', content: prompt }])
    Agent->>Ollama: POST /api/chat (streaming)

    loop Streaming tokens
        Ollama-->>Agent: token chunk
        Agent-->>WorkflowStep: text stream chunk
    end

    WorkflowStep->>WorkflowStep: Concatenate chunks → full output
    WorkflowStep->>WorkflowStep: Extract JSON array from text
    WorkflowStep->>WorkflowStep: Parse with Zod schema

    Note over Agent,Memory: Conversation stored for future context
    Agent->>Memory: Save thread messages

    opt Sampled (50% rate)
        Agent->>Scorer: Evaluate answer relevancy
        Agent->>Scorer: Evaluate prompt alignment
        Scorer-->>Agent: Scores logged to storage
    end

    WorkflowStep-->>WorkflowStep: Return string[] of candidate terms
```

---

## External API Interactions

The service communicates with the following external systems:

### 1. Topcoder Standardized Skills API

| Endpoint                                                             | Method | Purpose                                           | Called By                        |
| -------------------------------------------------------------------- | ------ | ------------------------------------------------- | -------------------------------- |
| `{TC_API_BASE}/v5/standardized-skills/skills/fuzzymatch?term=&size=` | `GET`  | Fuzzy string matching against the skills taxonomy | `standardizedSkillsFuzzyTool`    |
| `{TC_API_BASE}/v5/standardized-skills/skills/semantic-search`        | `POST` | Vector-based semantic search (`{ text }` body)    | `standardizedSkillsSemanticTool` |

These are **unauthenticated** calls (no bearer token forwarded). The API base URL is configured via `TC_API_BASE`.

### 2. Topcoder Challenges & Projects API (v6)

| Endpoint                                   | Method | Purpose                            | Called By              |
| ------------------------------------------- | ------ | ------------------------------------ | ----------------------- |
| `{TC_API_BASE}/v6/challenges/:challengeId` | `GET`  | Fetch full challenge detail          | `fetchChallengeTool`   |
| `{TC_API_BASE}/v6/challenges`              | `GET`  | Filtered/paginated challenge search  | `searchChallengesTool` |
| `{TC_API_BASE}/v6/projects/:projectId`     | `GET`  | Resolve a `projectId` reference      | `fetchProjectTool`     |
| `{TC_API_BASE}/v6/billing-accounts/:id`    | `GET`  | Enrich a resolved project with its client/subcontracting end customer | `fetchProjectTool` (ADR 0007) |
| `{TC_API_BASE}/v6/resources?challengeId=`  | `GET`  | List a challenge's resources, optionally filtered by `roleId` | `fetchChallengeResourcesTool` |
| `{TC_API_BASE}/v6/resource-roles`          | `GET`  | Resolve a caller-facing role category to resource-role ids (memoized per process) | `fetchChallengeResourcesTool` |
| `{TC_API_BASE}/v6/clients?codeName=&name=` | `GET`  | Search clients by code and/or name (paginated) | `fetchClientProjectsTool` (ADR 0007) |
| `{TC_API_BASE}/v6/billing-accounts?clientId=` | `GET` | List a client's billing accounts (paginated) | `fetchClientProjectsTool` (ADR 0007) |
| `{TC_API_BASE}/v6/projects?billingAccountId=` | `GET` | List a billing account's projects (paginated via headers, not a body envelope) | `fetchClientProjectsTool` (ADR 0007) |

Authorized as the **requesting user** for `fetchChallengeTool`/`searchChallengesTool` — the bearer token that authenticated the caller of `tc-ai-api` (member or M2M) is forwarded as-is via `callTcApi()`. See [Requestor Token Propagation to Topcoder Platform Tools](#requestor-token-propagation-to-topcoder-platform-tools) and [ADR 0002](docs/adr/0002-tc-api-requestor-token-with-m2m-fallback.md). No reactive M2M fallback is configured for either. The one exception is `challenge-context-workflow`, whose `fetch-challenge-details` step calls the exported `fetchChallenge` helper with `forceM2M: true` (service M2M token) instead of executing the tool — `challenge-ingestion-workflow` still executes the tool with the requestor's token. `fetchProjectTool` is also requestor-token-only, including for its billing-account enrichment call, and **never** escalates to M2M ([ADR 0007](docs/adr/0007-client-billing-account-project-visibility.md)) — even though, unlike the two above, it's now `restricted` rather than `public`. `fetchClientProjectsTool` also forwards the requestor's token for every call and omits accounts without visible projects for non-admin callers (PM-6517). `fetchChallengeResourcesTool` branches instead (`forceM2M`, ADR 0005): the requestor's own token only when they're `administrator`, tc-ai-api's service M2M token otherwise.

### 3. Ollama LLM API

| Endpoint                    | Method | Purpose                                         | Called By                          |
| --------------------------- | ------ | ----------------------------------------------- | ---------------------------------- |
| `{OLLAMA_API_URL}/api/chat` | `POST` | Streaming chat completion with `mistral:latest` | `skillsMatchingAgent` (via AI SDK) |
| `{OLLAMA_API_URL}/api/chat` | `POST` | Evaluation model inference                      | Evaluation scorers                 |

### 4. Auth0

| Endpoint                                                   | Purpose                                                                                                                              |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `https://{AUTH0_DOMAIN}/.well-known/jwks.json`             | JWKS for member token verification                                                                                                  |
| `https://{AUTH0_M2M_DOMAIN}/.well-known/jwks.json`         | JWKS for M2M token verification                                                                                                     |
| `{M2M_AUTH_URL}` (proxied via `M2M_AUTH_PROXY_SERVER_URL`) | Issues tc-ai-api's own service M2M token (`M2MService`) — used for `forceM2M` calls (incl. the `challenge-context` workflow's challenge fetch), tools opted into fallback, and token-less calls under `DISABLE_AUTH=true` |

### 5. PostgreSQL

| Purpose                                 | Connection                                          |
| --------------------------------------- | --------------------------------------------------- |
| Workflow state, step logs, eval results | `MASTRA_DB_CONNECTION` (schema: `MASTRA_DB_SCHEMA`) |
| Agent conversation memory (threads)     | Same connection, same schema                        |

---

## CI/CD Pipeline

### CircleCI (`.circleci/config.yml`)

The project uses CircleCI for automated builds and deployments:

| Job          | Branch    | Environment | Target          |
| ------------ | --------- | ----------- | --------------- |
| `build-dev`  | `develop` | DEV         | AWS ECS Fargate |
| `build-prod` | `master`  | PROD        | AWS ECS Fargate |

**Pipeline Steps:**

1. Checkout code
2. Set up remote Docker
3. Install AWS CLI and Topcoder deploy scripts (`tc-deploy-scripts` v1.4.19)
4. Build Docker image: `docker buildx build --no-cache=true -t tc-ai-api:latest .`
5. Configure AWS environment
6. Process parameter store variables
7. Deploy to ECS Fargate via `master_deploy.sh`

### GitHub Actions (`.github/workflows/code_reviewer.yml`)

A code review automation workflow (details in the workflow file).

---

## Deployment

### Docker

The multi-stage Dockerfile builds with Node.js 26.13.1 and pnpm 11.15.1, installs the frozen root lockfile, and runs lint, tests and dependency compatibility checks. The generated `.mastra/output` server receives the same security overrides and immutable shared-client reference before its production dependencies are installed.

The final Alpine image contains the generated server and the `workspace` skill assets. It uses Alpine's dynamically linked Node.js 26 package, runs as UID 10001, and starts `index.mjs` directly. Mastra Studio is disabled and temporary files use `/tmp`. `WORKSPACE_PATH` defaults to `/app/workspace`; ECS may override it. The server listens on `PORT` (default 3000). Supply configuration through ECS environment variables or secrets; `.env` files are excluded from the image.

Validate both dependency graphs after updates:

```sh
pnpm audit
pnpm run build
pnpm --dir .mastra/output audit --prod
pnpm run test:dependency-compat
```

### Infrastructure

- **Compute:** AWS ECS Fargate
- **Configuration:** AWS Systems Manager Parameter Store (`/config/tc-ai-api/`)
- **Scaling:** Managed by ECS service configuration
- **LLM:** Self-hosted Ollama instance (internal network at `ollama.topcoder-dev.com:11434` or local)

---

## API Surface (Auto-generated by Mastra)

Mastra automatically exposes the following REST endpoints:

| Endpoint | Method | Description | Access (see [Access control](#access-control)) |
| --- | --- | --- | --- |
| `/v6/ai/workflows/skill-extraction-workflow/start` | `POST` | Start the skill extraction workflow | `administrator`, `Talent Manager`, `Copilot`, `Project Manager` members; M2M denied |
| `/v6/ai/workflows/skill-extraction-workflow/runs/:runId` | `GET` | Get workflow run status/result | same as above |
| `/v6/ai/agents/skillsMatchingAgent/generate` | `POST` | Direct agent text generation | same as above |
| `/v6/ai/agents/skillsMatchingAgent/stream` | `POST` | Direct agent streaming generation | same as above |
| `/v6/ai/workflows/challenge-context/start` | `POST` | Structured challenge context extraction | `administrator`, `Talent Manager`, `Copilot` members; M2M with `ai:context-workflow:create` |
| `/v6/ai/workflows/jd-autowrite/start` | `POST` | Rewrite a job description into canonical form | `administrator`, `Talent Manager` members; M2M denied |
| `/v6/ai/workflows/challenge-search/start` | `POST` | Deterministic ranked challenge search (no LLM) | `administrator`, `Talent Manager` members; M2M denied |
| `/v6/ai/agents/challenge-search-agent/generate` | `POST` | Synthesised NL challenge search | `administrator`, `Talent Manager` members; M2M denied |
| `/v6/ai/agents/challenge-search-agent/stream` | `POST` | Synthesised NL challenge search (streaming) | same as above |
| `/v6/ai-chat/:agentId` | `POST` | Chat-route (SSE) front door to any agent | the named agent's policy |
| `/v6/ai/workflows/challenge-ingestion/start` | `POST` | Ingest one challenge by id or inline record | `administrator` / `challengesRAG:admin` |
| `/v6/ai/workflows/challenge-bulk-ingestion/start` | `POST` | Paginated bulk / incremental-sync ingestion | `administrator` / `challengesRAG:admin` |
| `/v6/ai/workflows/system-one/start-async` | `POST` | System One scoring run (ADR 0009) | `administrator` / `sys1:use` |
| `/v6/ai/workflows/lets-talk-classification/start-async` | `POST` | "Let's talk" form triage (ADR 0010) | M2M `ai:letstalk:classify` only |
| `/v6/ai-api/rag/challenges[/:challengeId]` | `GET` / `DELETE` | RAG index admin API | `administrator` / `challengesRAG:admin` |
| `/v6/ai/memory/*`, `/v6/ai/workspaces/*` | various | Per-user memory threads; read-only workspace files | any authenticated caller |
| `/studio/*` | `GET` | Mastra Studio UI (development only; disabled in the production image) | n/a |
| `/v6/ai-api/docs`, `/v6/ai-api/docs/openapi.json` | `GET` | Swagger UI / OpenAPI 3.1 spec — only when `SWAGGER_UI_ENABLED=true` | unauthenticated |

Every registry key also works in place of the `.id` (`/v6/ai/agents/challengeSearchAgent/...`) and resolves to the same policy. All `/v6/ai/*`, `/v6/ai-chat/*` and `/v6/ai-api/*` endpoints are protected by Auth0 authentication (unless `DISABLE_AUTH=true`) and scoped by the resource ID middleware; any `/v6/ai/*` path not listed in the access-control section fails closed.

### API docs (Swagger UI)

Set `SWAGGER_UI_ENABLED=true` on an environment (e.g. the dev ECS task's env, `/config/tc-ai-api/appvar`) to serve:

- **Swagger UI** — `https://api.topcoder-dev.com/v6/ai-api/docs`
- **OpenAPI spec** — `https://api.topcoder-dev.com/v6/ai-api/docs/openapi.json`

The flag is read when the server starts, so toggling it needs only a task restart, not a rebuild. Both routes are public. Every other route still needs a token: click **Authorize** in the UI and paste a member or M2M Auth0 JWT (without the `Bearer ` prefix).

Mastra's own `server.build.swaggerUI` / `openAPIDocs` aren't used, because they don't work behind the ALB:

- Mastra hard-codes Swagger UI at `/swagger-ui`, on the server root. The ALB forwards only `/v6/ai/*`, `/v6/ai-chat/*` and `/v6/ai-api/*` to this service.
- Mastra serves its spec at `/v6/ai/openapi.json`, which Auth0 and the resource-ID middleware protect, so the UI couldn't load it.
- The generated spec has no security scheme, so Swagger UI would have no way to send a token.

`src/utils/routes/api-docs.routes.ts` rebuilds the spec with Mastra's own generators (`@mastra/server/server-adapter`). The spec covers the built-in routes, served under `/v6/ai`, and the custom routes that carry `openapi` metadata, served from `/`. It also adds a bearer scheme. The two docs paths are added to the Auth0 providers' `public` list only while the flag is on.

Locally, `pnpm dev` also serves Mastra's default UI at `http://localhost:4111/swagger-ui`, whatever the flag says.

### Shared JWT denylists

Core `v4.0.0-rc.2` rejects authenticated JWTs whose subject or normalized user ID matches `ACCESS_CONTROL_BLOCKED_SUBJECTS` or `ACCESS_CONTROL_BLOCKED_USER_IDS`. Deployment binds both names to SecureStrings under `/config/common/global-appvar/`. Values are comma-separated exact identifiers. Replace ECS tasks after changing either parameter; existing verifier instances do not reload them.

### Agent attachments and optional API capabilities

Agent input processors reject remote image/file URLs before Mastra converts the
prompt or downloads attachments, including attachments recalled from thread
memory. The skills matching agent accepts text only; other configured agents
continue to accept inline data. Rejections use Mastra's normal tripwire response.

Tool and processor provider catalogs return 404 when no editor is configured.
The observability logs and branches endpoints return 404 when the configured
storage adapter inherits Mastra's unsupported base implementation. Supported
adapters and trace endpoints keep their normal behavior.
