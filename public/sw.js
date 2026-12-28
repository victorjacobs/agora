/* Retirement tombstone for previously installed Agora root workers.
 * Keep this URL available so closed installations can update without a page visit.
 * No fetch, push, click, offline-cache or notification-display handlers remain.
 */
self.addEventListener('install', event => { event.waitUntil(self.skipWaiting()) })
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    if (self.registration.scope !== `${self.location.origin}/`) return
    const subscription = await self.registration.pushManager?.getSubscription()
    if (subscription && !await subscription.unsubscribe()) return
    for (const notification of await self.registration.getNotifications()) notification.close()
    await self.registration.unregister()
  })())
})