// Never enumerate/delete other registrations or clear application storage.
export async function retireLegacyWorker() {
  try {
    localStorage.removeItem('agora.reply-notifications')
    localStorage.removeItem('agora.web-push-enabled')
  } catch { /* Storage can be disabled. */ }
  try {
    const registration = await navigator.serviceWorker?.getRegistration('/')
    const origin = window.location.origin
    if (!registration || registration.scope !== `${origin}/`) return
    const workers = [registration.active, registration.waiting, registration.installing].filter(Boolean)
    if (!workers.length || workers.some(worker => worker!.scriptURL !== `${origin}/sw.js`)) return
    const subscription = await registration.pushManager?.getSubscription()
    if (subscription && !await subscription.unsubscribe()) return
    for (const notification of await registration.getNotifications()) notification.close()
    await registration.unregister()
  } catch { /* Best effort; retry on the next visit, without blocking chat/login. */ }
}
