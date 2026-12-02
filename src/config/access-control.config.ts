/**
 * Role/scope-based access control policy model and code-level defaults.
 * See docs/adr/0004-role-based-access-for-agents-workflows-tools.md.
 *
 * Policies are keyed on the resource's OWN `.id` (the value passed to
 * `new Agent({ id })` / `createWorkflow({ id })` / `createTool({ id })`) —
 * NOT the object-property name it happens to be registered under in
 * src/mastra/index.ts. Mastra's getAgentById/getWorkflowById resolve by `.id`
 * first, and 12 of the 13 registrations in this repo differ from their key
 * (only skillsMatchingAgent's matches).
 * A policy keyed on the wrong one silently never matches.
 */

export type AccessPolicy =
    /** Any authenticated caller. */
    | { mode: 'public' }
    /** Nobody, regardless of role/scope. */
    | { mode: 'deny' }
    /**
     * Member callers are checked against `roles` only, M2M callers against
     * `scopes` only. A policy configuring only one dimension implicitly
     * denies the other credential type.
     */
    | { mode: 'restricted'; roles?: string[]; scopes?: string[] };

/**
 * `route` covers this repo's own custom API routes (registerApiRoute entries
 * that are neither an agent nor a workflow), keyed on a stable slug rather
 * than a resource id — see ROUTE_PATH_TARGETS in ../utils/auth/access-control.
 */
export type AccessCategory = 'agent' | 'workflow' | 'tool' | 'route';

/**
 * Code-level defaults, mirroring TOOL_M2M_FALLBACK_CONFIG's convention:
 * a target id absent here falls through to ACCESS_CONTROL_DEFAULT_POLICY
 * (public unless overridden). Flipping an existing entry, or adding a new
 * `deny`/`restricted` entry, is a reviewable privilege decision.
 *
 * Env vars (ACCESS_POLICY_<CATEGORY>_<TARGET_KEY>_MODE/_ROLES/_SCOPES) take
 * precedence over anything here — see resolveAccessPolicy().
 */
/**
 * Shared member-role sets. Each agent/workflow pair below (and the tools the
 * challenge-search agent wraps) MUST reference the same constant so the agent
 * route can never drift from the workflow gate it fronts.
 */
export const MEMBER_ROLES_COPILOT_AND_UP: string[] = ['administrator', 'Talent Manager', 'Copilot'];
export const MEMBER_ROLES_TALENT_MANAGER_AND_UP: string[] = ['administrator', 'Talent Manager'];

/**
 * M2M scope for generating a challenge's review context. The AI reviewer (a Gitea Actions job with a
 * client-credentials token) starts `challenge-context` itself when a challenge reaches AI review
 * without one (PM-6850). The scope must exist on the AUTH0_M2M_AUDIENCE API and be granted to the
 * reviewer's M2M client.
 */
export const CHALLENGE_CONTEXT_M2M_SCOPES: string[] = ['ai:context-workflow:create'];

const SKILL_EXTRACTION_MEMBER_ROLES = [...MEMBER_ROLES_COPILOT_AND_UP, 'Project Manager'];

