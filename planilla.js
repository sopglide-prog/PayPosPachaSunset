/* =========================================================
   PAYPOS · ENTREGAS Y STOCK (Configuración)
   Misma tabla que "Control de caja": PRODUCTO | ENTREGAS | DEV. | UTI.
   + STOCK. Caja 1 y Caja 2 comparten la tabla de barra principal
   (solo Caja 1 escribe); Caja 3 y Caja 4 tienen la suya.
   UTI. = lo vendido por el sistema. STOCK = entregas − dev. − UTI.
   Depende de "db", window.payposAcceso y window.payposToast (script.js).
========================================================= */
(() => {
  const pagina = document.getElementById("pagina-configuracion");
  const cuerpo = document.getElementById("planilla-body");
  const cuerpoCombos = document.getElementById("planilla-combos-body");
  const aviso = document.getElementById("planilla-aviso");
  const barra = document.getElementById("planilla-barra");
  const fecha = document.getElementById("planilla-fecha");
  const vivo = document.getElementById("planilla-vivo");
  const pestanas = document.getElementById("planilla-grupos");
  const dialogo = document.getElementById("planilla-receta");
  const catalogo = document.getElementById("catalogo");

  if (!pagina || !cuerpo || !cuerpoCombos) return;

  const NOMBRES_GRUPO = {
    principal: "Principal (Caja 1 y 2)",
    caja3: "Cholet (Caja 3)",
    caja4: "VIP (Caja 4)",
  };

  let datos = null;
  let grupoElegido = null; // solo administradores pueden mirar otra barra
  let grupoPropio = null;
  let consultando = false;
  let ultimaFirma = "";
  const filas = new Map(); // producto_id -> { fila, entradas[], dev, uti, stock }
  const guardando = new Map(); // "id:campo" -> timeout

  window.payposStock = { mapa: new Map(), activa: false };

  function texto(etiqueta, clase, contenido) {
    const nodo = document.createElement(etiqueta);
    if (clase) nodo.className = clase;
    nodo.textContent = contenido ?? "";
    return nodo;
  }

  function valorCasilla(valor) {
    return valor === null || valor === undefined ? "" : String(valor);
  }

  function claseStock(celda, stock) {
    celda.classList.toggle("stock-cero", Boolean(datos?.activa) && stock <= 0);
    celda.classList.toggle("stock-bajo", Boolean(datos?.activa) && stock > 0 && stock <= 2);
  }

  function puedeEditar() {
    return Boolean(datos?.puede_editar);
  }

  /* ---------- tabla de productos ---------- */
  function crearFila(producto) {
    const fila = document.createElement("tr");
    fila.dataset.productoId = producto.id;

    const nombre = texto("td", "prod-col", producto.nombre);
    nombre.title = producto.nombre;

    const celdaEntregas = document.createElement("td");
    const multi = document.createElement("div");
    multi.className = "multi-cont";
    const entradas = [];

    for (let i = 0; i < 5; i += 1) {
      const entrada = document.createElement("input");
      entrada.type = "number";
      entrada.inputMode = "numeric";
      entrada.min = "0";
      entrada.max = "9999";
      entrada.className = "input-entrega";
      entrada.dataset.campo = `e${i + 1}`;
      entrada.setAttribute("aria-label", `${producto.nombre} · entrega ${i + 1}`);
      multi.append(entrada);
      entradas.push(entrada);
    }
    celdaEntregas.append(multi);

    const celdaDev = document.createElement("td");
    const dev = document.createElement("input");
    dev.type = "number";
    dev.inputMode = "numeric";
    dev.min = "0";
    dev.max = "9999";
    dev.className = "input-dev";
    dev.dataset.campo = "dev";
    dev.setAttribute("aria-label", `${producto.nombre} · devolución`);
    celdaDev.append(dev);

    const uti = texto("td", "td-uti", "");
    const stock = texto("td", "td-stock", "");

    fila.append(nombre, celdaEntregas, celdaDev, uti, stock);

    [...entradas, dev].forEach((entrada) => {
      entrada.addEventListener("input", () => programarGuardado(producto.id, entrada));
      entrada.addEventListener("change", () => programarGuardado(producto.id, entrada, 0));
      entrada.addEventListener("keydown", (evento) => {
        if (evento.key === "Enter") {
          evento.preventDefault();
          moverFoco(entrada, evento.shiftKey ? -1 : 1);
        }
      });
    });

    return { fila, entradas, dev, uti, stock };
  }

  // Enter baja a la misma casilla de la fila siguiente (como planilla)
  function moverFoco(entrada, paso) {
    const fila = entrada.closest("tr");
    const campo = entrada.dataset.campo;
    let destino = paso > 0 ? fila.nextElementSibling : fila.previousElementSibling;
    while (destino) {
      const siguiente = destino.querySelector(`input[data-campo="${campo}"]`);
      if (siguiente) {
        siguiente.focus();
        siguiente.select?.();
        return;
      }
      destino = paso > 0 ? destino.nextElementSibling : destino.previousElementSibling;
    }
  }

  function pintarProductos() {
    const productos = datos?.productos || [];
    const ids = new Set(productos.map((p) => p.id));

    for (const [id, refs] of filas) {
      if (!ids.has(id)) {
        refs.fila.remove();
        filas.delete(id);
      }
    }

    const fragmento = document.createDocumentFragment();
    productos.forEach((producto) => {
      let refs = filas.get(producto.id);
      if (!refs) {
        refs = crearFila(producto);
        filas.set(producto.id, refs);
      }

      const editable = puedeEditar();
      refs.entradas.forEach((entrada, i) => {
        entrada.readOnly = !editable;
        entrada.tabIndex = editable ? 0 : -1;
        if (document.activeElement !== entrada && !guardando.has(`${producto.id}:${entrada.dataset.campo}`)) {
          entrada.value = valorCasilla(producto.e?.[i]);
        }
      });
      refs.dev.readOnly = !editable;
      refs.dev.tabIndex = editable ? 0 : -1;
      if (document.activeElement !== refs.dev && !guardando.has(`${producto.id}:dev`)) {
        refs.dev.value = valorCasilla(producto.dev);
      }

      refs.uti.textContent = producto.uti ? String(producto.uti) : "";
      const hayMovimiento = producto.e?.some((v) => v) || producto.uti || producto.dev;
      refs.stock.textContent = hayMovimiento ? String(producto.stock) : "";
      claseStock(refs.stock, producto.stock);

      fragmento.append(refs.fila);
    });
    cuerpo.replaceChildren(fragmento);
  }

  /* ---------- tabla de combos ---------- */
  function pintarCombos() {
    const fragmento = document.createDocumentFragment();
    (datos?.combos || []).forEach((combo) => {
      const fila = document.createElement("tr");
      const nombre = texto("td", "prod-col", combo.nombre);
      nombre.title = combo.nombre;

      const lleva = combo.receta.length
        ? combo.receta.map((r) => `${r.cantidad > 1 ? r.cantidad + "× " : ""}${r.nombre}`).join(" + ")
        : "Sin receta";
      const celdaLleva = texto("td", "td-lleva", lleva);
      celdaLleva.title = lleva;

      const stock = texto("td", "td-stock", datos.activa && combo.receta.length ? String(combo.stock ?? 0) : "");
      claseStock(stock, combo.stock ?? 0);

      fila.append(nombre, celdaLleva, stock);

      if (datos.es_admin) {
        fila.classList.add("combo-editable");
        fila.title = "Toca para cambiar qué lleva este combo";
        fila.addEventListener("click", () => abrirReceta(combo));
      }
      fragmento.append(fila);
    });
    cuerpoCombos.replaceChildren(fragmento);
  }

  /* ---------- cabecera ---------- */
  function pintarCabecera() {
    barra.textContent = NOMBRES_GRUPO[datos.grupo] || datos.grupo;
    fecha.textContent = new Intl.DateTimeFormat("es-BO", {
      day: "2-digit", month: "2-digit", year: "numeric", timeZone: "America/La_Paz",
    }).format(new Date());

    if (!datos.activa) {
      aviso.textContent = puedeEditar()
        ? "Carga las entregas en la tabla. Desde la primera entrega, el sistema descuenta lo vendido y no deja vender sin stock."
        : "Todavía no se cargaron entregas para esta barra. Mientras tanto las ventas no se bloquean.";
    } else {
      aviso.textContent = puedeEditar()
        ? "Se guarda solo al escribir. Las ventas se descuentan en vivo; sin stock no se puede vender."
        : datos.grupo === "principal" && datos.caja_numero === 2
          ? "Las entregas se cargan en Caja 1. Aquí las ves en vivo."
          : "Vista en vivo de esta barra.";
    }
    aviso.dataset.tono = datos.activa ? "ok" : "info";

    if (datos.es_admin && Array.isArray(datos.grupos)) {
      pestanas.hidden = false;
      const orden = ["principal", "caja3", "caja4"].filter((g) => datos.grupos.includes(g));
      pestanas.replaceChildren(
        ...orden.map((g) => {
          const boton = texto("button", "planilla-grupo", NOMBRES_GRUPO[g] || g);
          boton.type = "button";
          boton.setAttribute("role", "tab");
          boton.setAttribute("aria-selected", String(g === datos.grupo));
          boton.addEventListener("click", () => {
            grupoElegido = g;
            ultimaFirma = "";
            consultar();
          });
          return boton;
        }),
      );
    } else {
      pestanas.hidden = true;
    }
  }

  /* ---------- stock visible al vender (tarjetas de Inicio) ---------- */
  function actualizarMapaVenta(info) {
    const mapa = new Map();
    if (info?.activa) {
      (info.productos || []).forEach((p) => mapa.set(p.id, Math.max(0, Number(p.stock) || 0)));
      (info.combos || []).forEach((c) => {
        if (c.receta?.length) mapa.set(c.id, Math.max(0, Number(c.stock) || 0));
      });
    }
    window.payposStock = { mapa, activa: Boolean(info?.activa) };
    marcarTarjetas();
  }

  function marcarTarjetas() {
    if (!catalogo) return;
    const { mapa, activa } = window.payposStock;
    catalogo.querySelectorAll("article.producto[data-producto-id]").forEach((tarjeta) => {
      const id = tarjeta.dataset.productoId;
      let insignia = tarjeta.querySelector(".producto-stock-insignia");
      if (!activa || !mapa.has(id)) {
        insignia?.remove();
        tarjeta.classList.remove("producto-sin-stock");
        return;
      }
      const stock = mapa.get(id);
      if (!insignia) {
        insignia = document.createElement("span");
        insignia.className = "producto-stock-insignia";
        (tarjeta.querySelector(".producto-escena") || tarjeta).append(insignia);
      }
      const textoStock = stock > 0 ? `Stock ${stock}` : "Sin stock";
      if (insignia.textContent !== textoStock) insignia.textContent = textoStock;
      insignia.dataset.nivel = stock <= 0 ? "cero" : stock <= 2 ? "bajo" : "ok";
      tarjeta.classList.toggle("producto-sin-stock", stock <= 0);
    });
  }

  // Sin stock: no se agrega al pedido (el servidor también lo bloquea)
  function bloquearSinStock(evento) {
    if (evento.type === "keydown" && evento.key !== "Enter" && evento.key !== " ") return;
    const tarjeta = evento.target.closest?.("article.producto[data-producto-id]");
    if (!tarjeta) return;
    const { mapa, activa } = window.payposStock;
    const id = tarjeta.dataset.productoId;
    if (activa && mapa.has(id) && mapa.get(id) <= 0) {
      evento.stopImmediatePropagation();
      evento.preventDefault();
      window.payposToast?.("Sin stock. Pide una entrega antes de vender este producto.");
    }
  }
  catalogo?.addEventListener("click", bloquearSinStock, true);
  catalogo?.addEventListener("keydown", bloquearSinStock, true);

  if (catalogo) {
    new MutationObserver(() => marcarTarjetas()).observe(catalogo, { childList: true });
  }

  /* ---------- consultar y guardar ---------- */
  async function consultar() {
    const acceso = window.payposAcceso;
    if (!acceso?.caja?.id) actualizarMapaVenta(null);
    if (consultando || typeof db === "undefined" || !db || !acceso?.usuarioId || !acceso?.caja?.id) return;
    consultando = true;
    try {
      // 1) Barra propia: da el stock para vender.
      const propio = await db.rpc("pos_planilla_ver", {});
      if (propio.error) throw propio.error;
      grupoPropio = propio.data.grupo;
      actualizarMapaVenta(propio.data);

      // 2) Un administrador puede mirar otra barra en Configuración.
      let data = propio.data;
      if (grupoElegido && grupoElegido !== grupoPropio) {
        const otro = await db.rpc("pos_planilla_ver", { p_grupo: grupoElegido });
        if (otro.error) throw otro.error;
        data = otro.data;
      }
      datos = data;

      const firma = JSON.stringify([data.grupo, data.activa, data.puede_editar, data.productos, data.combos]);
      if (firma !== ultimaFirma) {
        ultimaFirma = firma;
        pintarCabecera();
        pintarProductos();
        pintarCombos();
      }
      vivo.textContent = "En vivo";
      vivo.dataset.estado = "ok";
    } catch (error) {
      console.warn("PayPos · planilla:", error);
      vivo.textContent = "Sin conexión";
      vivo.dataset.estado = "error";
    } finally {
      consultando = false;
    }
  }

  function programarGuardado(productoId, entrada, espera = 450) {
    if (!puedeEditar()) return;
    const clave = `${productoId}:${entrada.dataset.campo}`;
    clearTimeout(guardando.get(clave));
    guardando.set(clave, setTimeout(() => guardar(productoId, entrada, clave), espera));
  }

  async function guardar(productoId, entrada, clave) {
    const crudo = entrada.value.trim();
    const valor = crudo === "" ? null : Math.trunc(Number(crudo));
    if (valor !== null && (!Number.isFinite(valor) || valor < 0 || valor > 9999)) {
      entrada.classList.add("input-error");
      guardando.delete(clave);
      return;
    }
    entrada.classList.remove("input-error");
    entrada.classList.add("input-guardando");
    try {
      const { data, error } = await db.rpc("pos_planilla_guardar", {
        p_producto_id: productoId,
        p_campo: entrada.dataset.campo,
        p_valor: valor,
      });
      if (error) throw error;
      const refs = filas.get(productoId);
      if (refs && data) {
        refs.stock.textContent = String(data.stock);
        claseStock(refs.stock, data.stock);
      }
    } catch (error) {
      entrada.classList.add("input-error");
      window.payposToast?.(error?.message || "No se pudo guardar la entrega.");
    } finally {
      entrada.classList.remove("input-guardando");
      guardando.delete(clave);
      ultimaFirma = "";
      consultar();
    }
  }

  /* ---------- receta de combos (administradores) ---------- */
  let comboEditando = null;
  const lineasReceta = document.getElementById("planilla-receta-lineas");
  const errorReceta = document.getElementById("planilla-receta-error");

  function lineaReceta(productoId = "", cantidad = 1) {
    const linea = document.createElement("div");
    linea.className = "planilla-receta-linea";
    const select = document.createElement("select");
    select.append(new Option("Elige un producto…", ""));
    (datos?.productos || []).forEach((p) => select.append(new Option(p.nombre, p.id)));
    select.value = productoId;
    const cant = document.createElement("input");
    cant.type = "number";
    cant.min = "1";
    cant.max = "20";
    cant.value = String(cantidad);
    cant.setAttribute("aria-label", "Cantidad");
    const quitar = texto("button", "planilla-receta-quitar", "×");
    quitar.type = "button";
    quitar.setAttribute("aria-label", "Quitar");
    quitar.addEventListener("click", () => linea.remove());
    linea.append(select, cant, quitar);
    return linea;
  }

  function abrirReceta(combo) {
    if (!dialogo?.showModal) return;
    comboEditando = combo;
    document.getElementById("planilla-receta-titulo").textContent = combo.nombre;
    errorReceta.textContent = "";
    lineasReceta.replaceChildren(
      ...(combo.receta.length ? combo.receta.map((r) => lineaReceta(r.producto_id, r.cantidad)) : [lineaReceta()]),
    );
    dialogo.showModal();
  }

  document.getElementById("planilla-receta-agregar")?.addEventListener("click", () => {
    lineasReceta.append(lineaReceta());
  });
  document.getElementById("planilla-receta-cancelar")?.addEventListener("click", () => dialogo.close());
  document.getElementById("planilla-receta-form")?.addEventListener("submit", async (evento) => {
    evento.preventDefault();
    const items = [...lineasReceta.querySelectorAll(".planilla-receta-linea")]
      .map((l) => ({ producto_id: l.querySelector("select").value, cantidad: Number(l.querySelector("input").value) }))
      .filter((i) => i.producto_id && i.cantidad >= 1 && i.cantidad <= 20);
    if (!items.length) {
      errorReceta.textContent = "Agrega al menos un producto.";
      return;
    }
    try {
      const { error } = await db.rpc("pos_combo_receta_guardar", { p_combo_id: comboEditando.id, p_items: items });
      if (error) throw error;
      dialogo.close();
      window.payposToast?.("Receta guardada.");
      ultimaFirma = "";
      consultar();
    } catch (error) {
      errorReceta.textContent = error?.message || "No se pudo guardar.";
    }
  });

  /* ---------- en vivo ---------- */
  function visible() {
    return !pagina.hidden && document.visibilityState === "visible";
  }

  setInterval(() => {
    if (document.visibilityState !== "visible") return;
    // En Configuración: cada 2 s. En el resto: cada 6 s (para el stock de las tarjetas).
    if (visible() || Date.now() % 6000 < 2000) consultar();
  }, 2000);

  let cajaAnterior = null;
  setInterval(() => {
    const caja = window.payposAcceso?.caja?.id || null;
    if (caja !== cajaAnterior) {
      cajaAnterior = caja;
      datos = null;
      grupoElegido = null;
      ultimaFirma = "";
      filas.clear();
      cuerpo.replaceChildren();
      cuerpoCombos.replaceChildren();
      consultar();
    }
  }, 1000);

  document.addEventListener("paypos:ventas-actualizadas", () => consultar());
  document.addEventListener("paypos:turno-cambiado", () => consultar());
})();
