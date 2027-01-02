/* PayPos · funciona sin internet.
   Guarda la página y sus archivos para abrirla sin señal.
   Los datos (Supabase) no se guardan aquí: pasan directo. */

const CACHE = "paypos-v1";

self.addEventListener("install", (evento) => {
  evento.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.add(new Request("./", { cache: "reload" })))
      .catch(() => {})
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (evento) => {
  evento.waitUntil(
    caches
      .keys()
      .then((claves) =>
        Promise.all(
          claves.filter((c) => c !== CACHE).map((c) => caches.delete(c)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

// La página avisa qué archivos usa, para guardarlos.
self.addEventListener("message", (evento) => {
  const urls = evento.data?.tipo === "guardar" ? evento.data.urls : null;
  if (!Array.isArray(urls)) return;

  evento.waitUntil(
    caches.open(CACHE).then((cache) =>
      Promise.all(
        urls.map((url) =>
          cache.match(url).then(
            (hay) =>
              hay ||
              fetch(url, { mode: new URL(url).origin === self.location.origin ? "same-origin" : "cors" })
                .then((r) => (r.ok ? cache.put(url, r) : null))
                .catch(() => null),
          ),
        ),
      ),
    ),
  );
});

function conLimite(promesa, ms) {
  return new Promise((resolver, rechazar) => {
    const t = setTimeout(() => rechazar(new Error("timeout")), ms);
    promesa.then(
      (r) => {
        clearTimeout(t);
        resolver(r);
      },
      (e) => {
        clearTimeout(t);
        rechazar(e);
      },
    );
  });
}

// Primero internet (para recibir cambios); si no hay, lo guardado.
async function primeroRed(peticion, esPagina) {
  const cache = await caches.open(CACHE);

  try {
    const respuesta = await conLimite(fetch(peticion), esPagina ? 5000 : 8000);
    if (respuesta.ok) cache.put(peticion, respuesta.clone());
    return respuesta;
  } catch (error) {
    const guardada =
      (await cache.match(peticion)) ||
      (esPagina
        ? (await cache.match("./")) ||
          (await cache.match(peticion, { ignoreSearch: true }))
        : null);

    if (guardada) return guardada;
    throw error;
  }
}

// Librerías fijas (Supabase, recorte): lo guardado primero.
async function primeroGuardado(peticion) {
  const cache = await caches.open(CACHE);
  const guardada = await cache.match(peticion);
  if (guardada) return guardada;

  const respuesta = await fetch(peticion);
  if (respuesta.ok) cache.put(peticion, respuesta.clone());
  return respuesta;
}

self.addEventListener("fetch", (evento) => {
  const peticion = evento.request;
  if (peticion.method !== "GET") return;

  const url = new URL(peticion.url);

  if (url.origin === self.location.origin) {
    evento.respondWith(primeroRed(peticion, peticion.mode === "navigate"));
    return;
  }

  if (url.hostname === "cdn.jsdelivr.net") {
    evento.respondWith(primeroGuardado(peticion));
  }
  // Supabase y lo demás: directo, sin guardar.
});
