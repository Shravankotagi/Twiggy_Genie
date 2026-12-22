import { describe, expect, it } from 'vitest';
import { buildAllowedOriginHostnames, isOriginAllowed } from '../auth.js';

describe('/mcp Origin validation', () => {
  it('allows missing Origin and configured origins, and blocks untrusted origins', () => {
    const allowed = buildAllowedOriginHostnames('https://twiggy-genie.vercel.app');

    expect(isOriginAllowed(undefined, allowed)).toBe(true);
    expect(isOriginAllowed('http://localhost:3000', allowed)).toBe(true);
    expect(isOriginAllowed('https://twiggy-genie.vercel.app', allowed)).toBe(true);
    expect(isOriginAllowed('https://evil.attacker.example', allowed)).toBe(false);
    expect(isOriginAllowed('not-a-valid-url', allowed)).toBe(false);
  });
});
