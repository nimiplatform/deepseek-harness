import { useCallback, useEffect, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  NimiDesktopAiConfigOptionsQuery,
  NimiDesktopAiConfigOptionsResult,
  NimiDesktopAiConfigQuery,
  NimiDesktopAiConfigSnapshot,
  NimiDesktopHomeSection,
} from '../types.ts'
import css from './NimiSection.module.css'

const DECLARED_SLOTS = [
  { slotId: 'main', capability: 'text.generate' },
  { slotId: 'transcribe', capability: 'audio.transcribe' },
  { slotId: 'speech', capability: 'audio.synthesize' },
] as const

type DeclaredSlot = (typeof DECLARED_SLOTS)[number]

interface SlotSummary {
  readonly slotId: DeclaredSlot['slotId']
  readonly capability: DeclaredSlot['capability']
  readonly state: 'ready' | 'missing' | 'blocked' | 'unavailable'
  readonly targetSummary?: string
  readonly reasons: readonly string[]
}

export interface NimiModelsSectionInjected {
  openNimiSettings(): Promise<void>
  openHome?(section?: NimiDesktopHomeSection): Promise<void>
  adoptLatestRevision?(slotId?: string): Promise<void>
  readonly aiConfig?: {
    get(query?: NimiDesktopAiConfigQuery): Promise<NimiDesktopAiConfigSnapshot>
    listOptions(query: NimiDesktopAiConfigOptionsQuery): Promise<NimiDesktopAiConfigOptionsResult>
  }
}

export type NimiModelsSectionProps =
  & PropsRuntime<'settings.section'>
  & PropsLocale<'settings'>
  & InjectFace<NimiModelsSectionInjected>

function summarizeSlot(slot: DeclaredSlot, snapshot: NimiDesktopAiConfigSnapshot | null): SlotSummary {
  const effective = snapshot?.effectiveSelections.find(s => s.capabilityContract === slot.capability)
  const targetSummary = effective?.resource?.oneofKind === 'cloud'
    ? `${effective.resource.cloud.connector.label} · ${effective.resource.cloud.target.label}`
    : effective?.resource?.oneofKind === 'local'
      ? effective.resource.local.label
      : undefined
  return {
    slotId: slot.slotId,
    capability: slot.capability,
    state: effective?.state ?? 'missing',
    ...(targetSummary ? { targetSummary } : {}),
    reasons: effective?.reasons ?? [],
  }
}

/**
 * Nimi v7 model-slot overview inside DSH Settings.
 * All model editing is owned by `@nimiplatform/app-shell` (`<nimi-shell>` / `<nimi-model-pill>`)
 * inside the dedicated Nimi Model Settings window (`openNimiSettings`) or Nimi Home (`openHome`).
 */
export function NimiModelsSection({
  openNimiSettings,
  openHome,
  adoptLatestRevision,
  aiConfig,
  t,
}: NimiModelsSectionProps) {
  const [slots, setSlots] = useState<readonly SlotSummary[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const loadSlots = useCallback(async () => {
    if (!aiConfig) return
    setLoading(true)
    setError(null)
    try {
      const results = await Promise.all(
        DECLARED_SLOTS.map(async (slot) => {
          const snapshot = await aiConfig.get({ slotId: slot.slotId }).catch(() => null)
          return summarizeSlot(slot, snapshot)
        }),
      )
      setSlots(results)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('nimi.models.loadError'))
    } finally {
      setLoading(false)
    }
  }, [aiConfig, t])

  useEffect(() => {
    if (aiConfig) void loadSlots()
  }, [aiConfig, loadSlots])

  const stateLabelFor = (state: SlotSummary['state']): string => {
    switch (state) {
      case 'ready': return t('nimi.models.stateReady')
      case 'missing': return t('nimi.models.stateMissing')
      case 'blocked': return t('nimi.models.stateBlocked')
      default: return t('nimi.models.stateUnavailable')
    }
  }

  return (
    <div className={css.stack}>
      <section className={css.card}>
        <div className={css.headerRow}>
          <div className={css.headerCopy}>
            <h3 className={css.title}>{t('nimi.models.title')}</h3>
            <p className={css.description}>{t('nimi.models.description')}</p>
          </div>
          <div className={css.actions}>
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setError(null)
                void openNimiSettings().catch(() => { setError(t('nimi.settingsError')) })
              }}
            >
              {t('nimi.open')}
            </Button>
            {aiConfig && (
              <Button variant="outline" size="sm" disabled={loading} onClick={() => { void loadSlots() }}>
                {t('nimi.action.refresh')}
              </Button>
            )}
            {openHome && (
              <Button variant="outline" size="sm" onClick={() => { void openHome('ai-models').catch(() => undefined) }}>
                {t('nimi.models.manageInHome')}
              </Button>
            )}
            {adoptLatestRevision && (
              <Button
                variant="outline"
                size="sm"
                disabled={loading}
                onClick={() => {
                  void adoptLatestRevision('main').then(() => {
                    setNotice(t('nimi.models.adopted'))
                    return loadSlots()
                  }).catch(() => undefined)
                }}
              >
                {t('nimi.models.adoptRevision')}
              </Button>
            )}
          </div>
        </div>
      </section>

      {slots.map((slot) => {
        const title = slot.capability === 'text.generate'
          ? t('nimi.models.capTextGenerate')
          : slot.capability === 'audio.transcribe'
            ? t('nimi.models.capAudioTranscribe')
            : t('nimi.models.capAudioSynthesize')
        const stateTone = slot.state === 'ready' ? 'ready' : slot.state === 'missing' ? 'warning' : 'error'
        return (
          <section key={slot.slotId} className={css.card}>
            <div className={css.headerRow}>
              <div className={css.headerCopy}>
                <h4 className={css.title}>{title}</h4>
                <p className={css.description}>
                  {slot.slotId} · {slot.capability}{slot.targetSummary ? ` · ${slot.targetSummary}` : ''}
                </p>
              </div>
              <span className={css.pill} data-tone={stateTone}>{stateLabelFor(slot.state)}</span>
            </div>
            {slot.reasons.length > 0 && (
              <div className={css.notice} data-tone="error">
                {slot.reasons.join(' · ')}
              </div>
            )}
          </section>
        )
      })}

      {error && <div className={css.notice} data-tone="error" role="alert">{error}</div>}
      {notice && <div className={css.notice} data-tone="success" role="status">{notice}</div>}
    </div>
  )
}
