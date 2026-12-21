'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import GoogleAuthButton from '@/components/auth/GoogleAuthButton'

/**
 * Where to send the customer after a successful sign in. Checkout links here as
 * `/login?redirect=checkout`, so the value is a bare path, not a full URL.
 *
 * Read from window.location at submit time rather than through useSearchParams.
 * The hook forces the whole form to render client side behind a Suspense
 * boundary, which left the prerendered page blank until React hydrated - on a
 * phone that showed as an empty cream screen, and it hid the Google button from
 * the static HTML. The destination itself is unchanged.
 */
function redirectTarget(): string {
  if (typeof window === 'undefined') return '/account'
  return new URLSearchParams(window.location.search).get('redirect') || '/account'
}

export default function LoginPage() {
  const router = useRouter()

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    const { error: authError } = await supabase.auth.signInWithPassword({ email, password })
    setLoading(false)
    if (authError) {
      setError(authError.message)
    } else {
      router.push(redirectTarget())
    }
  }

  return (
    <div className="min-h-screen bg-cream flex items-center justify-center px-4 pt-20 pb-16">
      <div className="w-full max-w-[420px]">
        <div className="text-center mb-8">
          <h1 className="font-cormorant text-[32px] font-normal text-ink mb-1">Welcome Back</h1>
          <p className="font-jost text-[11px] text-ink-muted tracking-[0.3em]">— ✦ —</p>
        </div>

        <form onSubmit={handleSubmit} className="bg-cream border border-sand p-8">
          <GoogleAuthButton />

          <div className="mb-4">
            <label htmlFor="li-email" className="block font-jost text-xs uppercase tracking-wide text-bark mb-1.5">Email</label>
            <input
              id="li-email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              required
              className="w-full px-3 py-2.5 border border-sand bg-parchment font-jost text-base sm:text-sm text-ink outline-none focus:border-moss transition-colors"
            />
          </div>
          <div className="mb-5">
            <label htmlFor="li-password" className="block font-jost text-xs uppercase tracking-wide text-bark mb-1.5">Password</label>
            <input
              id="li-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              required
              className="w-full px-3 py-2.5 border border-sand bg-parchment font-jost text-base sm:text-sm text-ink outline-none focus:border-moss transition-colors"
            />
          </div>

          {error && (
            <p className="font-jost text-xs mb-4" style={{ color: '#9b4a2a' }}>{error}</p>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-3 bg-moss text-cream font-jost text-sm tracking-wide rounded-sm hover:opacity-90 transition-opacity disabled:opacity-50"
          >
            {loading ? 'Signing in...' : 'Sign In'}
          </button>
        </form>

        <div className="text-center mt-5 space-y-2">
          <p className="font-jost text-xs text-bark">
            Don&apos;t have an account?{' '}
            <Link href="/signup" className="text-moss underline underline-offset-2">Create one</Link>
          </p>
          <p>
            <Link href="/forgot-password" className="font-jost text-xs text-ink-muted underline underline-offset-2 hover:text-moss">
              Forgot your password?
            </Link>
          </p>
        </div>
      </div>
    </div>
  )
}
