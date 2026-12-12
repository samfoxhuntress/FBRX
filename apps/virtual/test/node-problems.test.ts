import { describe, expect, it } from 'vitest';
import { nodeProblem, nodeProblemAlert, nodeProblemWords } from '../src/node-problems';

describe('What went wrong with an AI Node’s AI provider', () => {
  it('knows the providers’ own words for no credit, a refused key, and out of reach', () => {
    expect(nodeProblem('Credit balance is too low')).toBe('credit');
    expect(nodeProblem('400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}')).toBe('credit');
    expect(nodeProblem('429 You exceeded your current quota, please check your plan and billing details. (insufficient_quota)')).toBe('credit');
    expect(nodeProblem('RESOURCE_EXHAUSTED: Quota exceeded for quota metric')).toBe('credit');
    expect(nodeProblem('401 {"error":{"message":"Incorrect API key provided"}}')).toBe('key');
    expect(nodeProblem('Invalid API key · Please run /login')).toBe('key');
    expect(nodeProblem('Not logged in')).toBe('key');
    expect(nodeProblem('fetch failed: getaddrinfo ENOTFOUND api.anthropic.com')).toBe('unreachable');
    expect(nodeProblem('529 Overloaded')).toBe('unreachable');
    expect(nodeProblem('The model wrote nothing')).toBeNull();
    expect(nodeProblem(null)).toBeNull();
  });

  it('tells the agent’s people plainly, and the administrators with the provider’s words', () => {
    expect(nodeProblemWords('credit', 'Coder')).toBe("Coder's AI provider has run out of credit. Your administrator has been told.");
    expect(nodeProblemWords('unreachable', 'Coder')).toBe('Coder cannot reach its AI provider right now. Try again in a little while.');
    expect(nodeProblemAlert('credit', 'Coder', 'Your credit balance is too low')).toEqual({ title: "Coder's AI provider has run out of credit", detail: 'Add credit or raise the spending limit with the provider. It said: Your credit balance is too low' });
  });
});