export const DEFAULT_ACCESS_POLICIES: Record<AccessCategory, Record<string, AccessPolicy>> = {
    agent: {
        // Skills extraction is a member-facing feature. Roles only ⇒ every
        // M2M token is denied. Keep in step with the `skill-extraction-workflow`
        // WORKFLOW policy below, which invokes this agent in-process.
        'skillsMatchingAgent': {
            mode: 'restricted',
            roles: SKILL_EXTRACTION_MEMBER_ROLES,
        },
        // Keep in step with the `challenge-context` WORKFLOW policy below,
        // which invokes this agent in-process.
        'challenge-parser-agent': {
            mode: 'restricted',
            roles: MEMBER_ROLES_COPILOT_AND_UP,
            scopes: CHALLENGE_CONTEXT_M2M_SCOPES,
        },
        // Same audience as its restricted tools (ADR 0005–0008) and the
        // `challenge-search` WORKFLOW policy below. Roles only ⇒ M2M denied.
        'challenge-search-agent': {
            mode: 'restricted',
            roles: MEMBER_ROLES_TALENT_MANAGER_AND_UP,
        },
        // Keep in step with the `jd-autowrite` WORKFLOW policy below, which
        // invokes this agent in-process. Roles only ⇒ M2M denied.
        'jd-rewriter-agent': {
            mode: 'restricted',
            roles: MEMBER_ROLES_TALENT_MANAGER_AND_UP,
        },
        // Same gate as the lets-talk-classification workflow (ADR 0010),
        // otherwise /agents/lets-talk-classifier-agent/generate is a public
        // bypass of it. Scopes only ⇒ every member token is denied.
        'lets-talk-classifier-agent': {
            mode: 'restricted',
            scopes: ['ai:letstalk:classify'],
        },
    },
    workflow: {
        // Keep in step with the `skillsMatchingAgent` AGENT policy above.
        'skill-extraction-workflow': {
            mode: 'restricted',
            roles: SKILL_EXTRACTION_MEMBER_ROLES,
        },
        // Keep in step with the `challenge-parser-agent` AGENT policy above.
        // Members from the Work app, and the AI reviewer's M2M token when a
        // challenge reaches AI review without a context.
        'challenge-context': {
            mode: 'restricted',
            roles: MEMBER_ROLES_COPILOT_AND_UP,
            scopes: CHALLENGE_CONTEXT_M2M_SCOPES,
        },
        // Keep in step with the `challenge-search-agent` AGENT policy above.
        'challenge-search': {
            mode: 'restricted',
            roles: MEMBER_ROLES_TALENT_MANAGER_AND_UP,
        },
        // Keep in step with the `jd-rewriter-agent` AGENT policy above.
        'jd-autowrite': {
            mode: 'restricted',
            roles: MEMBER_ROLES_TALENT_MANAGER_AND_UP,
        },
        // Both rewrite the shared vector index — restricted out of the box so a
        // fresh deploy is safe before any operator sets an env var.
        'challenge-ingestion': {
            mode: 'restricted',
            roles: ['administrator'],
            scopes: ['challengesRAG:admin'],
        },
        'challenge-bulk-ingestion': {
            mode: 'restricted',
            roles: ['administrator'],
            scopes: ['challengesRAG:admin'],
        },
        // System One (ADR 0009) — gates every /workflows/system-one/* route at
        // the auth hook. Keep in step with the `system-one` TOOL policy below:
        // widening only this one yields runs that start and then fail in the
        // evaluate step with "Access denied for tool".
        'system-one': {
            mode: 'restricted',
            roles: ['administrator'],
            scopes: ['sys1:use'],
        },
        // Let's talk classification (ADR 0010) — automated M2M caller only
        // (no member roles ⇒ members denied, administrator included). Keep in
        // step with the `lets-talk-classifier-agent` AGENT policy above.
        'lets-talk-classification': {
            mode: 'restricted',
            scopes: ['ai:letstalk:classify'],
        },
    },
    tool: {
        // Reachable directly via POST /tools/challenge-vector-query/execute.
        // Returns indexed challenge text with caller-chosen groups/projectId
        // filters and no server-side tenant scoping (ADR 0001 security note),
        // so it must not be weaker than the agent and workflow that wrap it.
        // Keep in step with `challenge-search-agent` / `challenge-search`.
        'challenge-vector-query': {
            mode: 'restricted',
            roles: MEMBER_ROLES_TALENT_MANAGER_AND_UP,
        },
        'fetch-challenge-resources': {
            mode: 'restricted',
            roles: MEMBER_ROLES_TALENT_MANAGER_AND_UP,
        },
        'fetch-member-insights': {
            mode: 'restricted',
            roles: MEMBER_ROLES_TALENT_MANAGER_AND_UP,
        },
        'search-members': {
            mode: 'restricted',
            roles: MEMBER_ROLES_TALENT_MANAGER_AND_UP,
        },
        // Was public — restricted per ADR 0007, since it now also surfaces a
        // project's client/billing identity, not just project detail.
        'fetch-project-by-id': {
            mode: 'restricted',
            roles: MEMBER_ROLES_TALENT_MANAGER_AND_UP,
        },
        'fetch-client-projects': {
            mode: 'restricted',
            roles: MEMBER_ROLES_TALENT_MANAGER_AND_UP,
        },
        // The in-execute guard of the System One tool (ADR 0009); runs again
        // inside the system-one workflow's evaluate step. Keep in step with the
        // `system-one` WORKFLOW policy above.
        'system-one': {
            mode: 'restricted',
            roles: ['administrator'],
            scopes: ['sys1:use'],
        },
    },
    route: {
        // The RAG index admin API (list/delete indexed challenges) mutates the
        // same shared vector index as the ingestion workflows above, so it
        // ships behind the same credential requirements.
        'rag-challenges': {
            mode: 'restricted',
            roles: ['administrator'],
            scopes: ['challengesRAG:admin'],
        },
        // Built-in Mastra families that run agents/workflows named in the
        // request body or a stored record — the auth hook cannot resolve the
        // real target, so the whole family is closed. Open one with an env
        // override (ACCESS_POLICY_ROUTE_<SLUG>_MODE / _ROLES / _SCOPES) only
        // once a consumer is named; see ROUTE_PATH_TARGETS for the paths.
        'openai-compat': { mode: 'deny' },
        'schedules': { mode: 'deny' },
        'datasets': { mode: 'deny' },
        // Bare GET /agents, /workflows, /tools, /system listings: agent system
        // prompts, tool schemas and dependency versions. Operators only.
        'catalog': {
            mode: 'restricted',
            roles: ['administrator'],
        },
    },
};

