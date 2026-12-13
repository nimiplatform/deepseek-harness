import { createRoot } from 'react-dom/client';
import {
  ensureNimiShellMounted,
  getNimiShell,
  type NimiShellBootstrap,
} from '@nimiplatform/app-shell/runtime';
import { syncModelLabels } from './shell/model-labels.js';
import { ModelSettings } from './shell/model-settings.js';
import './styles.css';

type SettingsTarget = 'account' | 'main' | 'transcribe' | 'speech';
declare global {
  interface Window {
    dshNimiSettings: {
      subscribe(receive: (target: SettingsTarget) => void): () => void;
      slotChanged(): Promise<void>;
    };
  }
}

function resolveDesktopShellBootstrap(): NimiShellBootstrap {
  const projected =
    typeof __NIMI_APP_SHELL_BOOTSTRAP__ !== 'undefined' ? __NIMI_APP_SHELL_BOOTSTRAP__ : undefined;
  if (!projected) {
    throw new Error('Missing build-time __NIMI_APP_SHELL_BOOTSTRAP__ projected from nimi.app.yaml.');
  }
  return { ...projected, carrier: projected.carrier ?? 'native' };
}

function initDesktopShell(): void {
  if (!document.getElementById('nimi-shell-bootstrap')) {
    const script = document.createElement('script');
    script.id = 'nimi-shell-bootstrap';
    script.type = 'application/json';
    script.textContent = JSON.stringify(resolveDesktopShellBootstrap());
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
  syncModelLabels(shell, language);
  root.render(<ModelSettings language={language} />);
}

const shell = getNimiShell()!;
const unsubscribe = window.dshNimiSettings.subscribe((target) => {
  shell.openCenter(target === 'account' ? { section: 'account' } : { section: 'models', slotId: target });
});
const refreshModels = () => {
  void window.dshNimiSettings.slotChanged().catch((error) => console.error('Could not refresh workspace models', error));
};
shell.addEventListener('nimi:slot-change', refreshModels);
window.addEventListener('languagechange', renderSettings);

function disposeSettings() {
  unsubscribe();
  shell.removeEventListener('nimi:slot-change', refreshModels);
  window.removeEventListener('languagechange', renderSettings);
  shell.session?.dispose();
}
window.addEventListener('pagehide', disposeSettings, { once: true });
renderSettings();

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    window.removeEventListener('pagehide', disposeSettings);
    disposeSettings();
    root.unmount();
  });
}
