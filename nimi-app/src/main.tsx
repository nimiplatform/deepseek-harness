import { createRoot } from 'react-dom/client';
import {
  ensureNimiShellMounted,
  getNimiShell,
  type NimiShellBootstrap,
} from '@nimiplatform/app-shell/runtime';
import { ModelSettings } from './shell/model-settings.js';
import './styles.css';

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
