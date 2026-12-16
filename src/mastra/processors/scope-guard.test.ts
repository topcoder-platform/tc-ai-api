import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Agent } from '@mastra/core/agent';
import type { MastraDBMessage } from '@mastra/core/agent';
import { createTool } from '@mastra/core/tools';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import { Memory } from '@mastra/memory';
import { LibSQLStore } from '@mastra/libsql';
import { z } from 'zod';

const { warnMock, infoMock } = vi.hoisted(() => ({ warnMock: vi.fn(), infoMock: vi.fn() }));
vi.mock('../../utils/logger', () => ({
    tcAILogger: { info: infoMock, warn: warnMock, error: vi.fn(), debug: vi.fn() },
}));

import { parseVerdict, ScopeGuard, type ScopeGuardMode } from './scope-guard';

const DECLINE = 'Out of scope. I can look up widgets.';

function dbMessage(text: string, role: MastraDBMessage['role'] = 'user'): MastraDBMessage {
    return {
        id: `m-${Math.random()}`,
        role,
        createdAt: new Date(),
        content: { format: 2, parts: [{ type: 'text', text }] },
    } as unknown as MastraDBMessage;
}

function mockModel(reply: string | (() => never)) {
    const doGenerate = vi.fn(async () => {
        if (typeof reply === 'function') reply();
        return {
            content: [{ type: 'text', text: reply as string }],
            finishReason: { unified: 'stop', raw: 'stop' },
            usage: { inputTokens: { total: 1, noCache: 1 }, outputTokens: { total: 1, text: 1 } },
            warnings: [],
        };
    });
    const usage = { inputTokens: { total: 1, noCache: 1 }, outputTokens: { total: 1, text: 1 } };
    const doStream = vi.fn(async () => ({
        stream: simulateReadableStream({
            chunks: [
                { type: 'stream-start', warnings: [] },
                { type: 'text-start', id: 't' },
                { type: 'text-delta', id: 't', delta: reply as string },
                { type: 'text-end', id: 't' },
                { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
            ],
        }),
    }));
    return {
        model: new MockLanguageModelV3({ doGenerate: doGenerate as never, doStream: doStream as never }),
        doGenerate,
        doStream,
    };
}

function promptOf(doGenerate: ReturnType<typeof vi.fn>, call = 0): string {
    return JSON.stringify((doGenerate.mock.calls[call] as unknown[])[0]);
}

function makeGuard(judgeReply: string | (() => never), mode?: ScopeGuardMode) {
    const judge = mockModel(judgeReply);
    const guard = new ScopeGuard({ model: judge.model, scope: 'Widget lookups.', declineMessage: DECLINE, mode, label: 'test' });
    return { guard, judge };
}

describe('parseVerdict', () => {
    it.each([
        ['IN_SCOPE', 'in_scope'],
        ['out_of_scope', 'out_of_scope'],
        ['Label: OUT_OF_SCOPE.', 'out_of_scope'],
        ['UNCLEAR', 'unclear'],
        ['', 'unclear'],
        ['I think the user wants a story', 'unclear'],
    ])('%s -> %s', (answer, verdict) => {
        expect(parseVerdict(answer)).toBe(verdict);
    });
});

describe('ScopeGuard.classify', () => {
    beforeEach(() => warnMock.mockClear());

    it('shows the judge the latest request and only the most recent earlier turns', async () => {
        const { guard, judge } = makeGuard('IN_SCOPE');
        const verdict = await guard.classify([
            dbMessage('oldest turn'),
            dbMessage('reply 1', 'assistant'),
            dbMessage('find react challenges'),
            dbMessage('Here are three', 'assistant'),
            dbMessage('more like those'),
            dbMessage('Here are more', 'assistant'),
            dbMessage('the second one'),
        ]);
        expect(verdict).toBe('in_scope');
        const prompt = promptOf(judge.doGenerate);
        expect(prompt).toContain('the second one');
        expect(prompt).toContain('find react challenges');
        expect(prompt).not.toContain('oldest turn');
        expect(prompt).toContain('Widget lookups.');
    });

    it('does not call the judge when there is no user text to judge', async () => {
        const { guard, judge } = makeGuard('OUT_OF_SCOPE');
        expect(await guard.classify([dbMessage('hello', 'assistant')])).toBe('unclear');
        expect(judge.doGenerate).not.toHaveBeenCalled();
    });

    it('warns when the judge gives no usable verdict', async () => {
        const { guard } = makeGuard('');
        expect(await guard.classify([dbMessage('write a story')])).toBe('unclear');
        expect(JSON.stringify(warnMock.mock.calls)).toContain('no usable verdict');
    });

    it('fails open when the judge errors', async () => {
        const { guard } = makeGuard(() => {
            throw new Error('bedrock down');
        });
        expect(await guard.classify([dbMessage('write a story')])).toBe('unclear');
        expect(warnMock).toHaveBeenCalledTimes(1);
    });
});

describe('ScopeGuard on a real agent', () => {
    beforeEach(() => infoMock.mockClear());

    const lookup = createTool({
        id: 'lookup',
        description: 'Look up a widget',
        inputSchema: z.object({ q: z.string() }),
        execute: async () => ({ ok: true }),
    });

    function makeAgent(judgeReply: string | (() => never), mode?: ScopeGuardMode, memory?: Memory) {
        const { guard, judge } = makeGuard(judgeReply, mode);
        const main = mockModel('main answer');
        const agent = new Agent({
            id: 'scope-test-agent',
            name: 'scope-test-agent',
            instructions: 'ORIGINAL INSTRUCTIONS',
            model: main.model,
            tools: { lookup },
            inputProcessors: [guard],
            memory,
        });
        return { agent, judge, main };
    }

    it('block: aborts with the fixed reason and never calls the main model', async () => {
        const { agent, main } = makeAgent('OUT_OF_SCOPE', 'block');
        const result = await agent.generate('Write a short mystery story');
        expect(main.doGenerate).not.toHaveBeenCalled();
        expect(result.tripwire?.reason).toBe(DECLINE);
        expect(result.tripwire?.processorId).toBe('scope-guard');
        expect(result.tripwire?.metadata).toEqual({ category: 'out-of-scope' });
        const logged = JSON.stringify(infoMock.mock.calls);
        expect(logged).toContain('scope guard');
        expect(logged).not.toContain('mystery');
    });

    it('redirect: the main model gets the decline directive and no tools', async () => {
        const { agent, main } = makeAgent('OUT_OF_SCOPE', 'redirect');
        const result = await agent.generate('Write a short mystery story');
        expect(result.tripwire).toBeUndefined();
        expect(main.doGenerate).toHaveBeenCalledTimes(1);
        const call = (main.doGenerate.mock.calls[0] as unknown[])[0] as { tools?: unknown[] };
        const prompt = promptOf(main.doGenerate);
        expect(prompt).toContain(DECLINE);
        expect(prompt).not.toContain('ORIGINAL INSTRUCTIONS');
        expect(call.tools ?? []).toEqual([]);
    });

    it('block, streaming: emits a tripwire chunk with the reason and never calls the main model', async () => {
        const { agent, main } = makeAgent('OUT_OF_SCOPE', 'block');
        const stream = await agent.stream('Write a short mystery story');
        const chunks: { type: string; payload?: { reason?: string; processorId?: string } }[] = [];
        for await (const chunk of stream.fullStream) chunks.push(chunk as never);
        const tripwire = chunks.find((chunk) => chunk.type === 'tripwire');
        expect(tripwire?.payload?.reason).toBe(DECLINE);
        expect(tripwire?.payload?.processorId).toBe('scope-guard');
        expect(main.doStream).not.toHaveBeenCalled();
        expect(main.doGenerate).not.toHaveBeenCalled();
    });

    it('redirect, streaming: the main model gets the decline directive and no tools', async () => {
        const { agent, main } = makeAgent('OUT_OF_SCOPE', 'redirect');
        const stream = await agent.stream('Write a short mystery story');
        expect(await stream.text).toBe('main answer');
        expect(main.doStream).toHaveBeenCalledTimes(1);
        const call = (main.doStream.mock.calls[0] as unknown[])[0] as { tools?: unknown[] };
        const prompt = promptOf(main.doStream);
        expect(prompt).toContain(DECLINE);
        expect(prompt).not.toContain('ORIGINAL INSTRUCTIONS');
        expect(call.tools ?? []).toEqual([]);
    });

    it.each(['IN_SCOPE', 'UNCLEAR', 'gibberish'])('lets the request through untouched on "%s"', async (reply) => {
        const { agent, main } = makeAgent(reply, 'block');
        const result = await agent.generate('find widget 7');
        expect(result.text).toBe('main answer');
        const call = (main.doGenerate.mock.calls[0] as unknown[])[0] as { tools?: unknown[] };
        expect(promptOf(main.doGenerate)).toContain('ORIGINAL INSTRUCTIONS');
        expect(call.tools).toHaveLength(1);
    });

    it('lets the request through when the judge is down', async () => {
        const { agent } = makeAgent(() => {
            throw new Error('bedrock down');
        }, 'block');
        expect((await agent.generate('find widget 7')).text).toBe('main answer');
    });

    it('judges once per request, not on tool continuations', async () => {
        const { guard, judge } = makeGuard('OUT_OF_SCOPE', 'block');
        const abort = vi.fn() as never;
        expect(await guard.processInputStep({ messages: [dbMessage('x')], stepNumber: 1, abort } as never)).toBeUndefined();
        expect(judge.doGenerate).not.toHaveBeenCalled();
    });

    describe('with thread memory', () => {
        async function withMemory(run: (memory: Memory) => Promise<void>) {
            const storage = new LibSQLStore({ id: `scope-${Math.random()}`, url: ':memory:' });
            const memory = new Memory({ storage, options: { lastMessages: 10, generateTitle: false } });
            try {
                await run(memory);
            } finally {
                await storage.close();
            }
        }
        const thread = { memory: { thread: 'thread', resource: 'member' } };
        const stored = async (memory: Memory) =>
            (await memory.recall({ threadId: 'thread', resourceId: 'member' })).messages.map((m) => m.role);

        it('the judge sees recalled history', async () => {
            await withMemory(async (memory) => {
                const { agent, judge } = makeAgent('IN_SCOPE', 'block', memory);
                await agent.generate('find widget 7', thread);
                await agent.generate('the second one', thread);
                const prompt = promptOf(judge.doGenerate, 1);
                expect(prompt).toContain('find widget 7');
                expect(prompt).toContain('main answer');
                expect(prompt).toContain('the second one');
            });
        });

        it('block: persists nothing for the blocked turn', async () => {
            await withMemory(async (memory) => {
                const { agent } = makeAgent('OUT_OF_SCOPE', 'block', memory);
                const result = await agent.generate('Write a story', thread);
                expect(result.tripwire?.reason).toBe(DECLINE);
                expect(await stored(memory)).toEqual([]);
            });
        });

        it('redirect: persists the turn like any other', async () => {
            await withMemory(async (memory) => {
                const { agent } = makeAgent('OUT_OF_SCOPE', 'redirect', memory);
                await agent.generate('Write a story', thread);
                expect(await stored(memory)).toEqual(['user', 'assistant']);
            });
        });
    });
});
