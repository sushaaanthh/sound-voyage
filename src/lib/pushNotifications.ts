import { supabase } from '@/lib/supabase';

const PUSH_DISABLED_KEY = 'voyage_push_disabled';
let swRegistrationPromise: Promise<ServiceWorkerRegistration | null> | null = null;

export function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function registerPushServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!isPushSupported()) return null;

  if (!swRegistrationPromise) {
    swRegistrationPromise = navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .catch((err) => {
        console.warn('[Push] Service worker registration skipped:', err instanceof Error ? err.message : 'error');
        swRegistrationPromise = null;
        return null;
      });
  }

  return swRegistrationPromise;
}

export async function getPushStatus(): Promise<{
  supported: boolean;
  permission: NotificationPermission | 'unsupported';
  subscribed: boolean;
}> {
  if (!isPushSupported()) {
    return { supported: false, permission: 'unsupported', subscribed: false };
  }

  const permission = Notification.permission;
  if (permission !== 'granted') {
    return { supported: true, permission, subscribed: false };
  }

  const reg = await registerPushServiceWorker();
  if (!reg) {
    return { supported: true, permission, subscribed: false };
  }

  try {
    const sub = await reg.pushManager.getSubscription();
    const disabledByUser = localStorage.getItem(PUSH_DISABLED_KEY) === 'true';
    return { supported: true, permission, subscribed: Boolean(sub) && !disabledByUser };
  } catch {
    return { supported: true, permission, subscribed: false };
  }
}

async function getAccessToken(): Promise<string | null> {
  const { data: { session } } = await supabase.auth.getSession();
  return session?.access_token || null;
}

async function fetchVapidPublicKey(): Promise<string | null> {
  const envKey = import.meta.env.VITE_VAPID_PUBLIC_KEY;
  if (envKey && typeof envKey === 'string' && envKey.trim()) {
    return envKey.trim();
  }

  const res = await fetch('/api/push/vapid-public-key', { method: 'GET' });
  if (!res.ok) return null;
  const data = await res.json();
  return typeof data?.publicKey === 'string' && data.publicKey.trim() ? data.publicKey.trim() : null;
}

async function persistSubscriptionOnServer(sub: PushSubscription, accessToken: string): Promise<boolean> {
  const json = sub.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
    return false;
  }

  const res = await fetch('/api/push/subscribe', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      endpoint: json.endpoint,
      keys: {
        p256dh: json.keys.p256dh,
        auth: json.keys.auth,
      },
    }),
  });

  return res.ok;
}

export async function enablePushNotifications(): Promise<{
  ok: boolean;
  status: 'enabled' | 'denied' | 'unsupported' | 'unconfigured' | 'error';
}> {
  if (!isPushSupported()) {
    return { ok: false, status: 'unsupported' };
  }

  try {
    const permission =
      Notification.permission === 'granted'
        ? 'granted'
        : await Notification.requestPermission();

    if (permission !== 'granted') {
      return { ok: false, status: 'denied' };
    }

    localStorage.removeItem(PUSH_DISABLED_KEY);

    const reg = await registerPushServiceWorker();
    if (!reg) {
      return { ok: false, status: 'error' };
    }

    const accessToken = await getAccessToken();
    if (!accessToken) {
      return { ok: false, status: 'error' };
    }

    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      const publicKey = await fetchVapidPublicKey();
      if (!publicKey) {
        return { ok: false, status: 'unconfigured' };
      }
      const applicationServerKey = urlBase64ToUint8Array(publicKey);
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: applicationServerKey.buffer as ArrayBuffer,
      });
    }

    const saved = await persistSubscriptionOnServer(sub, accessToken);
    return { ok: saved, status: saved ? 'enabled' : 'error' };
  } catch (err) {
    console.warn('[Push] Failed to enable push notifications:', err instanceof Error ? err.message : 'error');
    return { ok: false, status: 'error' };
  }
}

export async function disablePushNotifications(): Promise<boolean> {
  if (!isPushSupported()) return false;

  try {
    localStorage.setItem(PUSH_DISABLED_KEY, 'true');
    const reg = await registerPushServiceWorker();
    if (!reg) return true;

    const sub = await reg.pushManager.getSubscription();
    if (!sub) return true;

    const endpoint = sub.endpoint;
    await sub.unsubscribe().catch(() => {});

    const accessToken = await getAccessToken();
    if (accessToken && endpoint) {
      await fetch('/api/push/subscribe', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ endpoint }),
      }).catch(() => {});
    }

    return true;
  } catch {
    return false;
  }
}

export async function syncExistingPushSubscription(): Promise<void> {
  if (!isPushSupported()) return;
  if (Notification.permission !== 'granted') return;
  if (localStorage.getItem(PUSH_DISABLED_KEY) === 'true') return;

  try {
    const accessToken = await getAccessToken();
    if (!accessToken) return;

    const reg = await registerPushServiceWorker();
    if (!reg) return;

    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      const publicKey = await fetchVapidPublicKey();
      if (!publicKey) return;
      const applicationServerKey = urlBase64ToUint8Array(publicKey);
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: applicationServerKey.buffer as ArrayBuffer,
      });
    }

    await persistSubscriptionOnServer(sub, accessToken);
  } catch {
    // Silent background sync must never interrupt dashboard load
  }
}

export async function triggerPushNotification(
  eventType: 'assignment_updated' | 'progress_update' | 'security_alert',
  payload?: { progressorId?: string; badgeEarned?: boolean }
): Promise<void> {
  try {
    const accessToken = await getAccessToken();
    if (!accessToken) return;

    await fetch('/api/push/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        eventType,
        ...(payload?.progressorId ? { progressorId: payload.progressorId } : {}),
        ...(payload?.badgeEarned !== undefined ? { badgeEarned: payload.badgeEarned } : {}),
      }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Non-blocking notification dispatch
  }
}
