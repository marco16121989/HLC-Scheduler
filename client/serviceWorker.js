// Le notifiche sono facoltative: un blocco del browser non deve fermare il login.
export async function registerNotificationWorker(timeoutMs = 5000) {
  let timer;
  try {
    const worker = globalThis.navigator?.serviceWorker;
    if (!worker || typeof worker.register !== 'function') return null;
    return await Promise.race([
      worker.register('/service-worker.js'),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), timeoutMs); }),
    ]);
  } catch { return null; }
  finally { clearTimeout(timer); }
}

export function supportsPushNotifications() {
  try {
    return Boolean(globalThis.navigator?.serviceWorker && globalThis.PushManager && globalThis.Notification &&
      typeof globalThis.Notification.permission === 'string');
  } catch { return false; }
}

export function notificationPermission() {
  try { return globalThis.Notification?.permission || 'unsupported'; }
  catch { return 'unsupported'; }
}

export async function updateAppBadge(count) {
  try {
    const navigator = globalThis.navigator;
    if (!navigator) return;
    if (count > 0 && typeof navigator.setAppBadge === 'function') await navigator.setAppBadge(count);
    else if (typeof navigator.clearAppBadge === 'function') await navigator.clearAppBadge();
  } catch { /* Il badge è facoltativo, anche quando il browser lo espone ma lo blocca. */ }
}
