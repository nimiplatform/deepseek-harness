import { createRoot } from 'react-dom/client';
import {
  ensureNimiShellMounted,
  getNimiShell,
  type NimiShellBootstrap,
} from '@nimiplatform/app-shell/runtime';
import { ModelSettings } from './shell/model-settings.js';
import { appId } from './shell/auth/app-identity.js';
import './styles.css';

const DESKTOP_SHELL_BOOTSTRAP: NimiShellBootstrap = {
  appId,
  displayName: 'Nimi DSH',
  surfaceTone: 'auto',
  accessMode: 'auth-required',
  carrier: 'native',
  aiSlots: [
    {
      slotId: 'main',
      capabilityContract: 'text.generate',
      label: 'Coding & Chat Model',
      description: 'Primary reasoning and coding assistant model for desktop sessions.',
      required: true,
    },
    {
      slotId: 'transcribe',
      capabilityContract: 'audio.transcribe',
      label: 'Speech Transcription Model',
      description: 'Transcribe voice input into prompts inside desktop sessions.',
    },
    {
      slotId: 'speech',
      capabilityContract: 'audio.synthesize',
      label: 'Speech Synthesis Model',
      description: 'Read assistant replies aloud using preset voices.',
    },
  ],
};

function initDesktopShell(): void {
  if (!document.getElementById('nimi-shell-bootstrap')) {
    const script = document.createElement('script');
    script.id = 'nimi-shell-bootstrap';
    script.type = 'application/json';
    script.textContent = JSON.stringify(DESKTOP_SHELL_BOOTSTRAP);
    (document.head ?? document.documentElement).appendChild(script);
  }
  ensureNimiShellMounted(document);
}

initDesktopShell();

const root = createRoot(document.getElementById('root')!);
function renderSettings() {
  const raw = document.documentElement.lang;
  const language: 'en' | 'zh' = raw === 'zh' ? 'zh' : 'en';
  document.title = language === 'zh' ? 'Nimi DSH 设置' : 'Nimi DSH settings';
  root.render(
    <div className="nimi-settings-window">
      <ModelSettings language={language} />
    </div>,
  );
}

window.addEventListener('languagechange', renderSettings);
window.addEventListener('pagehide', () => getNimiShell()?.session?.dispose(), { once: true });
renderSettings();

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    window.removeEventListener('languagechange', renderSettings);
    getNimiShell()?.session?.dispose();
    root.unmount();
  });
}
