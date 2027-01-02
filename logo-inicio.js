/* PayPos · logo animado de Sopglide al abrir la página.
   Se ve mientras se revisa si la sesión ya está abierta.
   Animación original (fin4k.html), dibujada en el mismo SVG. */
(() => {
  const capa = document.getElementById("logo-inicio");
  if (!capa) return;

  const $ = (i) => document.getElementById("li-" + i);
  const cl = (x) => Math.max(0, Math.min(1, x));
  const sg = (t, a, b) => cl((t - a) / (b - a));
  const io = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
  const ss = (x) => x * x * (3 - 2 * x);
  const kf = (t, k) => {
    if (t <= k[0][0]) return k[0][1];
    for (let i = 1; i < k.length; i++) {
      if (t <= k[i][0]) {
        const [a, x] = k[i - 1];
        const [b, y] = k[i];
        return x + (y - x) * ss((t - a) / (b - a));
      }
    }
    return k[k.length - 1][1];
  };

  const P1 = "M-14.70 -36.3 L9.00 -12.6 Q17.00 -4 14.00 8 V54 A24 24 0 0 0 62.00 54 V-15 A37 37 0 0 0 51.20 -40.2 L20.70 -71.7 A25 25 0 0 0 -14.70 -36.3 Z";
  const P2 = "M-22.00 -37.5 L-25.00 -38 A37 37 0 0 0 -51.20 25.2 L-36.70 39.7 A25 25 0 0 0 -1.30 4.3 L-19.00 -12.4 Q-28.50 -22 -22.00 -37.5 Z";
  const forma = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='240 50 600 600'><g transform='translate(540 350) scale(3)'><path d='${P1}'/><path d='${P2}'/></g></svg>`;
  capa.style.setProperty("--forma-inicio", `url("data:image/svg+xml;utf8,${encodeURIComponent(forma)}")`);

  const caja = capa.querySelector(".logo-inicio-caja");
  const fondo = capa.querySelector(".logo-inicio-fondo");
  const vidrioReal = $("vidrio");
  const todo = $("all");
  const h1 = $("h1");
  const h2 = $("h2");
  const vidrio = $("gls");
  const brillo = $("sw");
  const lineas = [...capa.querySelectorAll(".li-ln")];
  const manchas = [...capa.querySelectorAll(".li-dr")];

  function dibujar(t) {
    const s = kf(t, [[0, 1.12], [2.9, 1], [3.5, 1.09], [4.2, 1], [4.8, 1.06], [5.5, 1]]);
    const q = kf(t, [[2.9, 1], [3.6, 1.2], [4.3, 1], [4.9, 1.14], [5.6, 1]]);

    todo.setAttribute("transform", `translate(540 350) scale(${s}) translate(-540 -350)`);
    h1.setAttribute("transform", `translate(540 350) scale(${3 * (s + (q - s) * 0.5)})`);
    h2.setAttribute("transform", `translate(540 350) scale(${3 * q})`);

    const e = cl((q - s) / 0.05);
    h1.setAttribute("opacity", 0.1 * e);
    h2.setAttribute("opacity", 0.06 * e);

    lineas.forEach((p, i) => {
      const pc = i < 12 ? 0 : 1;
      const k = i % 12;
      const h = 1.35 * io(sg(t, 0.2 + pc * 0.25, 2.3 + pc * 0.25));
      const b = Math.min(1, h - k * 0.035);
      const a = Math.max(0, h - (k + 1) * 0.035);
      const o = Math.pow(1 - k / 12, 1.4) * (1 - sg(t, 2.1, 2.8));

      if (b <= a || o <= 0) {
        p.setAttribute("opacity", 0);
      } else {
        p.setAttribute("opacity", o);
        p.setAttribute("stroke-dasharray", `0 ${a} ${b - a} 2`);
      }
    });

    const aparece = ss(sg(t, 1.5, 3));
    vidrio.setAttribute("opacity", aparece);
    vidrioReal.style.opacity = String(aparece);
    vidrioReal.style.transform = `scale(${s})`;

    const d = 1 - ss(sg(t, 1.5, 6.4));
    manchas.forEach((g) => g.setAttribute("transform", `translate(${110 * d} ${130 * d})`));

    const w = ss(sg(t, 5.3, 7));
    brillo.setAttribute("transform", `translate(${180 + 760 * w} 350) rotate(28)`);
    brillo.setAttribute("opacity", 0.5 * Math.sin(Math.PI * w));
  }

  // El logo queda completo a los 2,9 s. Si la sesión ya se revisó,
  // se va; si no, la animación sigue hasta el final (7 s) y luego se va.
  const MINIMO = 2.9;
  const FINAL = 7.1;
  const inicio = performance.now();
  let saliendo = 0;

  const decidido = () => {
    const estado = document.body.dataset.acceso;
    return Boolean(estado) && estado !== "verificando";
  };

  // Al salir: si toca ingresar, el logo viaja a su lugar en el ingreso;
  // si la sesión ya está abierta, se desvanece sobre la caja.
  let destino = null;

  function prepararSalida(ahora) {
    saliendo = ahora;
    capa.classList.add("logo-inicio-saliendo");

    const objetivo = document.getElementById("ingreso-logo");
    const visible = objetivo && objetivo.getClientRects().length > 0 && document.body.dataset.acceso === "anonimo";
    if (!visible) return;

    objetivo.style.visibility = "hidden";
    const r = objetivo.getBoundingClientRect();
    const c = caja.getBoundingClientRect();
    // 1 unidad del logo = ancho/200 px en la animación, alto/162 px en el ingreso.
    destino = {
      objetivo,
      x: r.left + r.width / 2 - (c.left + c.width / 2),
      y: r.top + r.height / 2 - (c.top + c.height / 2),
      k: (r.height / 162) / (c.width / 200),
    };
  }

  function cuadro() {
    const ahora = performance.now();
    const t = Math.min((ahora - inicio) / 1000, FINAL);

    dibujar(t);

    if (!saliendo && ((t >= MINIMO && decidido()) || t >= FINAL)) {
      prepararSalida(ahora);
    }

    if (saliendo) {
      if (destino) {
        const p = ss(cl((ahora - saliendo) / 800));
        const k = 1 + (destino.k - 1) * p;
        caja.style.transform = `translate(${destino.x * p}px, ${destino.y * p}px) scale(${k})`;
        fondo.style.opacity = String(1 - ss(cl((ahora - saliendo - 250) / 550)));

        if (p >= 1) {
          destino.objetivo.style.visibility = "";
          capa.remove();
          return;
        }
      } else {
        const p = ss(cl((ahora - saliendo) / 600));
        capa.style.opacity = String(1 - p);
        caja.style.transform = `scale(${1 + 0.08 * p})`;

        if (p >= 1) {
          capa.remove();
          return;
        }
      }
    }

    window.requestAnimationFrame(cuadro);
  }

  try {
    dibujar(0);
    window.requestAnimationFrame(cuadro);
  } catch {
    capa.remove();
  }
})();
