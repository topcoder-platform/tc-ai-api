/**
 * Unit tests for the role/scope access-control layer.
 * See docs/adr/0004-role-based-access-for-agents-workflows-tools.md.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import {
    canonicalTargetId,
    DEFAULT_ACCESS_POLICIES,
    TARGET_ID_ALIASES,
    toEnvKey,
    type AccessCategory,
    type AccessPolicy,
} from '../../config/access-control.config';
import {
    _resetAccessPolicyCache,
    authorizeAccessPolicy,
    checkAccess,
    MASTRA_USER_CONTEXT_KEY,
    resolveAccessPolicy,
    toAuthenticatedCaller,
    ToolAccessDeniedError,
    withAccessPolicy,
} from './access-control';

vi.mock('../logger', () => ({
    tcAILogger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

const ROLES_CLAIM = 'https://topcoder.com/roles';
const USERID_CLAIM = 'https://topcoder.com/userId';

/** Env keys this suite sets; wiped before and after every test. */
const MANAGED_ENV = [
    'TC_API_BASE',
    'DISABLE_AUTH',
    'ACCESS_CONTROL_DEFAULT_POLICY',
    'ACCESS_CONTROL_ROLES_CLAIM',
    'ACCESS_CONTROL_BLOCKED_SUBJECTS',
];
const originalEnv: Record<string, string | undefined> = {};

beforeEach(() => {
    for (const key of Object.keys(process.env)) {
        if (key.startsWith('ACCESS_POLICY_')) delete process.env[key];
    }
    for (const key of MANAGED_ENV) {
        originalEnv[key] = process.env[key];
        delete process.env[key];
    }
    _resetAccessPolicyCache();
});

