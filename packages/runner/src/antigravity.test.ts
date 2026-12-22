import { describe, expect, it } from 'vitest';
import { parseAntigravityStatus } from './accounts.js';
import { defaultCommand } from './adapters/command.js';
import { antigravityInput, noPushEnv, parseAntigravityUsage } from './antigravity.js';
import { detectLimit, parseStream } from './stream.js';

const line = (event: object) => `${JSON.stringify(event)}\n`;
const step = (fields: object) => line({ event: 'step_update', step_update: { conversation_id: '4d6b57b1-f98c-4f85-8185-fa70e3db46b9', ...fields } });

describe('antigravity', () => {
  it('sends the prompt on stdin as one JSON line and ends the command with an empty prompt', () => {
    expect(antigravityInput('a\nb').split('\n')).toHaveLength(2);
    expect(JSON.parse(antigravityInput('a\nb'))).toEqual({ event: 'user', message: { role: 'user', content: 'a\nb' } });
    const command = defaultCommand('antigravity', 'claude-opus-5-5', null);
    expect(command[0]).toBe('agy');
    expect(command.at(-1)).toBe('-p=');
    expect(command).not.toContain('--model');
  });

  it('gives the agent’s git a push address that goes nowhere, keeping config already passed in', () => {
    expect(noPushEnv({ GIT_CONFIG_COUNT: '1' })).toMatchObject({ GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_1: 'remote.origin.pushurl' });
  });

  it('joins a reply split between two reads, and shows tools without their output', () => {
    const partial: Record<string, string> = {};
    const first = parseStream(step({ step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'hel' }), '/w', partial);
    expect(first.messages).toEqual([]);
    expect(first.sessionId).toBe('4d6b57b1-f98c-4f85-8185-fa70e3db46b9');
    const second = parseStream(
      step({ step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'lo\n' })
      + step({ step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'write_file', tool_info: { parameters: { Path: '/w/a.txt' } } })
      + step({ step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'write_file', tool_info: { parameters: { Path: '/w/a.txt' } } })
      + line({ event: 'result', result: { status: 'SUCCESS', response: 'hello\n' } }), '/w', partial);
    expect(second.messages).toEqual([{ role: 'agent', text: 'hello' }, { role: 'activity', text: 'write_file a.txt' }]);
    expect(second.result).toEqual({ ok: true, text: 'hello' });
    expect(partial).toEqual({});
  });

  it('reads a failed turn and a spent quota', () => {
    const { result } = parseStream(line({ event: 'result', result: { status: 'ERROR', response: '', error: 'RESOURCE_EXHAUSTED: quota exceeded' } }));
    expect(result?.ok).toBe(false);
    expect(detectLimit(result!.text, 0)).not.toBeNull();
  });

  it('reads the Gemini limits, and takes their absence as signed out', () => {
    const output = 'Gemini Models\tWeekly Limit Remaining\t85%\t2026-12-21T05:55:48Z\nGemini Models\tFive Hour Limit Remaining\t100%\t1970-01-01T00:00:00Z\nClaude and GPT models\tWeekly Limit Remaining\t40%\t2026-12-21T05:55:48Z\n';
    expect(parseAntigravityUsage(output)).toEqual({ week: { percent: 15, resetsAt: Date.parse('2026-12-21T05:55:48Z') }, fiveHour: { percent: 0, resetsAt: null } });
    expect(parseAntigravityStatus(output)?.method).toBe('subscription');
    expect(parseAntigravityStatus('Sign in to continue')).toBeNull();
  });
});
