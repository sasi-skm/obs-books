'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useCart } from '@/components/cart/CartContext'
import { useLang } from '@/components/layout/LanguageContext'

export default function CancelledPage() {
  const { t } = useLang()
  const { setIsOpen } = useCart()
  const [releasing, setReleasing] = useState(true)
  const [releaseError, setReleaseError] = useState(false)
  const release = async () => {
    setReleasing(true)
    setReleaseError(false)
    try {
      const sessionId = localStorage.getItem('obs-card-session')
      if (sessionId) {
        const res = await fetch('/api/checkout/stripe', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session_id: sessionId }) })
        if (!res.ok) {
          const result = await res.json()
          if (result.code === 'PAYMENT_COMPLETED') { window.location.href = `/checkout/success?session_id=${encodeURIComponent(sessionId)}`; return }
          throw new Error('Release failed')
        }
        localStorage.removeItem('obs-card-session')
      }
    } catch { setReleaseError(true) }
    setReleasing(false)
  }
  useEffect(() => { release() }, [])

  return (
    <div className="pt-24 pb-16 px-6 min-h-screen">
      <div className="max-w-lg mx-auto text-center">
        <p className="text-4xl mb-4">🌿</p>
        <h1 className="font-heading text-2xl font-normal text-sage mb-2">
          {t('cancelledHeading')}
        </h1>
        <p className="font-heading text-sm text-ink-muted mb-6">— ✦ —</p>
        <p className="text-sm text-ink-light leading-relaxed mb-10 max-w-sm mx-auto">
          {t('cancelledBody')}
        </p>
        {releasing && <p className="text-sm mb-4">{t('cardReleasing')}</p>}
        {releaseError && <p className="text-sm text-rose mb-4">{t('cardCancelError')}</p>}
        <div className="flex gap-3 justify-center">
          <button
            type="button"
            disabled={releasing}
            onClick={() => releaseError ? release() : setIsOpen(true)}
            className="font-heading text-sm px-6 py-2.5 bg-sage text-offwhite hover:bg-sage-light transition-colors"
          >
            {t('tryAgain')}
          </button>
          <Link
            href="/shop"
            className="font-heading text-sm px-6 py-2.5 border border-sage text-sage hover:bg-sage hover:text-offwhite transition-colors"
          >
            {t('continueBrowse')}
          </Link>
        </div>
      </div>
    </div>
  )
}
