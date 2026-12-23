'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type SubmitEvent } from 'react';
import type { CanonicalAllergen, DietType } from '@/lib/contracts';
import { readApiError } from '@/lib/client-api';
import { ALLERGENS, ALLERGEN_LABELS, CITIES, DIETS, DIET_LABELS } from '@/lib/ui-labels';

export default function SignupPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [city, setCity] = useState<(typeof CITIES)[number]>('Bengaluru');
  const [address, setAddress] = useState('');
  const [diet, setDiet] = useState<DietType>('veg');
  const [allergens, setAllergens] = useState<CanonicalAllergen[]>([]);
  const [budget, setBudget] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [slowSubmit, setSlowSubmit] = useState(false);

  useEffect(() => {
    if (!submitting) {
      setSlowSubmit(false);
      return;
    }
    const timer = setTimeout(() => setSlowSubmit(true), 2000);
    return () => clearTimeout(timer);
  }, [submitting]);

  function toggleAllergen(item: CanonicalAllergen) {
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
    <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center px-4 py-5">
      <div className="rounded-2xl border border-stone-200 bg-white p-6 shadow-[0_2px_10px_rgba(0,0,0,0.04)]">
        <div className="flex items-center justify-between">
          <span className="inline-block rounded-full bg-orange-100 px-3 py-0.5 text-xs font-bold text-[#EA4C14]">
            Twiggy Genie
          </span>
          <span className="text-xs text-stone-500">
            Already registered?{' '}
            <Link href="/login" className="font-bold text-[#EA4C14] hover:underline">
              Sign in
            </Link>
          </span>
        </div>
        <h1 className="mt-2.5 text-xl font-extrabold tracking-tight text-stone-900">
          Create your food profile
        </h1>
        <p className="mt-0.5 text-xs text-stone-600">
          Tell Genie your diet and allergies once — every restaurant pick stays safe automatically.
        </p>

        {error && (
          <div className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
            {error}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 flex flex-col gap-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs font-semibold text-stone-700">
              Email
              <input
                type="email"
                required
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                }}
                className="rounded-xl border border-stone-300 bg-[#FAFAF8] px-3 py-2 text-sm focus:border-[#EA4C14] focus:bg-white focus:outline-none"
                placeholder="you@example.com"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-semibold text-stone-700">
              Password (8+ chars)
              <input
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                }}
                className="rounded-xl border border-stone-300 bg-[#FAFAF8] px-3 py-2 text-sm focus:border-[#EA4C14] focus:bg-white focus:outline-none"
                placeholder="••••••••"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="flex flex-col gap-1 text-xs font-semibold text-stone-700 sm:col-span-2">
              Delivery address (optional)
              <input
                type="text"
                value={address}
                onChange={(e) => {
                  setAddress(e.target.value);
                }}
                className="rounded-xl border border-stone-300 bg-[#FAFAF8] px-3 py-2 text-sm focus:border-[#EA4C14] focus:bg-white focus:outline-none"
                placeholder="12th Main Indiranagar"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-semibold text-stone-700">
              Budget cap (₹)
              <input
                type="number"
                min={50}
                value={budget}
                onChange={(e) => {
                  setBudget(e.target.value);
                }}
                className="rounded-xl border border-stone-300 bg-[#FAFAF8] px-3 py-2 text-sm focus:border-[#EA4C14] focus:bg-white focus:outline-none"
                placeholder="500"
              />
            </label>
          </div>

          <div className="flex flex-col gap-1.5 text-xs font-semibold text-stone-700">
            <span>Allergens to avoid</span>
            <div className="flex flex-wrap gap-1.5">
              {ALLERGENS.map((item) => {
                const active = allergens.includes(item);
                return (
                  <button
                    key={item}
                    type="button"
                    onClick={() => {
                      toggleAllergen(item);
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

          <button
            type="submit"
            disabled={submitting}
            className="mt-1 rounded-xl bg-[#EA4C14] px-4 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-[#D13F0C] disabled:opacity-50"
          >
            {submitting
              ? slowSubmit
                ? 'Setting up your food profile…'
                : 'Creating account…'
              : 'Start ordering'}
          </button>
        </form>
      </div>
    </main>
  );
}
