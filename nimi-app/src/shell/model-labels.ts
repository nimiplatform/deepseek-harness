import type { NimiShellElement } from '@nimiplatform/app-shell';

const chineseLabels: Readonly<Record<string, string>> = {
  main: '对话模型',
  transcribe: '语音输入',
  speech: '朗读',
};

/** Match the workspace actions while keeping the manifest's slot identities. */
export function syncModelLabels(shell: NimiShellElement, language: 'en' | 'zh'): void {
  const slots = shell.bootstrap.aiSlots;
  if (!slots) return;
  shell.setDeclaredSlots(language === 'zh'
    ? slots.map(slot => ({ ...slot, label: chineseLabels[slot.slotId] ?? slot.label }))
    : slots);
}
