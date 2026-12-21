'use client'

import { useEffect, useState } from 'react'
import { useLang } from './LanguageContext'
import { usePathname } from 'next/navigation'

type TawkApi = { onLoad?: () => void; hideWidget?: () => void; showWidget?: () => void }
declare global { interface Window { Tawk_API?: TawkApi; Tawk_LoadStart?: Date } }
const scriptId = 'obs-tawk-chat'
const hiddenRoute = () => /^\/(checkout|admin)(\/|$)/.test(window.location.pathname)
function syncVisibility() {
  if (hiddenRoute()) window.Tawk_API?.hideWidget?.()
  else window.Tawk_API?.showWidget?.()
}

export default function TawktoChat() {
  const pathname = usePathname()
  const { t } = useLang()
  const [warning, setWarning] = useState(false)
  useEffect(() => {
    const notify = () => setWarning(true)
    window.addEventListener('obs-photo-unresized', notify)
    return () => window.removeEventListener('obs-photo-unresized', notify)
  }, [])
  useEffect(() => {
    syncVisibility()
    if (hiddenRoute() || document.getElementById(scriptId)) return
    let idle: number | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = () => {
      if (hiddenRoute() || document.getElementById(scriptId)) return
      window.Tawk_API = window.Tawk_API || {}
      window.Tawk_API.onLoad = syncVisibility
      window.Tawk_LoadStart = new Date()
      const script = document.createElement('script')
      script.id = scriptId; script.async = true; script.charset = 'UTF-8'
      script.src = 'https://embed.tawk.to/69cccad97a1fd31c39851dcb/default'
      script.setAttribute('crossorigin', '*')
      document.head.appendChild(script)
    }
    const schedule = () => {
      if ('requestIdleCallback' in window) idle = window.requestIdleCallback(load, { timeout: 6000 })
      else timer = setTimeout(load, 4000)
    }
    if (document.readyState === 'complete') schedule()
    else window.addEventListener('load', schedule, { once: true })
    return () => {
      window.removeEventListener('load', schedule)
      if (idle !== undefined) window.cancelIdleCallback(idle)
      if (timer) clearTimeout(timer)
    }
  }, [pathname])
  if (warning && pathname.startsWith('/admin')) return <p role="status" className="fixed bottom-4 left-4 right-4 z-50 border border-sand bg-cream p-3 text-sm text-bark">{t('photoUnresized')}</p>
  return null
}
