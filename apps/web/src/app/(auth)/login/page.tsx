'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type SubmitEvent } from 'react';
import { readApiError } from '@/lib/client-api';

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/bff/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      if (!res.ok) {
        setError(await readApiError(res, 'Login failed'));
        return;
      }
      router.push('/');
      router.refresh();
    } catch {
      setError('Network error while signing in');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-5 py-8">
      <div className="rounded-2xl border border-stone-200 bg-white p-7 shadow-[0_2px_10px_rgba(0,0,0,0.04)]">
        <div className="mb-5">
          <span className="inline-block rounded-full bg-orange-100 px-3 py-1 text-xs font-bold text-[#EA4C14]">
            Twiggy Genie
          </span>
          <h1 className="mt-3 text-2xl font-extrabold tracking-tight text-stone-900">
            Welcome back
          </h1>
          <p className="mt-1 text-sm text-stone-600">
            Sign in to order with your saved diet, allergen, and delivery preferences.
          </p>
        </div>

        {error && (
          <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
            {error}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-3.5">
          <label className="flex flex-col gap-1 text-xs font-semibold text-stone-700">
            Email
            <input
              type="email"
              required
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
              }}
              className="rounded-xl border border-stone-300 bg-[#FAFAF8] px-3.5 py-2.5 text-sm text-stone-900 focus:border-[#EA4C14] focus:bg-white focus:outline-none"
              placeholder="you@example.com"
            />
          </label>

          <label className="flex flex-col gap-1 text-xs font-semibold text-stone-700">
            Password
            <input
              type="password"
              required
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
              }}
              className="rounded-xl border border-stone-300 bg-[#FAFAF8] px-3.5 py-2.5 text-sm text-stone-900 focus:border-[#EA4C14] focus:bg-white focus:outline-none"
              placeholder="••••••••"
            />
          </label>

          <button
            type="submit"
            disabled={submitting}
            className="mt-1 rounded-xl bg-[#EA4C14] px-4 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-[#D13F0C] disabled:opacity-50"
          >
            {submitting ? 'Signing in…' : 'Sign in'}
          </button>
        </form>

        <p className="mt-5 text-center text-sm text-stone-600">
          New to Twiggy Genie?{' '}
          <Link href="/signup" className="font-bold text-[#EA4C14] hover:underline">
            Create an account
          </Link>
        </p>
      </div>
    </main>
  );
}
