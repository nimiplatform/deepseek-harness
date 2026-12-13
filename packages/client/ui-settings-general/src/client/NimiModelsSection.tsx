import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NimiDesktopSettingsTarget } from '../types.ts'
import css from './NimiSection.module.css'

export interface NimiModelsSectionInjected {
  openNimiSettings(target: Exclude<NimiDesktopSettingsTarget, 'account'>): Promise<void>
  adoptLatestRevision?(slotId?: string): Promise<void>
}

export type NimiModelsSectionProps =
  & PropsRuntime<'settings.section'>
  & PropsLocale<'settings'>
  & InjectFace<NimiModelsSectionInjected>

/** Choose models in the trusted window. Applying a change to a conversation stays explicit. */
export function NimiModelsSection({ t, openNimiSettings, adoptLatestRevision }: NimiModelsSectionProps) {
  const [error, setError] = useState<string | null>(null)
  const [adopted, setAdopted] = useState(false)

  async function open(target: Exclude<NimiDesktopSettingsTarget, 'account'>) {
    setError(null)
    setAdopted(false)
    try {
      await openNimiSettings(target)
    } catch {
      setError(t('nimi.settingsError'))
    }
  }

  async function adopt() {
    if (!adoptLatestRevision) return
    setError(null)
    setAdopted(false)
    try {
      await adoptLatestRevision('main')
      setAdopted(true)
    } catch {
      setError(t('nimi.models.adoptError'))
    }
  }

  return (
    <section className={css.card}>
      <h3 className={css.title}>{t('nimi.models.title')}</h3>
      <p className={css.description}>{t('nimi.models.description')}</p>
      <div className={css.actions}>
        <Button size="sm" variant="primary" onClick={() => { void open('main') }}>{t('nimi.open')}</Button>
        <Button size="sm" variant="outline" onClick={() => { void open('transcribe') }}>{t('nimi.models.transcribe')}</Button>
        <Button size="sm" variant="outline" onClick={() => { void open('speech') }}>{t('nimi.models.speech')}</Button>
        {adoptLatestRevision && (
          <Button size="sm" variant="outline" onClick={() => { void adopt() }}>
            {t('nimi.models.adoptRevision')}
          </Button>
        )}
      </div>
      {error && <div role="alert">{error}</div>}
      {adopted && <div role="status">{t('nimi.models.adopted')}</div>}
    </section>
  )
}
