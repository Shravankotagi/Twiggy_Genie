'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type SubmitEvent } from 'react';
import { readApiError } from '@/lib/client-api';

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'] as const;
const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
const ALLERGENS = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'] as const;

export default function SignupPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [city, setCity] = useState<(typeof CITIES)[number]>('Bengaluru');
  const [address, setAddress] = useState('');
  const [diet, setDiet] = useState<(typeof DIETS)[number]>('veg');
  const [allergens, setAllergens] = useState<string[]>([]);
  const [budget, setBudget] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  function toggleAllergen(item: string) {
    setAllergens((prev) =>
      prev.includes(item) ? prev.filter((x) => x !== item) : [...prev, item],
    );
  }

  async function handleSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const payload: Record<string, unknown> = {
        email,
        password,
        city,
        diet,
        allergens,
      };
      if (address.trim().length >= 3) {
        payload.address = address.trim();
      }
      if (budget.trim()) {
        const parsedBudget = Number(budget);
        if (!Number.isFinite(parsedBudget) || parsedBudget <= 0) {
          setError('Default budget must be a positive number in rupees.');
          setSubmitting(false);
          return;
        }
        payload.defaultBudgetRupees = Math.round(parsedBudget);
      }

      const res = await fetch('/api/bff/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        setError(await readApiError(res, 'Signup failed'));
        return;
      }
      router.push('/');
      router.refresh();
    } catch {
      setError('Network error while signing up');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center px-6 py-10">
      <div className="rounded-2xl border border-neutral-200 bg-white p-8 shadow-sm">
        <span className="inline-block rounded-full bg-orange-100 px-3 py-1 text-xs font-semibold text-orange-700">
          Twiggy Genie
        </span>
        <h1 className="mt-3 text-2xl font-bold text-neutral-900">Create your food profile</h1>
        <p className="mt-1 text-sm text-neutral-600">
          Dietary and allergen rules are enforced in domain code on every tool call.
        </p>

        {error && (
          <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm font-medium text-neutral-700">
              Email
              <input
                type="email"
                required
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                }}
                className="rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-orange-500 focus:outline-none"
                placeholder="you@example.com"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm font-medium text-neutral-700">
              Password (8+ chars)
              <input
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                }}
                className="rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-orange-500 focus:outline-none"
                placeholder="••••••••"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm font-medium text-neutral-700">
              City
              <select
                value={city}
                onChange={(e) => {
                  setCity(e.target.value as (typeof CITIES)[number]);
                }}
                className="rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-orange-500 focus:outline-none"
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
                className="rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-orange-500 focus:outline-none"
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
            Delivery address (optional — defaults to city center)
            <input
              type="text"
              value={address}
              onChange={(e) => {
                setAddress(e.target.value);
              }}
              className="rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-orange-500 focus:outline-none"
              placeholder="12th Main Indiranagar, Bengaluru"
            />
          </label>

          <div className="flex flex-col gap-1.5 text-sm font-medium text-neutral-700">
            <span>Allergens</span>
            <div className="flex flex-wrap gap-2">
              {ALLERGENS.map((item) => {
                const active = allergens.includes(item);
                return (
                  <button
                    key={item}
                    type="button"
                    onClick={() => {
                      toggleAllergen(item);
                    }}
                    className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                      active
                        ? 'border-orange-600 bg-orange-600 text-white'
                        : 'border-neutral-300 bg-white text-neutral-700 hover:border-orange-400'
                    }`}
                  >
                    {item}
                  </button>
                );
              })}
            </div>
          </div>

          <label className="flex flex-col gap-1 text-sm font-medium text-neutral-700">
            Default budget in ₹ (optional)
            <input
              type="number"
              min={50}
              value={budget}
              onChange={(e) => {
                setBudget(e.target.value);
              }}
              className="rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-orange-500 focus:outline-none"
              placeholder="500"
            />
          </label>

          <button
            type="submit"
            disabled={submitting}
            className="mt-2 rounded-lg bg-orange-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
          >
            {submitting ? 'Creating account…' : 'Create account'}
          </button>
        </form>

        <p className="mt-6 text-center text-sm text-neutral-600">
          Already have an account?{' '}
          <Link href="/login" className="font-semibold text-orange-600 hover:underline">
            Sign in
          </Link>
        </p>
      </div>
    </main>
  );
}
