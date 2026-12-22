import { describe, expect, it } from 'vitest';
import { parseServerEnv, parseWebEnv } from '../env.js';

describe('env parsing', () => {
  it('parses valid server env with defaults', () => {
    const env = parseServerEnv({
      DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/twiggy_genie',
      SESSION_SECRET: '0123456789abcdef',
      MCP_INTERNAL_TOKEN_SECRET: '0123456789abcdef',
      CSRF_SECRET: '0123456789abcdef',
    });

    expect(env.PORT).toBe(10000);
    expect(env.ENFORCE_OPEN_HOURS).toBe(false);
    expect(env.ETA_ROAD_FACTOR).toBe(1.3);
    expect(env.ETA_SPEED_KMH).toBe(20);
  });

  it('rejects missing DATABASE_URL and short secrets', () => {
    expect(() =>
      parseServerEnv({
        DATABASE_URL: '',
        SESSION_SECRET: 'short',
        MCP_INTERNAL_TOKEN_SECRET: '0123456789abcdef',
        CSRF_SECRET: '0123456789abcdef',
      }),
    ).toThrow();
  });

  it('parses valid web env with Gemini default', () => {
    const env = parseWebEnv({
      MCP_INTERNAL_TOKEN_SECRET: '0123456789abcdef',
      GOOGLE_GENERATIVE_AI_API_KEY: 'test-key',
    });

    expect(env.GEMINI_MODEL).toBe('gemini-3.5-flash-lite');
    expect(env.BACKEND_ORIGIN).toBe('http://localhost:10000');
  });
});
