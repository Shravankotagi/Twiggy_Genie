'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type SubmitEvent } from 'react';
import type { ProfileResponse, TokenMetadata } from '@twiggy/contracts';
import { readApiError } from '@/lib/client-api';

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'] as const;
const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
const ALLERGENS = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'] as const;

export default function SettingsPage() {
  const router = useRouter();
  const [csrfToken, setCsrfToken] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [city, setCity] = useState<(typeof CITIES)[number]>('Bengaluru');
  const [address, setAddress] = useState('');
  const [diet, setDiet] = useState<(typeof DIETS)[number]>('veg');
  const [allergens, setAllergens] = useState<string[]>([]);
  const [budget, setBudget] = useState('');
  const [tokens, setTokens] = useState<TokenMetadata[]>([]);
  const [tokenName, setTokenName] = useState('claude-desktop');
  const [newPlaintextToken, setNewPlaintextToken] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function load() {
      const meRes = await fetch('/api/bff/auth/me');
      if (!meRes.ok) {
        router.push('/login');
        return;
      }
      const me = (await meRes.json()) as { csrfToken: string | null };
      setCsrfToken(me.csrfToken ?? '');

      const [profRes, tokRes] = await Promise.all([
        fetch('/api/bff/profile'),
        fetch('/api/bff/tokens'),
      ]);
      if (profRes.ok) {
        const prof = (await profRes.json()) as ProfileResponse;
        setCity(prof.city);
        setAddress(prof.address);
        setDiet(prof.diet);
        setAllergens(prof.allergens);
        setBudget(
          prof.defaultBudgetPaise !== null ? String(Math.round(prof.defaultBudgetPaise / 100)) : '',
        );
      }
      if (tokRes.ok) {
        const tokData = (await tokRes.json()) as { tokens: TokenMetadata[] };
        setTokens(tokData.tokens);
      }
      setLoading(false);
    }
    void load();
  }, [router]);

  async function saveProfile(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const res = await fetch('/api/bff/profile', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'x-csrf-token': csrfToken,
      },
      body: JSON.stringify({
        city,
        address,
        diet,
        allergens,
        defaultBudgetRupees: budget.trim() ? Math.round(Number(budget)) : null,
      }),
    });
    if (!res.ok) {
      setError(await readApiError(res, 'Failed to update profile'));
      return;
    }
    setNotice('Profile saved.');
  }

  async function createToken(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setNewPlaintextToken(null);
    const res = await fetch('/api/bff/tokens', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-csrf-token': csrfToken,
      },
      body: JSON.stringify({ name: tokenName, expiresInDays: 30 }),
    });
    if (!res.ok) {
      setError(await readApiError(res, 'Failed to create token'));
      return;
    }
    const created = (await res.json()) as { token: string; metadata: TokenMetadata };
    setNewPlaintextToken(created.token);
    setTokens((prev) => [created.metadata, ...prev]);
  }

  async function revokeToken(id: string) {
    setError(null);
    const res = await fetch(`/api/bff/tokens/${id}`, {
      method: 'DELETE',
      headers: { 'x-csrf-token': csrfToken },
    });
    if (!res.ok) {
      setError(await readApiError(res, 'Failed to revoke token'));
      return;
    }
    const data = (await res.json()) as { token: TokenMetadata };
    setTokens((prev) => prev.map((t) => (t.id === id ? data.token : t)));
  }

  if (loading) {
    return (
      <main className="mx-auto max-w-3xl p-8 text-sm text-neutral-600">Loading settings…</main>
    );
  }

  const backendOrigin = process.env.NEXT_PUBLIC_BACKEND_ORIGIN ?? 'http://localhost:10000';

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-8">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-neutral-900">Profile & MCP Tokens</h1>
          <p className="text-sm text-neutral-600">
            Manage safety preferences and personal bearer tokens for Claude / Cursor / Inspector.
          </p>
        </div>
        <Link
          href="/"
          className="rounded-lg border border-neutral-300 bg-white px-4 py-2 text-sm font-medium text-neutral-800 hover:bg-neutral-50"
        >
          Back to Genie
        </Link>
      </div>

      {notice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">
          {notice}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">
          {error}
        </div>
      )}

      <section className="rounded-2xl border border-neutral-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-neutral-900">Dietary & Delivery Profile</h2>
        <form onSubmit={(e) => void saveProfile(e)} className="mt-4 flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm font-medium text-neutral-700">
              City
              <select
                value={city}
                onChange={(e) => {
                  setCity(e.target.value as (typeof CITIES)[number]);
                }}
                className="rounded-lg border border-neutral-300 px-3 py-2 text-sm"
              >
                {CITIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm font-medium text-neutral-700">
              Diet
              <select
                value={diet}
                onChange={(e) => {
                  setDiet(e.target.value as (typeof DIETS)[number]);
                }}
                className="rounded-lg border border-neutral-300 px-3 py-2 text-sm"
              >
                {DIETS.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="flex flex-col gap-1 text-sm font-medium text-neutral-700">
            Delivery address
            <input
              type="text"
              required
              minLength={3}
              value={address}
              onChange={(e) => {
                setAddress(e.target.value);
              }}
              className="rounded-lg border border-neutral-300 px-3 py-2 text-sm"
            />
          </label>

          <div className="flex flex-wrap gap-2">
            {ALLERGENS.map((item) => {
              const active = allergens.includes(item);
              return (
                <button
                  key={item}
                  type="button"
                  onClick={() => {
                    setAllergens((prev) =>
                      prev.includes(item) ? prev.filter((x) => x !== item) : [...prev, item],
                    );
                  }}
                  className={`rounded-full border px-3 py-1 text-xs font-medium ${
                    active
                      ? 'border-orange-600 bg-orange-600 text-white'
                      : 'border-neutral-300 text-neutral-700'
                  }`}
                >
                  {item}
                </button>
              );
            })}
          </div>

          <label className="flex flex-col gap-1 text-sm font-medium text-neutral-700">
            Default budget (₹)
            <input
              type="number"
              min={50}
              value={budget}
              onChange={(e) => {
                setBudget(e.target.value);
              }}
              className="max-w-xs rounded-lg border border-neutral-300 px-3 py-2 text-sm"
            />
          </label>

          <div>
            <button
              type="submit"
              className="rounded-lg bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700"
            >
              Save Profile
            </button>
          </div>
        </form>
      </section>

      <section className="rounded-2xl border border-neutral-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-neutral-900">External MCP Bearer Tokens</h2>
        <p className="mt-1 text-sm text-neutral-600">
          Connect Claude Desktop, Cursor, or MCP Inspector to{' '}
          <code className="rounded bg-neutral-100 px-1.5 py-0.5 text-xs">{backendOrigin}/mcp</code>.
          Plaintext tokens are shown only once on creation.
        </p>

        <form onSubmit={(e) => void createToken(e)} className="mt-4 flex gap-3">
          <input
            type="text"
            required
            value={tokenName}
            onChange={(e) => {
              setTokenName(e.target.value);
            }}
            placeholder="Token label (e.g. cursor)"
            className="flex-1 rounded-lg border border-neutral-300 px-3 py-2 text-sm"
          />
          <button
            type="submit"
            className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-semibold text-white hover:bg-neutral-800"
          >
            Generate Token
          </button>
        </form>

        {newPlaintextToken && (
          <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-amber-900">
              Copy your new MCP token now — it will not be shown again
            </p>
            <code className="mt-2 block break-all rounded bg-white p-2 text-xs text-neutral-900">
              {newPlaintextToken}
            </code>
          </div>
        )}

        <ul className="mt-4 divide-y divide-neutral-200">
          {tokens.map((tok) => (
            <li key={tok.id} className="flex items-center justify-between py-3 text-sm">
              <div>
                <p className="font-medium text-neutral-900">{tok.name}</p>
                <p className="text-xs text-neutral-500">
                  Expires {new Date(tok.expiresAt).toLocaleDateString()}
                  {tok.revokedAt ? ' · Revoked' : ''}
                </p>
              </div>
              {!tok.revokedAt && (
                <button
                  type="button"
                  onClick={() => void revokeToken(tok.id)}
                  className="rounded-md border border-red-200 px-3 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                >
                  Revoke
                </button>
              )}
            </li>
          ))}
          {tokens.length === 0 && (
            <li className="py-3 text-sm text-neutral-500">No external MCP tokens created yet.</li>
          )}
        </ul>
      </section>
    </main>
  );
}
