'use client'
import { useLang } from './LanguageContext'
export default function PrivacyPixelNotice() {
  const { t } = useLang()
  return <section><h2 className="font-heading text-xl text-ink mb-3">{t('privacyMetaTitle')}</h2><p className="text-sm text-ink-light leading-relaxed">{t('privacyMetaBody')}</p></section>
}
