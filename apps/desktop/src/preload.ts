import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopBridge, DesktopEvent, DesktopUpdate } from '@brainiac/domain';

const invoke = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(`brainiac:${channel}`, ...args) as Promise<never>;

const bridge: DesktopBridge = {
  setup: {
    status: () => invoke('setupStatus'),
    check: (step, input) => invoke('setupCheck', step, input),
    run: (step, input) => invoke('setupRun', step, input),
    save: (choice) => invoke('setupSave', choice),
    disconnect: () => invoke('setupDisconnect'),
    reconnect: () => invoke('setupReconnect'),
    restart: () => invoke('restart'),
  },
  update: () => invoke('update'),
  checkUpdate: () => invoke('checkUpdate'),
  installUpdate: () => invoke('installUpdate'),
  onUpdate: (listener) => {
    const handler = (_: unknown, update: DesktopUpdate) => listener(update);
    ipcRenderer.on('brainiac:update', handler);
    return () => { ipcRenderer.removeListener('brainiac:update', handler); };
  },
  providers: () => invoke('providers'),
  dictate: () => invoke('dictate'),
  usage: () => invoke('usage'),
  useProvider: (agent) => invoke('useProvider', agent),
  setProviderPriority: (priority) => invoke('setProviderPriority', priority),
  disconnectProvider: () => invoke('disconnectProvider'),
  accounts: () => invoke('accounts'),
  addAccountFolder: () => invoke('addAccountFolder'),
  sessions: (accountId) => invoke('sessions', accountId),
  transcript: (accountId, sessionId) => invoke('transcript', accountId, sessionId),
  pickFolder: () => invoke('pickFolder'),
  agentDevice: (workspaceId) => invoke('agentDevice', workspaceId),
  startAgent: (workspaceId, deviceId, token) => invoke('startAgent', workspaceId, deviceId, token),
  pickCodeFolder: () => invoke('pickCodeFolder'),
  codeFolder: (repoUrl) => invoke('codeFolder', repoUrl),
  forgetCodeFolder: (repoUrl) => invoke('forgetCodeFolder', repoUrl),
  send: (input) => invoke('send', input),
  stop: (runId) => invoke('stop', runId),
  complete: (prompt) => invoke('complete', prompt),
  onEvent: (listener) => {
    const handler = (_: unknown, event: DesktopEvent) => listener(event);
    ipcRenderer.on('brainiac:event', handler);
    return () => { ipcRenderer.removeListener('brainiac:event', handler); };
  },
};

contextBridge.exposeInMainWorld('brainiacDesktop', bridge);
