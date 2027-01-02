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

    vidrio.setAttribute("opacity", ss(sg(t, 1.5, 3)));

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
  const svg = capa.querySelector(".logo-inicio-svg");
  let saliendo = 0;

  const decidido = () => {
    const estado = document.body.dataset.acceso;
    return Boolean(estado) && estado !== "verificando";
  };

  function cuadro() {
    const ahora = performance.now();
    const t = Math.min((ahora - inicio) / 1000, FINAL);

    dibujar(t);

    if (!saliendo && ((t >= MINIMO && decidido()) || t >= FINAL)) {
      saliendo = ahora;
      capa.classList.add("logo-inicio-saliendo");
    }

    if (saliendo) {
      // Se desvanece en 0,6 s mientras crece un poco.
      const p = ss(cl((ahora - saliendo) / 600));
      capa.style.opacity = String(1 - p);
      svg.style.transform = `scale(${1 + 0.08 * p})`;

      if (p >= 1) {
        capa.remove();
        return;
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
