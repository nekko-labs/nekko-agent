import { BrowserWindow, screen } from 'electron';
import promptPage from './windowsDevFirewallPrompt.html?raw';
import mark from '../../../website/brand/nekko-agent-mark-white.svg?raw';

const PAGE = 'data:text/html;charset=utf-8,' + encodeURIComponent(promptPage.replace('<!-- NEKKO_MARK -->', mark));

/** A local, self-contained startup card. No preload, network listener, or permission changes. */
export async function showWindowsDevFirewall(): Promise<boolean> {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  const win = new BrowserWindow({
    title: 'Network access | Nekko Agent',
    width: Math.min(width, 540), height: Math.min(height, 440),
    show: false, frame: false, resizable: false, maximizable: false, minimizable: false,
    backgroundColor: '#0e0c11',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false, partition: 'windows-dev-firewall' },
  });
  const contents = win.webContents;
  contents.session.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
  contents.session.setPermissionCheckHandler(() => false);
  contents.on('will-navigate', event => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const dismissed = new Promise<false>(resolve => {
    win.once('closed', () => resolve(false));
    contents.once('render-process-gone', () => resolve(false));
  });
  try {
    const choice = async () => {
      await win.loadURL(PAGE);
      // Wire the two fixed controls before the window is visible. The page has
      // no scripts of its own; the only result accepted by main is a boolean.
      await contents.executeJavaScript(`void (window.firewallChoice = new Promise(resolve => {
        document.getElementById('acknowledge').addEventListener('click', () => resolve(true));
        document.getElementById('cancel').addEventListener('click', () => resolve(false));
        document.addEventListener('keydown', event => { if (event.key === 'Escape') resolve(false); });
        document.getElementById('heading').focus();
      }))`);
      if (win.isDestroyed()) return false;
      win.show();
      return (await contents.executeJavaScript('window.firewallChoice')) === true;
    };
    return await Promise.race([choice(), dismissed]);
  } catch (error) {
    console.warn('Could not show the Windows dev firewall explanation:', error);
    return false;
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}
