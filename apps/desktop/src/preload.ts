import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopBridge, DesktopEvent, DesktopUpdate } from '@yg/domain';

const invoke = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(`yg:${channel}`, ...args) as Promise<never>;

const bridge: DesktopBridge = {
  update: () => invoke('update'),
  installUpdate: () => invoke('installUpdate'),
  onUpdate: (listener) => {
    const handler = (_: unknown, update: DesktopUpdate) => listener(update);
    ipcRenderer.on('yg:update', handler);
    return () => { ipcRenderer.removeListener('yg:update', handler); };
  },
  providers: () => invoke('providers'),
  useProvider: (agent) => invoke('useProvider', agent),
  disconnectProvider: () => invoke('disconnectProvider'),
  accounts: () => invoke('accounts'),
  addAccountFolder: () => invoke('addAccountFolder'),
  sessions: (accountId) => invoke('sessions', accountId),
  transcript: (accountId, sessionId) => invoke('transcript', accountId, sessionId),
  pickFolder: () => invoke('pickFolder'),
  send: (input) => invoke('send', input),
  stop: (runId) => invoke('stop', runId),
  onEvent: (listener) => {
    const handler = (_: unknown, event: DesktopEvent) => listener(event);
    ipcRenderer.on('yg:event', handler);
    return () => { ipcRenderer.removeListener('yg:event', handler); };
  },
};

contextBridge.exposeInMainWorld('ygDesktop', bridge);