/**
 * Registry key -> canonical `.id`, per category.
 *
 * Mastra's getAgentById/getWorkflowById resolve by `.id` FIRST and then fall
 * back to the object-property name a resource is registered under in
 * src/mastra/index.ts, so BOTH spellings address the same resource over HTTP:
 *
 *   POST /v6/ai/workflows/challenge-ingestion/start        <- .id
 *   POST /v6/ai/workflows/challengeIngestionWorkflow/start <- registry key
 *
 * Policies are keyed on `.id`, so without this map the second spelling
 * resolves to "no policy configured" and silently defaults to public — i.e.
 * any restriction is bypassable by spelling the target the other way. This is
 * not hypothetical: platform-ui's RAG_CHALLENGE_INGESTION_WORKFLOW_ID default
 * was the registry key. resolveAccessPolicy() canonicalises through this map
 * before looking anything up.
 *
 * Every registration whose key differs from its `.id` MUST appear here; the
 * unit tests assert both spellings resolve identically.
 */
export const TARGET_ID_ALIASES: Record<AccessCategory, Record<string, string>> = {
    agent: {
        challengeParserAgent: 'challenge-parser-agent',
        challengeSearchAgent: 'challenge-search-agent',
        jdRewriterAgent: 'jd-rewriter-agent',
        letsTalkClassifierAgent: 'lets-talk-classifier-agent',
        // skillsMatchingAgent's key and .id already match.
    },
    workflow: {
        challengeBulkIngestionWorkflow: 'challenge-bulk-ingestion',
        challengeContextWorkflow: 'challenge-context',
        challengeIngestionWorkflow: 'challenge-ingestion',
        challengeSearchWorkflow: 'challenge-search',
        jdAutowriteWorkflow: 'jd-autowrite',
        letsTalkClassificationWorkflow: 'lets-talk-classification',
        skillExtractionWorkflow: 'skill-extraction-workflow',
        systemOneWorkflow: 'system-one',
    },
    // Tools ARE addressable by URL (ADR 0009 C1): POST /tools/:toolId/execute
    // resolves agent-attached tools via findToolInAgents. That lookup matches
    // on the tool's `.id` only — never on the key it's attached under — so
    // there is no second spelling to alias.
    tool: {},
    // Route slugs are assigned by this repo, so there is no second spelling.
    route: {},
};

/** Resolves a registry key to the canonical `.id` a policy is keyed on. */
export function canonicalTargetId(category: AccessCategory, targetId: string): string {
    return TARGET_ID_ALIASES[category][targetId] ?? targetId;
}

/**
 * Upper-snake-cases a target's `.id` into the env var fragment used by the
 * per-target override keys.
 *
 * toEnvKey('challenge-bulk-ingestion') === 'CHALLENGE_BULK_INGESTION'
 * toEnvKey('skillsMatchingAgent')      === 'SKILLS_MATCHING_AGENT'
 */
export function toEnvKey(targetId: string): string {
    return targetId
        // camelCase / PascalCase boundaries -> underscore
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        // any run of non-alphanumerics (-, :, ., space, ...) -> single underscore
        .replace(/[^A-Za-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .toUpperCase();
}
