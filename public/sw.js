// Service worker for the avisos only (docs/design-features.md 3.3, 4): shows each push and opens the app where it points.
// No caching and no fetch handler: the app still loads from the network as before.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

// Every push shows a notification (iOS drops the subscription of a site that receives pushes silently).
// The icon is transparent on purpose: Android draws it on the right, beside the app's own, and with none it draws a grey letter.
self.addEventListener("push", (e) => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch {}
  let url = "/";
  try {
    const u = new URL(m.url, self.location.origin); // "//other.site" starts with "/" too: only this app's own pages
    if (typeof m.url === "string" && u.origin === self.location.origin) url = u.pathname + u.search;
  } catch {}
  e.waitUntil(self.registration.showNotification(m.title || "Hornero", { body: m.body || "", icon: "/blank-192.png", badge: "/badge-96.png", data: { url } }));
});

// A tap opens the app on the screen of the push: an open app is brought forward and told where to go (it read ?v= only at load).
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = e.notification.data?.url || "/";
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const win = wins.find((w) => new URL(w.url).pathname === "/"); // the legal pages have no listener
    if (win) {
      await win.focus();
      win.postMessage({ open: url });
      return;
    }
    await self.clients.openWindow(url);
  })());
});
