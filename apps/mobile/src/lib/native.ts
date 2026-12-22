import { Capacitor, registerPlugin } from '@capacitor/core';
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';
import { LocalNotifications } from '@capacitor/local-notifications';
import { StatusBar, Style } from '@capacitor/status-bar';
import { toast } from 'sonner';

export interface LiveSyncPlugin {
  start(options?: { title?: string; body?: string }): Promise<{ running: boolean }>;
  stop(): Promise<{ running: boolean }>;
  status(): Promise<{ running: boolean }>;
}

export const LiveSync = registerPlugin<LiveSyncPlugin>('LiveSync');

export const isNative = () => Capacitor.isNativePlatform();

export async function haptic(kind: 'light' | 'medium' | 'success' | 'warning' = 'light') {
  if (!isNative()) return;
  try {
    if (kind === 'success') await Haptics.notification({ type: NotificationType.Success });
    else if (kind === 'warning') await Haptics.notification({ type: NotificationType.Warning });
    else await Haptics.impact({ style: kind === 'medium' ? ImpactStyle.Medium : ImpactStyle.Light });
  } catch {
    // Haptics not supported on device
  }
}

export async function syncNativeStatusBar(dark: boolean) {
  if (!isNative()) return;
  try {
    await StatusBar.setStyle({ style: dark ? Style.Dark : Style.Light });
    if (Capacitor.getPlatform() === 'android') {
      await StatusBar.setBackgroundColor({ color: dark ? '#0a0b0d' : '#ffffff' });
    }
  } catch {
    // Ignore on unsupported platforms
  }
}

let channelsReady = false;
let nextNotificationId = 1000;
let routeListenerAttached = false;

export async function ensureNotificationPermissions(request = false): Promise<'granted' | 'denied' | 'prompt'> {
  if (isNative()) {
    try {
      let perm = await LocalNotifications.checkPermissions();
      if (request && perm.display !== 'granted') {
        perm = await LocalNotifications.requestPermissions();
      }
      if (perm.display === 'granted' && !channelsReady && Capacitor.getPlatform() === 'android') {
        channelsReady = true;
        await Promise.all([
          LocalNotifications.createChannel({
            id: 'invitations',
            name: 'Workspace Invitations',
            description: 'Alerts when you are invited to a Brainiac workspace',
            importance: 5,
            visibility: 1,
            vibration: true,
          }),
          LocalNotifications.createChannel({
            id: 'automations',
            name: 'Tasks & Automations',
            description: 'Alerts when tasks start, ask a question, or finish on Brainiac PC',
            importance: 5,
            visibility: 1,
            vibration: true,
          }),
          LocalNotifications.createChannel({
            id: 'messages',
            name: 'Inbox & Direct Messages',
            description: 'New chat messages and mentions',
            importance: 4,
            visibility: 1,
            vibration: true,
          }),
        ]).catch(() => undefined);
      }
      return perm.display === 'granted' ? 'granted' : perm.display === 'denied' ? 'denied' : 'prompt';
    } catch {
      return 'denied';
    }
  }

  if (typeof Notification === 'undefined') return 'denied';
  if (request && Notification.permission === 'default') {
    const res = await Notification.requestPermission().catch(() => 'denied' as const);
    return res === 'granted' ? 'granted' : res === 'denied' ? 'denied' : 'prompt';
  }
  return Notification.permission === 'granted' ? 'granted' : Notification.permission === 'denied' ? 'denied' : 'prompt';
}

export function attachNotificationNavigation(onNavigate: (route: string) => void) {
  if (!isNative() || routeListenerAttached) return;
  routeListenerAttached = true;
  void LocalNotifications.addListener('localNotificationActionPerformed', (event) => {
    const route = event.notification.extra?.route;
    if (typeof route === 'string' && route.startsWith('/')) {
      onNavigate(route);
    }
  });
}

export async function pushPhoneNotification(input: {
  channel: 'invitations' | 'automations' | 'messages';
  title: string;
  body: string;
  route: string;
  onOpen?: (route: string) => void;
}) {
  const perm = await ensureNotificationPermissions(false);

  if (isNative() && perm === 'granted') {
    const id = ++nextNotificationId;
    try {
      await LocalNotifications.schedule({
        notifications: [
          {
            id,
            title: input.title,
            body: input.body,
            channelId: input.channel,
            extra: { route: input.route },
            schedule: { at: new Date(Date.now() + 150) },
          },
        ],
      });
      return;
    } catch {
      // Fall back to in-app toast
    }
  }

  if (!isNative() && perm === 'granted' && typeof Notification !== 'undefined' && document.visibilityState === 'hidden') {
    try {
      const n = new Notification(input.title, { body: input.body, icon: '/icon-192.png' });
      n.onclick = () => {
        window.focus();
        input.onOpen?.(input.route);
      };
      return;
    } catch {
      // Fall back to in-app toast
    }
  }

  toast(input.title, {
    description: input.body,
    action: input.onOpen
      ? {
          label: 'Open',
          onClick: () => input.onOpen?.(input.route),
        }
      : undefined,
  });
}

export async function setBackgroundLiveSync(enabled: boolean): Promise<boolean> {
  if (!isNative() || Capacitor.getPlatform() !== 'android') return false;
  try {
    if (enabled) {
      const res = await LiveSync.start({
        title: 'Brainiac Connected',
        body: 'Listening for live PC tasks, chat & invitations',
      });
      return res.running;
    }
    await LiveSync.stop();
    return false;
  } catch {
    return false;
  }
}