afterEach(() => {
    for (const key of Object.keys(process.env)) {
        if (key.startsWith('ACCESS_POLICY_')) delete process.env[key];
    }
    for (const key of MANAGED_ENV) {
        if (originalEnv[key] === undefined) delete process.env[key];
        else process.env[key] = originalEnv[key];
    }
    _resetAccessPolicyCache();
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function memberUser(roles: string[] = []): Record<string, unknown> {
    return { sub: 'auth0|123', [USERID_CLAIM]: '88774433', [ROLES_CLAIM]: roles };
}

function m2mUser(scopes: string[] = []): Record<string, unknown> {
    return { sub: 'client-id@clients', isMachine: true, scope: scopes.join(' ') };
}

/**
 * Mirrors what coreAuthMiddleware actually hands authorizeUser:
 * adaptToMastraAuthRequest() returns a HonoRequestLike ({ raw, headers, header }),
 * NOT a Request — so `request.url` is undefined and getWebRequest() is required.
 */
function authRequest(path: string, method = 'GET') {
    const raw = new Request(`http://localhost${path}`, { method });
    return { raw, headers: raw.headers, header: (n: string) => raw.headers.get(n) ?? undefined };
}

describe('blocked subject', () => {
    beforeEach(() => {
        process.env.ACCESS_CONTROL_BLOCKED_SUBJECTS = 'auth0|500034025';
    });

    it.each([
        '/v6/ai/agents/skillsMatchingAgent/generate',
        '/v6/ai/agents/skillsMatchingAgent/stream',
        '/v6/ai/memory/threads',
        '/v6/ai/workspaces/workspace/fs/read',
        '/v6/ai/tool-providers',
        '/v6/ai/workflows/skillExtractionWorkflow/start',
        '/v6/ai-chat/skillsMatchingAgent',
        '/v6/ai-api/rag/challenges',
    ])('denies %s even with administrator claims', (path) => {
        const user = { ...memberUser(['administrator']), sub: 'auth0|500034025' };
        expect(authorizeAccessPolicy(user, authRequest(path))).toBe(false);
    });

    it('does not block other subjects or trust an unrelated ID claim', () => {
        // A public (unconfigured) agent path, so only the subject block could deny.
        const request = authRequest('/v6/ai/agents/some-unregistered-agent/generate');
        expect(authorizeAccessPolicy(memberUser(), request)).toBe(true);
        expect(authorizeAccessPolicy({ ...memberUser(), id: 'auth0|500034025' }, request)).toBe(true);
    });

    it('supports multiple comma-separated subjects with whitespace and empty entries', () => {
        process.env.ACCESS_CONTROL_BLOCKED_SUBJECTS = ' auth0|500034025, , client-id@clients ,';
        const request = authRequest('/v6/ai/memory/threads');
        expect(authorizeAccessPolicy({ sub: 'auth0|500034025' }, request)).toBe(false);
        expect(authorizeAccessPolicy(m2mUser(), request)).toBe(false);
        expect(authorizeAccessPolicy(memberUser(), request)).toBe(true);
    });

    it.each([undefined, '', ' ,  , '])('does not block any subject when the list is %s', (value) => {
        if (value === undefined) delete process.env.ACCESS_CONTROL_BLOCKED_SUBJECTS;
        else process.env.ACCESS_CONTROL_BLOCKED_SUBJECTS = value;
        expect(authorizeAccessPolicy({ sub: 'auth0|500034025' }, authRequest('/v6/ai/memory/threads'))).toBe(true);
    });

    it('matches complete, case-sensitive subjects rather than substrings', () => {
        const request = authRequest('/v6/ai/memory/threads');
        for (const sub of ['auth0|5000340250', 'auth0|50003402', 'AUTH0|500034025']) {
            expect(authorizeAccessPolicy({ sub }, request)).toBe(true);
        }
    });
});

// ---------------------------------------------------------------------------
// toAuthenticatedCaller
// ---------------------------------------------------------------------------

describe('toAuthenticatedCaller', () => {
    it('reads member roles from the TC roles claim', () => {
        const caller = toAuthenticatedCaller(memberUser(['administrator', 'copilot']));
        expect(caller).toEqual({
            isM2M: false,
            roles: ['administrator', 'copilot'],
            scopes: [],
        });
    });

    it('uses verified machine identity and splits the scope claim', () => {
        const caller = toAuthenticatedCaller(m2mUser(['challengesRAG:admin', 'read:challenges']));
        expect(caller).toEqual({
            isM2M: true,
            roles: [],
            scopes: ['challengesRAG:admin', 'read:challenges'],
        });
    });

    it('does not infer machine identity from a missing user ID or a scope claim', () => {
        const user = { sub: 'human-subject', scope: 'ai:letstalk:classify', isMachine: false };
        expect(toAuthenticatedCaller(user).isM2M).toBe(false);
        expect(toAuthenticatedCaller({ sub: 'human-subject', scope: user.scope }).isM2M).toBe(false);
    });

    it('ignores a non-array roles claim and non-string entries', () => {
        expect(toAuthenticatedCaller({ [USERID_CLAIM]: '1', [ROLES_CLAIM]: 'admin' }).roles).toEqual([]);
        expect(
            toAuthenticatedCaller({ [USERID_CLAIM]: '1', [ROLES_CLAIM]: ['ok', 42, null] }).roles,
        ).toEqual(['ok']);
    });

    it('honours ACCESS_CONTROL_ROLES_CLAIM as an override', () => {
        process.env.ACCESS_CONTROL_ROLES_CLAIM = 'custom/roles';
        const caller = toAuthenticatedCaller({
            [USERID_CLAIM]: '1',
            [ROLES_CLAIM]: ['ignored'],
            'custom/roles': ['administrator'],
        });
        expect(caller.roles).toEqual(['administrator']);
    });

    it('derives the claim domain from TC_API_BASE', () => {
        process.env.TC_API_BASE = 'https://api.topcoder-dev.com';
        const caller = toAuthenticatedCaller({
            'https://topcoder-dev.com/userId': '1',
            'https://topcoder-dev.com/roles': ['administrator'],
        });
        expect(caller).toMatchObject({ isM2M: false, roles: ['administrator'] });
    });
});

// ---------------------------------------------------------------------------
// checkAccess — the truth table
// ---------------------------------------------------------------------------

describe('checkAccess', () => {
    const restricted: AccessPolicy = {
        mode: 'restricted',
        roles: ['administrator'],
        scopes: ['challengesRAG:admin'],
    };

    it('public always allows', () => {
        expect(checkAccess(toAuthenticatedCaller(memberUser()), { mode: 'public' })).toBe(true);
        expect(checkAccess(toAuthenticatedCaller(m2mUser()), { mode: 'public' })).toBe(true);
    });

    it('deny always denies', () => {
        expect(
            checkAccess(toAuthenticatedCaller(memberUser(['administrator'])), { mode: 'deny' }),
        ).toBe(false);
        expect(
            checkAccess(toAuthenticatedCaller(m2mUser(['challengesRAG:admin'])), { mode: 'deny' }),
        ).toBe(false);
    });

    it('restricted allows a member with a matching role', () => {
        expect(
            checkAccess(toAuthenticatedCaller(memberUser(['copilot', 'administrator'])), restricted),
        ).toBe(true);
    });

    it('restricted matches roles case-insensitively', () => {
        expect(
            checkAccess(toAuthenticatedCaller(memberUser(['Administrator'])), restricted),
        ).toBe(true);
        expect(
            checkAccess(
                toAuthenticatedCaller(memberUser(['talent manager'])),
                { mode: 'restricted', roles: ['Talent Manager'] },
            ),
        ).toBe(true);
    });

    it('restricted denies a member without a matching role', () => {
        expect(checkAccess(toAuthenticatedCaller(memberUser(['copilot'])), restricted)).toBe(false);
    });

    it('restricted allows M2M with a matching scope', () => {
        expect(
            checkAccess(toAuthenticatedCaller(m2mUser(['challengesRAG:admin'])), restricted),
        ).toBe(true);
    });

    it('restricted denies M2M without a matching scope', () => {
        expect(checkAccess(toAuthenticatedCaller(m2mUser(['read:challenges'])), restricted)).toBe(
            false,
        );
    });

    it('restricted with only roles configured denies every M2M caller', () => {
        const rolesOnly: AccessPolicy = { mode: 'restricted', roles: ['administrator'] };
        expect(checkAccess(toAuthenticatedCaller(m2mUser(['challengesRAG:admin'])), rolesOnly)).toBe(
            false,
        );
        expect(checkAccess(toAuthenticatedCaller(memberUser(['administrator'])), rolesOnly)).toBe(
            true,
        );
    });

    it('restricted with only scopes configured denies every member caller', () => {
        const scopesOnly: AccessPolicy = { mode: 'restricted', scopes: ['challengesRAG:admin'] };
        expect(checkAccess(toAuthenticatedCaller(memberUser(['administrator'])), scopesOnly)).toBe(
            false,
        );
        expect(checkAccess(toAuthenticatedCaller(m2mUser(['challengesRAG:admin'])), scopesOnly)).toBe(
            true,
        );
    });
});

// ---------------------------------------------------------------------------
// toEnvKey — every id in the resource inventory
// ---------------------------------------------------------------------------

describe('toEnvKey', () => {
    it.each([
        ['challenge-search-agent', 'CHALLENGE_SEARCH_AGENT'],
        ['challenge-parser-agent', 'CHALLENGE_PARSER_AGENT'],
        ['jd-rewriter-agent', 'JD_REWRITER_AGENT'],
        ['skillsMatchingAgent', 'SKILLS_MATCHING_AGENT'],
        ['challenge-ingestion', 'CHALLENGE_INGESTION'],
        ['challenge-bulk-ingestion', 'CHALLENGE_BULK_INGESTION'],
        ['challenge-search', 'CHALLENGE_SEARCH'],
        ['challenge-context', 'CHALLENGE_CONTEXT'],
        ['skill-extraction-workflow', 'SKILL_EXTRACTION_WORKFLOW'],
        ['jd-autowrite', 'JD_AUTOWRITE'],
        ['challenge-vector-query', 'CHALLENGE_VECTOR_QUERY'],
        ['fetch-challenge-by-id', 'FETCH_CHALLENGE_BY_ID'],
        ['fetch-challenge-resources', 'FETCH_CHALLENGE_RESOURCES'],
        ['fetch-member-insights', 'FETCH_MEMBER_INSIGHTS'],
        ['fetch-project-by-id', 'FETCH_PROJECT_BY_ID'],
        ['fetch-client-projects', 'FETCH_CLIENT_PROJECTS'],
        ['search-challenges', 'SEARCH_CHALLENGES'],
        ['standardized-skills-fuzzy-match', 'STANDARDIZED_SKILLS_FUZZY_MATCH'],
        ['standardized-skills-semantic-search', 'STANDARDIZED_SKILLS_SEMANTIC_SEARCH'],
    ])('maps %s -> %s', (id, expected) => {
        expect(toEnvKey(id)).toBe(expected);
    });
});

// ---------------------------------------------------------------------------
// resolveAccessPolicy
// ---------------------------------------------------------------------------

describe('resolveAccessPolicy', () => {
    it('resolves both ingestion workflows to the baked-in restricted policy with no env set', () => {
        for (const id of ['challenge-ingestion', 'challenge-bulk-ingestion']) {
            expect(resolveAccessPolicy('workflow', id)).toEqual({
                mode: 'restricted',
                roles: ['administrator'],
                scopes: ['challengesRAG:admin'],
            });
        }
    });

    it('defaults an unconfigured target to public', () => {
        expect(resolveAccessPolicy('agent', 'some-unregistered-agent')).toEqual({ mode: 'public' });
        expect(resolveAccessPolicy('tool', 'fetch-challenge-by-id')).toEqual({ mode: 'public' });
    });

    it('keeps challenge-vector-query no weaker than the agent and workflow that wrap it', () => {
        const tool = resolveAccessPolicy('tool', 'challenge-vector-query');
        expect(tool).toEqual({ mode: 'restricted', roles: ['administrator', 'Talent Manager'] });
        expect(tool).toEqual(resolveAccessPolicy('agent', 'challenge-search-agent'));
        expect(tool).toEqual(resolveAccessPolicy('workflow', 'challenge-search'));
    });

    it('denies the body-targeted route families and restricts the catalogue by default', () => {
        for (const slug of ['openai-compat', 'schedules', 'datasets']) {
            expect(resolveAccessPolicy('route', slug)).toEqual({ mode: 'deny' });
        }
        expect(resolveAccessPolicy('route', 'catalog')).toEqual({ mode: 'restricted', roles: ['administrator'] });
    });

    it('includes Project Managers in the skills agent and workflow policies by default', () => {
        const expected = {
            mode: 'restricted',
            roles: ['administrator', 'Talent Manager', 'Copilot', 'Project Manager'],
        };
        expect(resolveAccessPolicy('agent', 'skillsMatchingAgent')).toEqual(expected);
        expect(resolveAccessPolicy('workflow', 'skill-extraction-workflow')).toEqual(expected);
    });

    it('resolves the challenge-context pair to the three-role member policy plus the reviewer M2M scope by default', () => {
        const expected = {
            mode: 'restricted',
            roles: ['administrator', 'Talent Manager', 'Copilot'],
            scopes: ['ai:context-workflow:create'],
        };
        expect(resolveAccessPolicy('agent', 'challenge-parser-agent')).toEqual(expected);
        expect(resolveAccessPolicy('workflow', 'challenge-context')).toEqual(expected);
    });

    it('resolves the challenge-search / jd pairs to the two-role member policy with no env set', () => {
        const expected = {
            mode: 'restricted',
            roles: ['administrator', 'Talent Manager'],
        };
        expect(resolveAccessPolicy('agent', 'challenge-search-agent')).toEqual(expected);
        expect(resolveAccessPolicy('workflow', 'challenge-search')).toEqual(expected);
        expect(resolveAccessPolicy('agent', 'jd-rewriter-agent')).toEqual(expected);
        expect(resolveAccessPolicy('workflow', 'jd-autowrite')).toEqual(expected);
    });

    it('keeps every agent/workflow pair in step (agent route is not a bypass of its workflow gate)', () => {
        const pairs: [string, string][] = [
            ['skillsMatchingAgent', 'skill-extraction-workflow'],
            ['challenge-parser-agent', 'challenge-context'],
            ['challenge-search-agent', 'challenge-search'],
            ['jd-rewriter-agent', 'jd-autowrite'],
            ['lets-talk-classifier-agent', 'lets-talk-classification'],
        ];
        for (const [agentId, workflowId] of pairs) {
            expect(resolveAccessPolicy('agent', agentId)).toEqual(
                resolveAccessPolicy('workflow', workflowId),
            );
        }
    });

    it('resolves fetch-challenge-resources to the baked-in restricted policy with no env set', () => {
        expect(resolveAccessPolicy('tool', 'fetch-challenge-resources')).toEqual({
            mode: 'restricted',
            roles: ['administrator', 'Talent Manager'],
        });
    });

    it('resolves fetch-member-insights to the baked-in restricted policy with no env set', () => {
        expect(resolveAccessPolicy('tool', 'fetch-member-insights')).toEqual({
            mode: 'restricted',
            roles: ['administrator', 'Talent Manager'],
        });
    });

    it('resolves search-members to the baked-in restricted policy with no env set (ADR 0008)', () => {
        expect(resolveAccessPolicy('tool', 'search-members')).toEqual({
            mode: 'restricted',
            roles: ['administrator', 'Talent Manager'],
        });
    });

    it('resolves fetch-project-by-id and fetch-client-projects to the baked-in restricted policy with no env set (ADR 0007)', () => {
        for (const id of ['fetch-project-by-id', 'fetch-client-projects']) {
            expect(resolveAccessPolicy('tool', id)).toEqual({
                mode: 'restricted',
                roles: ['administrator', 'Talent Manager'],
            });
        }
    });

    it('honours ACCESS_CONTROL_DEFAULT_POLICY=deny as the global default', () => {
        process.env.ACCESS_CONTROL_DEFAULT_POLICY = 'deny';
        expect(resolveAccessPolicy('agent', 'some-unregistered-agent')).toEqual({ mode: 'deny' });
        // ...but a code default still beats the global default.
        expect(resolveAccessPolicy('workflow', 'challenge-ingestion').mode).toBe('restricted');
    });

    it('lets an env override beat the code default', () => {
        process.env.ACCESS_POLICY_WORKFLOW_CHALLENGE_INGESTION_MODE = 'public';
        expect(resolveAccessPolicy('workflow', 'challenge-ingestion')).toEqual({ mode: 'public' });
    });

    it('comma-splits and trims _ROLES / _SCOPES', () => {
        process.env.ACCESS_POLICY_WORKFLOW_CHALLENGE_SEARCH_ROLES = ' administrator , copilot ';
        process.env.ACCESS_POLICY_WORKFLOW_CHALLENGE_SEARCH_SCOPES = 'a:b, c:d';
        expect(resolveAccessPolicy('workflow', 'challenge-search')).toEqual({
            mode: 'restricted',
            roles: ['administrator', 'copilot'],
            scopes: ['a:b', 'c:d'],
        });
    });

    it('throws an actionable error on an invalid _MODE', () => {
        process.env.ACCESS_POLICY_TOOL_SEARCH_CHALLENGES_MODE = 'restricted';
        expect(() => resolveAccessPolicy('tool', 'search-challenges')).toThrow(
            /ACCESS_POLICY_TOOL_SEARCH_CHALLENGES_MODE/,
        );
    });

    it('throws on an invalid ACCESS_CONTROL_DEFAULT_POLICY', () => {
        process.env.ACCESS_CONTROL_DEFAULT_POLICY = 'open';
        expect(() => resolveAccessPolicy('agent', 'some-unregistered-agent')).toThrow(
            /ACCESS_CONTROL_DEFAULT_POLICY/,
        );
    });
});

// ---------------------------------------------------------------------------
// authorizeAccessPolicy — the HTTP boundary
// ---------------------------------------------------------------------------

describe('authorizeAccessPolicy', () => {
    const INGEST = '/v6/ai/workflows/challenge-ingestion/start-async';

    it('denies a member lacking the administrator role', () => {
        expect(authorizeAccessPolicy(memberUser(['copilot']), authRequest(INGEST))).toBe(false);
    });

    it('allows a member with the administrator role', () => {
        expect(authorizeAccessPolicy(memberUser(['administrator']), authRequest(INGEST))).toBe(true);
    });

    it('denies M2M lacking challengesRAG:admin', () => {
        expect(authorizeAccessPolicy(m2mUser(['read:challenges']), authRequest(INGEST))).toBe(false);
    });

    it('allows M2M with challengesRAG:admin', () => {
        expect(authorizeAccessPolicy(m2mUser(['challengesRAG:admin']), authRequest(INGEST))).toBe(
            true,
        );
    });

    it('allows an agent path with no configured policy, regardless of role/scope', () => {
        expect(
            authorizeAccessPolicy(memberUser([]), authRequest('/v6/ai/agents/some-unregistered-agent/generate')),
        ).toBe(true);
    });

    it('allows a Project Manager to create, start, and poll a skills extraction run', () => {
        const caller = memberUser(['Project Manager']);
        const workflow = '/v6/ai/workflows/skillExtractionWorkflow';
        expect(authorizeAccessPolicy(caller, authRequest(`${workflow}/create-run`, 'POST'))).toBe(true);
        expect(authorizeAccessPolicy(caller, authRequest(`${workflow}/start?runId=run-1`, 'POST'))).toBe(true);
        expect(authorizeAccessPolicy(caller, authRequest(`${workflow}/runs/run-1`))).toBe(true);
    });

    it('lets the AI reviewer M2M token create, start, and poll a challenge-context run (PM-6850)', () => {
        const reviewer = m2mUser(['ai:context-workflow:create']);
        const workflow = '/v6/ai/workflows/challenge-context';
        expect(authorizeAccessPolicy(reviewer, authRequest(`${workflow}/create-run`, 'POST'))).toBe(true);
        expect(authorizeAccessPolicy(reviewer, authRequest(`${workflow}/start?runId=run-1`, 'POST'))).toBe(true);
        expect(authorizeAccessPolicy(reviewer, authRequest(`${workflow}/runs/run-1`))).toBe(true);
        // The registry-key spelling resolves to the same policy.
        expect(
            authorizeAccessPolicy(reviewer, authRequest('/v6/ai/workflows/challengeContextWorkflow/create-run', 'POST')),
        ).toBe(true);
    });

    it('still denies an M2M token without the challenge-context scope, and keeps the member roles', () => {
        const createRun = authRequest('/v6/ai/workflows/challenge-context/create-run', 'POST');
        expect(authorizeAccessPolicy(m2mUser(['read:challenges']), createRun)).toBe(false);
        expect(authorizeAccessPolicy(memberUser(['Copilot']), createRun)).toBe(true);
        expect(authorizeAccessPolicy(memberUser(['Topcoder User']), createRun)).toBe(false);
    });

    it('lets a Copilot member into skills extraction but not JD rewriting', () => {
        const skills = authRequest('/v6/ai/agents/skillsMatchingAgent/generate');
        const skillsWf = authRequest('/v6/ai/workflows/skill-extraction-workflow/start-async');
        const jd = authRequest('/v6/ai/agents/jd-rewriter-agent/generate');
        const jdWf = authRequest('/v6/ai/workflows/jd-autowrite/start-async');

        expect(authorizeAccessPolicy(memberUser(['copilot']), skills)).toBe(true);
        expect(authorizeAccessPolicy(memberUser(['copilot']), skillsWf)).toBe(true);
        expect(authorizeAccessPolicy(memberUser(['copilot']), jd)).toBe(false);
        expect(authorizeAccessPolicy(memberUser(['copilot']), jdWf)).toBe(false);

        expect(authorizeAccessPolicy(memberUser(['Talent Manager']), jd)).toBe(true);
        expect(authorizeAccessPolicy(memberUser(['administrator']), jdWf)).toBe(true);
    });

    it('denies a plain member and every M2M caller on the member-facing agents and workflows', () => {
        const paths = [
            '/v6/ai/agents/skillsMatchingAgent/generate',
            '/v6/ai-chat/skillsMatchingAgent',
            '/v6/ai/workflows/skill-extraction-workflow/start-async',
            '/v6/ai/agents/challenge-parser-agent/generate',
            '/v6/ai/workflows/challenge-context/start-async',
            '/v6/ai/agents/challenge-search-agent/generate',
            '/v6/ai-chat/challenge-search-agent',
            '/v6/ai/workflows/challenge-search/start-async',
            '/v6/ai/agents/jd-rewriter-agent/generate',
            '/v6/ai/workflows/jd-autowrite/start-async',
            // registry-key spellings must be gated identically
            '/v6/ai/agents/challengeSearchAgent/generate',
            '/v6/ai/workflows/skillExtractionWorkflow/start-async',
            '/v6/ai/workflows/jdAutowriteWorkflow/start-async',
        ];
        for (const path of paths) {
            expect(authorizeAccessPolicy(memberUser([]), authRequest(path))).toBe(false);
            expect(authorizeAccessPolicy(memberUser(['Topcoder User']), authRequest(path))).toBe(false);
            expect(authorizeAccessPolicy(m2mUser(['challengesRAG:admin', 'sys1:use']), authRequest(path))).toBe(false);
            expect(authorizeAccessPolicy(memberUser(['administrator']), authRequest(path))).toBe(true);
        }
    });

    it('resolves the chatRoute path to category agent and applies that agent policy', () => {
        process.env.ACCESS_POLICY_AGENT_CHALLENGE_SEARCH_AGENT_ROLES = 'administrator';
        const chat = () => authRequest('/v6/ai-chat/challenge-search-agent');
        expect(authorizeAccessPolicy(memberUser(['copilot']), chat())).toBe(false);
        expect(authorizeAccessPolicy(memberUser(['administrator']), chat())).toBe(true);
        // ...and matches its native /v6/ai/agents/:agentId counterpart.
        expect(
            authorizeAccessPolicy(
                memberUser(['copilot']),
                authRequest('/v6/ai/agents/challenge-search-agent/stream'),
            ),
        ).toBe(false);
    });

    it('allows only the allowlisted uncategorised families (memory, workspaces)', () => {
        expect(authorizeAccessPolicy(memberUser([]), authRequest('/v6/ai/memory/threads'))).toBe(true);
        expect(authorizeAccessPolicy(memberUser([]), authRequest('/v6/ai/memory/threads/t1/messages'))).toBe(true);
        expect(authorizeAccessPolicy(m2mUser([]), authRequest('/v6/ai/memory/status'))).toBe(true);
        expect(authorizeAccessPolicy(memberUser([]), authRequest('/v6/ai/workspaces'))).toBe(true);
        expect(authorizeAccessPolicy(memberUser([]), authRequest('/v6/ai/workspaces/ws/fs/read'))).toBe(true);
    });

    it('fails closed on every other uncategorised path, even for administrators', () => {
        const paths = [
            '/v6/ai/telemetry',
            '/v6/ai/observability/traces',
            '/v6/ai/stored/agents',
            '/v6/ai/editor/builder/settings',
            '/v6/ai/agent-builder',
            '/v6/ai/agent-controller',
            '/v6/ai/vector/pg/query',
            '/v6/ai/mcp/v0/servers',
            '/v6/ai/scores',
            '/v6/ai/logs',
            '/v6/ai/auth/credentials/sign-up',
            '/v6/ai/memories', // prefix must match a whole segment, not a substring
        ];
        for (const path of paths) {
            expect(authorizeAccessPolicy(memberUser(['administrator']), authRequest(path))).toBe(false);
            expect(authorizeAccessPolicy(m2mUser(['challengesRAG:admin', 'sys1:use']), authRequest(path))).toBe(false);
        }
    });

    it('resolves the A2A path to category agent and applies that agent policy', () => {
        // lets-talk-classifier-agent is M2M-only; A2A must not be a member bypass.
        const a2a = (id: string) => authRequest(`/v6/ai/a2a/${id}`);
        expect(authorizeAccessPolicy(memberUser(['administrator']), a2a('lets-talk-classifier-agent'))).toBe(false);
        expect(authorizeAccessPolicy(m2mUser(['ai:letstalk:classify']), a2a('lets-talk-classifier-agent'))).toBe(true);
        // ...and the member-facing agents keep their role gate on this path too.
        expect(authorizeAccessPolicy(memberUser([]), a2a('jd-rewriter-agent'))).toBe(false);
        expect(authorizeAccessPolicy(memberUser(['Talent Manager']), a2a('jd-rewriter-agent'))).toBe(true);
        expect(authorizeAccessPolicy(memberUser(['copilot']), a2a('jdRewriterAgent'))).toBe(false);
    });

    it('denies the body-targeted Mastra families (OpenAI-compat, schedules, datasets) for everyone', () => {
        const paths = [
            '/v6/ai/v1/responses',
            '/v6/ai/v1/conversations',
            '/v6/ai/schedules',
            '/v6/ai/schedules/s1/run',
            '/v6/ai/datasets',
            '/v6/ai/datasets/d1/experiments/e1/items/i1/run',
            '/v6/ai/experiments',
        ];
        for (const path of paths) {
            expect(authorizeAccessPolicy(memberUser(['administrator']), authRequest(path))).toBe(false);
            expect(authorizeAccessPolicy(m2mUser(['challengesRAG:admin', 'sys1:use']), authRequest(path))).toBe(false);
        }
    });

    it('lets an env override re-open a denied route family for a named consumer', () => {
        process.env.ACCESS_POLICY_ROUTE_SCHEDULES_ROLES = 'administrator';
        _resetAccessPolicyCache();
        expect(authorizeAccessPolicy(memberUser(['administrator']), authRequest('/v6/ai/schedules'))).toBe(true);
        expect(authorizeAccessPolicy(memberUser(['Talent Manager']), authRequest('/v6/ai/schedules'))).toBe(false);
        expect(authorizeAccessPolicy(m2mUser(['sys1:use']), authRequest('/v6/ai/schedules'))).toBe(false);
    });

    it('restricts the bare catalogue listings to administrators without touching the /:id routes', () => {
        for (const path of ['/v6/ai/agents', '/v6/ai/workflows', '/v6/ai/tools', '/v6/ai/system/packages']) {
            expect(authorizeAccessPolicy(memberUser(['Talent Manager']), authRequest(path))).toBe(false);
            expect(authorizeAccessPolicy(m2mUser(['sys1:use']), authRequest(path))).toBe(false);
            expect(authorizeAccessPolicy(memberUser(['administrator']), authRequest(path))).toBe(true);
        }
        // /agents/:id is still the agent's own policy, not the catalogue slug.
        expect(
            authorizeAccessPolicy(memberUser(['Talent Manager']), authRequest('/v6/ai/agents/jd-rewriter-agent')),
        ).toBe(true);
        expect(
            authorizeAccessPolicy(memberUser(['Talent Manager']), authRequest('/v6/ai/tools/challenge-vector-query/execute')),
        ).toBe(true);
    });

    it('preserves the subject and expiry authorization checks', () => {
        // No sub/id at all.
        expect(authorizeAccessPolicy({ [USERID_CLAIM]: '1' }, authRequest(INGEST))).toBe(false);
        expect(authorizeAccessPolicy(null, authRequest(INGEST))).toBe(false);
        // Expired.
        const expired = { ...memberUser(['administrator']), exp: Math.floor(Date.now() / 1000) - 60 };
        expect(authorizeAccessPolicy(expired, authRequest(INGEST))).toBe(false);
    });

    it('fails closed when the request URL cannot be recovered', () => {
        // A HonoRequestLike with no `raw` Request — getWebRequest() returns undefined.
        const headerOnly = { header: () => undefined } as any;
        expect(authorizeAccessPolicy(memberUser(['administrator']), headerOnly)).toBe(false);
    });

    it('works when handed a bare Request too (the other MastraAuthRequest shape)', () => {
        expect(
            authorizeAccessPolicy(memberUser(['administrator']), new Request(`http://localhost${INGEST}`)),
        ).toBe(true);
        expect(
            authorizeAccessPolicy(memberUser(['copilot']), new Request(`http://localhost${INGEST}`)),
        ).toBe(false);
    });
});

// ---------------------------------------------------------------------------
// withAccessPolicy — the tool boundary
// ---------------------------------------------------------------------------

describe('withAccessPolicy', () => {
    const TOOL_ID = 'search-challenges';

    function fakeTool(id = TOOL_ID) {
        const execute = vi.fn(async (input: unknown) => ({ ok: true, input }));
        return { tool: withAccessPolicy({ id, execute } as any), execute };
    }

    function ctx(user?: Record<string, unknown>) {
        return { requestContext: { get: (k: string) => (k === 'user' ? user : undefined) } };
    }

    it('leaves a tool with no execute untouched', () => {
        const tool = { id: 'noop' } as any;
        expect(withAccessPolicy(tool)).toBe(tool);
    });

    it('preserves the Mastra tool marker on the clone', () => {
        const marker = Symbol.for('mastra.core.tool.Tool');
        const source: any = { id: 'x', execute: async () => 1 };
        source[marker] = true;
        expect(marker in (withAccessPolicy(source) as any)).toBe(true);
    });

    it('allows any caller for a public-policy tool', async () => {
        const { tool, execute } = fakeTool();
        await expect(tool.execute!({ q: 1 }, ctx(memberUser([])))).resolves.toEqual({
            ok: true,
            input: { q: 1 },
        });
        expect(execute).toHaveBeenCalledOnce();
    });

    it('bypasses the check entirely when DISABLE_AUTH=true, even with no user', async () => {
        process.env.DISABLE_AUTH = 'true';
        process.env.ACCESS_POLICY_TOOL_SEARCH_CHALLENGES_MODE = 'deny';
        const { tool, execute } = fakeTool();
        await expect(tool.execute!({}, ctx(undefined))).resolves.toEqual({ ok: true, input: {} });
        expect(execute).toHaveBeenCalledOnce();
    });

    it('denies when there is no user on the request context', async () => {
        const { tool, execute } = fakeTool();
        await expect(tool.execute!({}, ctx(undefined))).rejects.toBeInstanceOf(
            ToolAccessDeniedError,
        );
        expect(execute).not.toHaveBeenCalled();
    });

    it('denies a member without the required role and allows one with it', async () => {
        process.env.ACCESS_POLICY_TOOL_SEARCH_CHALLENGES_ROLES = 'administrator';
        const { tool } = fakeTool();
        await expect(tool.execute!({}, ctx(memberUser(['copilot'])))).rejects.toThrow(
            /Access denied for tool "search-challenges"/,
        );
        await expect(tool.execute!({}, ctx(memberUser(['administrator'])))).resolves.toMatchObject({
            ok: true,
        });
    });

    it('denies M2M without the required scope and allows one with it', async () => {
        process.env.ACCESS_POLICY_TOOL_SEARCH_CHALLENGES_SCOPES = 'challengesRAG:admin';
        const { tool } = fakeTool();
        await expect(tool.execute!({}, ctx(m2mUser(['read:challenges'])))).rejects.toBeInstanceOf(
            ToolAccessDeniedError,
        );
        await expect(
            tool.execute!({}, ctx(m2mUser(['challengesRAG:admin']))),
        ).resolves.toMatchObject({ ok: true });
    });
});

// ---------------------------------------------------------------------------
// Registry-key aliases — both spellings of a target must resolve identically,
// or a restriction is bypassable by addressing it the other way.
// ---------------------------------------------------------------------------

describe('registry-key aliases', () => {
    const aliasEntries = (['agent', 'workflow', 'tool', 'route'] as AccessCategory[])
        .flatMap(category => Object.entries(TARGET_ID_ALIASES[category])
            .map(([registryKey, canonicalId]) => ({ canonicalId, category, registryKey })));

    it.each(aliasEntries)(
        '$category: $registryKey resolves to the $canonicalId policy',
        ({ category, registryKey, canonicalId }) => {
            expect(canonicalTargetId(category, registryKey)).toBe(canonicalId);
            expect(resolveAccessPolicy(category, registryKey)).toEqual(
                resolveAccessPolicy(category, canonicalId),
            );
        },
    );

    it('leaves an id that is already canonical untouched', () => {
        expect(canonicalTargetId('agent', 'skillsMatchingAgent')).toBe('skillsMatchingAgent');
        expect(canonicalTargetId('workflow', 'challenge-ingestion')).toBe('challenge-ingestion');
    });

    it('denies the registry-key spelling of a restricted workflow over HTTP', () => {
        // The regression this map exists for: platform-ui's default workflow id
        // was the registry key, which used to resolve to "no policy" -> public.
        const byRegistryKey = '/v6/ai/workflows/challengeIngestionWorkflow/start';
        const byId = '/v6/ai/workflows/challenge-ingestion/start';

        for (const path of [byRegistryKey, byId]) {
            expect(authorizeAccessPolicy(memberUser(['copilot']), authRequest(path))).toBe(false);
            expect(authorizeAccessPolicy(memberUser(['administrator']), authRequest(path))).toBe(true);
        }
    });

    it('keeps every env override reachable from the registry-key spelling', () => {
        process.env.ACCESS_POLICY_WORKFLOW_CHALLENGE_SEARCH_ROLES = 'administrator';
        _resetAccessPolicyCache();

        expect(resolveAccessPolicy('workflow', 'challengeSearchWorkflow')).toEqual({
            mode: 'restricted',
            roles: ['administrator'],
            scopes: undefined,
        });
    });

    /**
     * The object-property names under `agents: { ... }` / `workflows: { ... }`
     * in src/mastra/index.ts, read from source so this suite needs neither a
     * database nor a model provider to know the registry.
     */
    function registryKeysFromSource(category: 'agent' | 'workflow'): string[] {
        const source = readFileSync(join(__dirname, '../../mastra/index.ts'), 'utf8');
        const block = new RegExp(`^\\s*${category}s:\\s*\\{([\\s\\S]*?)^\\s*\\},`, 'm').exec(source);
        if (!block) throw new Error(`no ${category}s block found in src/mastra/index.ts`);
        return block[1]
            .split('\n')
            .map(line => line.replace(/\/\/.*$/, '').trim().replace(/,$/, ''))
            .filter(line => /^[A-Za-z_$][\w$]*$/.test(line));
    }

    it('reads the registry keys from src/mastra/index.ts', () => {
        expect(registryKeysFromSource('agent')).toContain('skillsMatchingAgent');
        expect(registryKeysFromSource('agent')).toContain('challengeSearchAgent');
        expect(registryKeysFromSource('workflow')).toContain('skillExtractionWorkflow');
        expect(registryKeysFromSource('workflow')).toContain('systemOneWorkflow');
    });

    it('has an alias entry for every restricted code default whose key differs', () => {
        // Guards the standing footgun: adding a restricted entry keyed on `.id`
        // without registering its registry key leaves the alias open. A policy
        // id is covered when it IS a registry key (both spellings coincide) or
        // when some registry key aliases to it. Derived from the registry
        // source rather than a hand-maintained exception list, so renaming an
        // id without an alias fails here instead of silently resolving public.
        for (const category of ['agent', 'workflow'] as const) {
            const restrictedIds = Object.entries(DEFAULT_ACCESS_POLICIES[category])
                .filter(([, policy]) => policy.mode !== 'public')
                .map(([id]) => id);
            const covered = new Set([
                ...registryKeysFromSource(category),
                ...Object.values(TARGET_ID_ALIASES[category]),
            ]);

            for (const id of restrictedIds) {
                expect(covered, `${category} "${id}" is neither a registry key nor an alias target`).toContain(id);
            }
        }
    });

    it('aliases every registry key whose spelling differs from its policy id', () => {
        // The inverse guard: a registration whose key differs from any policy
        // id or alias target would be a second, ungated spelling.
        for (const category of ['agent', 'workflow'] as const) {
            const policyIds = new Set(Object.keys(DEFAULT_ACCESS_POLICIES[category]));
            const aliasKeys = new Set(Object.keys(TARGET_ID_ALIASES[category]));
            for (const key of registryKeysFromSource(category)) {
                expect(
                    policyIds.has(key) || aliasKeys.has(key),
                    `${category} registry key "${key}" has neither a policy keyed on it nor an alias entry`,
                ).toBe(true);
            }
        }
    });
});

// ---------------------------------------------------------------------------
// The `route` category — this repo's own custom API routes
// ---------------------------------------------------------------------------

describe('route policies', () => {
    const LIST = '/v6/ai-api/rag/challenges';
    const DELETE_ONE = '/v6/ai-api/rag/challenges/9f1c2e4a-7b3d';

    it('ships the RAG index admin API restricted, with no env vars set', () => {
        expect(resolveAccessPolicy('route', 'rag-challenges')).toEqual({
            mode: 'restricted',
            roles: ['administrator'],
            scopes: ['challengesRAG:admin'],
        });
    });

    it.each([LIST, DELETE_ONE])('denies a non-administrator on %s', path => {
        expect(authorizeAccessPolicy(memberUser(['copilot']), authRequest(path))).toBe(false);
        expect(authorizeAccessPolicy(m2mUser(['read:challenges']), authRequest(path))).toBe(false);
    });

    it.each([LIST, DELETE_ONE])('allows an administrator and a scoped M2M client on %s', path => {
        expect(authorizeAccessPolicy(memberUser(['administrator']), authRequest(path))).toBe(true);
        expect(authorizeAccessPolicy(m2mUser(['challengesRAG:admin']), authRequest(path))).toBe(true);
    });

    it('does not match a path that merely starts with the same prefix', () => {
        // /challenges-export is a different (unregistered) route. It must not
        // inherit the rag-challenges policy — it is uncategorised and therefore
        // fails closed for everyone, including the callers rag-challenges admits.
        const path = authRequest('/v6/ai-api/rag/challenges-export');
        expect(authorizeAccessPolicy(memberUser(['copilot']), path)).toBe(false);
        expect(authorizeAccessPolicy(memberUser(['administrator']), path)).toBe(false);
        expect(authorizeAccessPolicy(m2mUser(['challengesRAG:admin']), path)).toBe(false);
    });

    it('is overridable by env like any other category', () => {
        process.env.ACCESS_POLICY_ROUTE_RAG_CHALLENGES_MODE = 'deny';
        _resetAccessPolicyCache();

        expect(authorizeAccessPolicy(memberUser(['administrator']), authRequest(LIST))).toBe(false);
    });
});

// ---------------------------------------------------------------------------
// System One (ADR 0009) — workflow + tool policies
// ---------------------------------------------------------------------------

describe('system-one policies (ADR 0009)', () => {
    const SYS1_POLICY = { mode: 'restricted', roles: ['administrator'], scopes: ['sys1:use'] };

    it('ships the workflow and the tool restricted, with no env vars set', () => {
        expect(resolveAccessPolicy('workflow', 'system-one')).toEqual(SYS1_POLICY);
        expect(resolveAccessPolicy('workflow', 'systemOneWorkflow')).toEqual(SYS1_POLICY);
        expect(resolveAccessPolicy('tool', 'system-one')).toEqual(SYS1_POLICY);
    });

    it.each([
        '/v6/ai/workflows/system-one/start-async',
        '/v6/ai/workflows/systemOneWorkflow/start-async',
        '/v6/ai/workflows/system-one/create-run',
        '/v6/ai/workflows/system-one/runs',
        '/v6/ai/workflows/system-one/runs/9f1c2e4a-7b3d',
        '/v6/ai/workflows/system-one',
    ])('gates %s by role / scope', (path) => {
        expect(authorizeAccessPolicy(memberUser(['copilot']), authRequest(path))).toBe(false);
        expect(authorizeAccessPolicy(m2mUser(['challengesRAG:admin']), authRequest(path))).toBe(false);
        expect(authorizeAccessPolicy(memberUser(['administrator']), authRequest(path))).toBe(true);
        expect(authorizeAccessPolicy(m2mUser(['sys1:use']), authRequest(path))).toBe(true);
    });
});

// ---------------------------------------------------------------------------
// Let's talk classification (ADR 0010) — M2M-only workflow + agent policies
// ---------------------------------------------------------------------------

describe("lets-talk policies (ADR 0010)", () => {
    const LETS_TALK_POLICY = { mode: 'restricted', scopes: ['ai:letstalk:classify'] };

    it('ships the workflow and the agent restricted to the scope, with no env vars set', () => {
        expect(resolveAccessPolicy('workflow', 'lets-talk-classification')).toEqual(LETS_TALK_POLICY);
        expect(resolveAccessPolicy('workflow', 'letsTalkClassificationWorkflow')).toEqual(LETS_TALK_POLICY);
        expect(resolveAccessPolicy('agent', 'lets-talk-classifier-agent')).toEqual(LETS_TALK_POLICY);
        expect(resolveAccessPolicy('agent', 'letsTalkClassifierAgent')).toEqual(LETS_TALK_POLICY);
    });

    it.each([
        '/v6/ai/workflows/lets-talk-classification/start-async',
        '/v6/ai/workflows/letsTalkClassificationWorkflow/start-async',
        '/v6/ai/workflows/lets-talk-classification/create-run',
        '/v6/ai/workflows/lets-talk-classification/runs/9f1c2e4a-7b3d',
        '/v6/ai/workflows/lets-talk-classification',
        '/v6/ai/agents/lets-talk-classifier-agent/generate',
        '/v6/ai/agents/letsTalkClassifierAgent/generate',
        '/v6/ai/agents/lets-talk-classifier-agent/stream',
        '/v6/ai-chat/lets-talk-classifier-agent',
    ])('allows only an M2M token with ai:letstalk:classify on %s', (path) => {
        expect(authorizeAccessPolicy(m2mUser(['ai:letstalk:classify']), authRequest(path))).toBe(true);
        expect(authorizeAccessPolicy(m2mUser(['ai:letstalk:read', 'sys1:use']), authRequest(path))).toBe(false);
        expect(authorizeAccessPolicy(m2mUser([]), authRequest(path))).toBe(false);
        // Scopes-only policy: every member is denied, administrator included.
        expect(authorizeAccessPolicy(memberUser(['administrator']), authRequest(path))).toBe(false);
        expect(authorizeAccessPolicy(memberUser(['Talent Manager']), authRequest(path))).toBe(false);
    });

    it('is overridable by the usual env keys', () => {
        process.env.ACCESS_POLICY_WORKFLOW_LETS_TALK_CLASSIFICATION_SCOPES = 'other:scope';
        process.env.ACCESS_POLICY_AGENT_LETS_TALK_CLASSIFIER_AGENT_SCOPES = 'other:scope';
        _resetAccessPolicyCache();

        expect(resolveAccessPolicy('workflow', 'letsTalkClassificationWorkflow')).toMatchObject({ scopes: ['other:scope'] });
        expect(resolveAccessPolicy('agent', 'letsTalkClassifierAgent')).toMatchObject({ scopes: ['other:scope'] });
    });
});

// ---------------------------------------------------------------------------
// C1 — tools are URL-addressable (POST /tools/:toolId/execute)
// ---------------------------------------------------------------------------

describe('tool paths (ADR 0009 C1)', () => {
    it.each([
        '/v6/ai/tools/system-one/execute',
        '/v6/ai/tools/search-members/execute',
        '/v6/ai/tools/search-members',
    ])('applies the tool policy to %s at the auth hook', (path) => {
        expect(authorizeAccessPolicy(memberUser(['copilot']), authRequest(path))).toBe(false);
        expect(authorizeAccessPolicy(memberUser(['administrator']), authRequest(path))).toBe(true);
    });

    it('decodes the tool id', () => {
        expect(
            authorizeAccessPolicy(memberUser(['copilot']), authRequest('/v6/ai/tools/system%2Done/execute')),
        ).toBe(false);
    });

    it('leaves public tools open but restricts the bare tool listing to administrators', () => {
        expect(
            authorizeAccessPolicy(memberUser([]), authRequest('/v6/ai/tools/search-challenges/execute')),
        ).toBe(true);
        expect(authorizeAccessPolicy(memberUser([]), authRequest('/v6/ai/tools'))).toBe(false);
        expect(authorizeAccessPolicy(memberUser(['administrator']), authRequest('/v6/ai/tools'))).toBe(true);
    });

    it('matches /agents/:agentId/tools/:toolId as an agent path first', () => {
        // The agent here is public; the tool's own guard (withAccessPolicy)
        // covers it inside execute.
        expect(
            authorizeAccessPolicy(
                memberUser(['copilot']),
                authRequest('/v6/ai/agents/skillsMatchingAgent/tools/system-one/execute'),
            ),
        ).toBe(true);
    });
});

// ---------------------------------------------------------------------------
// C2 — denials carry a 403 status; C3 — identity from the reserved key
// ---------------------------------------------------------------------------

describe('withAccessPolicy hardening (ADR 0009 C2, C3)', () => {
    const TOOL_ID = 'system-one';

    function fakeTool() {
        const execute = vi.fn(async () => ({ ok: true }));
        return { tool: withAccessPolicy({ id: TOOL_ID, execute } as any), execute };
    }

    function ctxWith(values: Record<string, unknown>) {
        return { requestContext: { get: (k: string) => values[k] } };
    }

    it('ToolAccessDeniedError carries status 403, so Mastra answers 403 instead of 500', async () => {
        const { tool } = fakeTool();
        const error = await tool.execute!({}, ctxWith({ user: memberUser([]) })).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ToolAccessDeniedError);
        expect(error).toMatchObject({ status: 403 });
    });

    it('denies a request-body `user` spoofed to administrator when the verified user is not (F4)', async () => {
        // Member token with no roles + body requestContext: { user: { roles: ['administrator'] } }:
        // the body lands in `user`; Mastra writes the verified claims to `mastra__user`.
        const { tool, execute } = fakeTool();
        await expect(
            tool.execute!(
                {},
                ctxWith({
                    user: memberUser(['administrator']),
                    [MASTRA_USER_CONTEXT_KEY]: memberUser([]),
                }),
            ),
        ).rejects.toBeInstanceOf(ToolAccessDeniedError);
        expect(execute).not.toHaveBeenCalled();
    });

    it('allows on the verified user even when `user` says otherwise', async () => {
        const { tool } = fakeTool();
        await expect(
            tool.execute!(
                {},
                ctxWith({ user: memberUser([]), [MASTRA_USER_CONTEXT_KEY]: m2mUser(['sys1:use']) }),
            ),
        ).resolves.toEqual({ ok: true });
    });

    it('falls back to `user` for in-process callers that only set it', async () => {
        const { tool } = fakeTool();
        await expect(
            tool.execute!({}, ctxWith({ user: memberUser(['administrator']) })),
        ).resolves.toEqual({ ok: true });
    });

    it('uses the same key Mastra\'s auth middleware writes (guards a Mastra upgrade)', () => {
        // @mastra/server isn't a direct dependency and doesn't export its
        // constants, so resolve it the way the build does: mastra -> deployer -> server.
        const fromMastra = createRequire(createRequire(import.meta.url).resolve('mastra/package.json'));
        const fromDeployer = createRequire(fromMastra.resolve('@mastra/deployer/package.json'));
        const serverRoot = dirname(fromDeployer.resolve('@mastra/server/package.json'));
        const constants = readFileSync(join(serverRoot, 'dist/server/constants.d.ts'), 'utf8');

        expect(constants).toContain(`MASTRA_USER_KEY = "${MASTRA_USER_CONTEXT_KEY}"`);
    });
});
