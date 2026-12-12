import type { SidebarBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'

/** Mark for the Nimi sign-in prompt. */
export function NimiBrandMark({ size = 20, className }: SidebarBrandMarkOwnerProps & { className?: string | undefined }) {
  return (
    <svg
      width={size}
      height={size}
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      style={{ display: 'block', flexShrink: 0 }}
    >
      <rect x="2" y="2" width="20" height="20" rx="6" fill="var(--dsw-alias-state-business-primary)" />
      <path
        d="M7.5 16.5V7.5L16.5 16.5V7.5"
        stroke="var(--dsw-alias-label-on-color)"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
