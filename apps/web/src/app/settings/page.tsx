'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type SubmitEvent } from 'react';
import type { CanonicalAllergen, DietType, ProfileResponse, TokenMetadata } from '@/lib/contracts';
import { readApiError } from '@/lib/client-api';
import { ALLERGENS, ALLERGEN_LABELS, CITIES, DIETS, DIET_LABELS } from '@/lib/ui-labels';

export default function SettingsPage() {
  const router = useRouter();
  const [csrfToken, setCsrfToken] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<'profile' | 'developer'>('profile');
  const [city, setCity] = useState<(typeof CITIES)[number]>('Bengaluru');
  const [address, setAddress] = useState('');
  const [diet, setDiet] = useState<DietType>('veg');
  const [allergens, setAllergens] = useState<CanonicalAllergen[]>([]);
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

    let parsedBudget: number | null = null;
    if (budget.trim()) {
      const raw = Number(budget);
      if (!Number.isFinite(raw) || raw < 50) {
        setError('Default budget must be at least ₹50.');
        return;
      }
      parsedBudget = Math.round(raw);
    }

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
        defaultBudgetRupees: parsedBudget,
      }),
    });
    if (!res.ok) {
      setError(await readApiError(res, 'Failed to update profile'));
      return;
    }
    setNotice('Preferences saved.');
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
    const revokedIso = new Date().toISOString();
    setTokens((prev) => prev.map((t) => (t.id === id ? { ...t, revokedAt: revokedIso } : t)));
  }

  async function handleLogout() {
    await fetch('/api/bff/auth/logout', {
      method: 'POST',
      headers: { 'x-csrf-token': csrfToken },
    });
    router.push('/login');
  }

  if (loading) {
    return (
      <main className="mx-auto max-w-3xl space-y-4 px-4 py-8">
        <div className="h-10 w-60 animate-pulse rounded-xl bg-stone-200" />
        <div className="h-64 animate-pulse rounded-2xl border border-stone-200 bg-white" />
      </main>
    );
  }

  const backendOrigin = process.env.NEXT_PUBLIC_BACKEND_ORIGIN ?? 'http://localhost:10000';

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-5 px-4 py-7">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-stone-900">
            Profile &amp; Preferences
          </h1>
          <p className="text-sm text-stone-600">
            Update your delivery location, dietary safeguards, or external assistant tokens.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/"
            className="rounded-xl border border-stone-300 bg-white px-4 py-2 text-xs font-bold text-stone-800 hover:bg-stone-50"
          >
            ← Back to Ordering
          </Link>
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-semibold text-stone-600 hover:bg-stone-100"
          >
            Sign out
          </button>
        </div>
      </div>

      <div className="flex gap-2 border-b border-stone-200">
        <button
          type="button"
          onClick={() => setActiveTab('profile')}
          className={`border-b-2 px-3 py-2 text-xs font-bold transition ${
            activeTab === 'profile'
              ? 'border-[#EA4C14] text-[#EA4C14]'
              : 'border-transparent text-stone-500 hover:text-stone-800'
          }`}
        >
          Food &amp; Safety Profile
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('developer')}
          className={`border-b-2 px-3 py-2 text-xs font-bold transition ${
            activeTab === 'developer'
              ? 'border-[#EA4C14] text-[#EA4C14]'
              : 'border-transparent text-stone-500 hover:text-stone-800'
          }`}
        >
          Developer &amp; MCP Access
        </button>
      </div>

      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-[#E6F7EC] px-4 py-2.5 text-xs font-semibold text-[#0F6B46]">
          {notice}
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-semibold text-red-700">
          {error}
        </div>
      )}

      {activeTab === 'profile' ? (
        <section className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm">
          <h2 className="text-base font-bold text-stone-900">Dietary &amp; Delivery Profile</h2>
          <form onSubmit={(e) => void saveProfile(e)} className="mt-4 flex flex-col gap-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-xs font-semibold text-stone-700">
                City
                <select
                  value={city}
                  onChange={(e) => {
                    setCity(e.target.value as (typeof CITIES)[number]);
                  }}
                  className="rounded-xl border border-stone-300 bg-[#FAFAF8] px-3 py-2 text-sm focus:border-[#EA4C14] focus:bg-white focus:outline-none"
                >
                  {CITIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-xs font-semibold text-stone-700">
                Diet preference
                <select
                  value={diet}
                  onChange={(e) => {
                    setDiet(e.target.value as DietType);
                  }}
                  className="rounded-xl border border-stone-300 bg-[#FAFAF8] px-3 py-2 text-sm focus:border-[#EA4C14] focus:bg-white focus:outline-none"
                >
                  {DIETS.map((d) => (
                    <option key={d} value={d}>
                      {DIET_LABELS[d]}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="flex flex-col gap-1 text-xs font-semibold text-stone-700">
              Delivery address
              <input
                type="text"
                required
                minLength={3}
                value={address}
                onChange={(e) => {
                  setAddress(e.target.value);
                }}
                className="rounded-xl border border-stone-300 bg-[#FAFAF8] px-3 py-2 text-sm focus:border-[#EA4C14] focus:bg-white focus:outline-none"
              />
            </label>

            <div className="flex flex-col gap-1.5 text-xs font-semibold text-stone-700">
              <span>Allergens to avoid</span>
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
                      className={`rounded-full border px-3 py-1 text-xs font-semibold transition ${
                        active
                          ? 'border-[#EA4C14] bg-[#EA4C14] text-white'
                          : 'border-stone-300 bg-white text-stone-700 hover:border-[#EA4C14]'
                      }`}
                    >
                      {ALLERGEN_LABELS[item]}
                    </button>
                  );
                })}
              </div>
            </div>

            <label className="flex flex-col gap-1 text-xs font-semibold text-stone-700">
              Default budget (₹)
              <input
                type="number"
                min={50}
                value={budget}
                onChange={(e) => {
                  setBudget(e.target.value);
                }}
                className="max-w-xs rounded-xl border border-stone-300 bg-[#FAFAF8] px-3 py-2 text-sm focus:border-[#EA4C14] focus:bg-white focus:outline-none"
              />
            </label>

            <div>
              <button
                type="submit"
                className="rounded-xl bg-[#EA4C14] px-5 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-[#D13F0C]"
              >
                Save Preferences
              </button>
            </div>
          </form>
        </section>
      ) : (
        <section className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm">
          <h2 className="text-base font-bold text-stone-900">External MCP Bearer Tokens</h2>
          <p className="mt-1 text-xs text-stone-600">
            Connect Claude Desktop, Cursor, or MCP Inspector to{' '}
            <code className="rounded bg-stone-100 px-1.5 py-0.5 text-[11px]">
              {backendOrigin}/mcp
            </code>
            . Plaintext tokens are shown only once on creation.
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
              className="flex-1 rounded-xl border border-stone-300 bg-[#FAFAF8] px-3 py-2 text-sm focus:border-[#EA4C14] focus:bg-white focus:outline-none"
            />
            <button
              type="submit"
              className="rounded-xl bg-stone-900 px-4 py-2 text-xs font-bold text-white hover:bg-stone-800"
            >
              Generate Token
            </button>
          </form>

          {newPlaintextToken && (
            <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4">
              <p className="text-xs font-bold uppercase tracking-wide text-amber-900">
                Copy your new MCP token now — it will not be shown again
              </p>
              <code className="mt-2 block break-all rounded-lg bg-white p-2.5 text-xs text-stone-900">
                {newPlaintextToken}
              </code>
            </div>
          )}

          <ul className="mt-4 divide-y divide-stone-200">
            {tokens.map((tok) => (
              <li key={tok.id} className="flex items-center justify-between py-3 text-sm">
                <div>
                  <p className="font-semibold text-stone-900">{tok.name}</p>
                  <p className="text-xs text-stone-500">
                    Expires {new Date(tok.expiresAt).toLocaleDateString()}
                    {tok.revokedAt ? ' · Revoked' : ''}
                  </p>
                </div>
                {!tok.revokedAt && (
                  <button
                    type="button"
                    onClick={() => void revokeToken(tok.id)}
                    className="rounded-lg border border-red-200 px-3 py-1 text-xs font-semibold text-red-700 hover:bg-red-50"
                  >
                    Revoke
                  </button>
                )}
              </li>
            ))}
            {tokens.length === 0 && (
              <li className="py-3 text-xs text-stone-500">No external MCP tokens created yet.</li>
            )}
          </ul>
        </section>
      )}
    </main>
  );
}
