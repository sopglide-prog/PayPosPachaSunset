/* =========================================================
   PAYPOS · CONTROL DE CAJA Y SUMINISTROS (Configuración)
   Mismo diseño que la planilla original de Pacha:
     - PRODUCTO | ENTREGAS (5) | DEV. | UTI.   (UTI. = entregas − dev.)
     - VENTAS DIRECTAS | PRECIO | CANT. | TOTAL (lo vendido en el POS)
     - DETALLE VENTAS (COMBOS Y OTROS) | CANT. | PRECIO | SUBTOTAL
       + DESCUENTO, TOTAL PLATA REAL, TOTAL Producto y ESTADO
   Caja 1 y Caja 2 comparten la barra principal (solo Caja 1 escribe);
   Caja 3 y Caja 4 tienen la suya. El stock (entregas − dev. − vendido)
   se ve en las tarjetas de Inicio y bloquea la venta cuando llega a 0.
   Depende de "db", window.payposAcceso y window.payposToast (script.js).
========================================================= */
(() => {
  const $ = (id) => document.getElementById(id);

  const pagina = $("pagina-configuracion");
  const cuerpo = $("planilla-body");
  const cuerpoDirectas = $("planilla-directas-body");
  const cuerpoResumen = $("planilla-resumen-body");
  const aviso = $("planilla-aviso");
  const vivo = $("planilla-vivo");
  const pestanas = $("planilla-grupos");
  const campoCajero = $("planilla-cajero");
  const campoBarra = $("planilla-barra");
  const campoFecha = $("planilla-fecha");
  const campoDescuento = $("planilla-descuento");
  const campoPlata = $("planilla-plata-real");
  const celdaTotal = $("planilla-gran-total");
  const celdaEstado = $("planilla-estado");
  const dialogo = $("planilla-receta");
  const catalogo = $("catalogo");

  if (!pagina || !cuerpo || !cuerpoDirectas || !cuerpoResumen) return;

  const NOMBRES_GRUPO = {
    principal: "Principal (Caja 1 y 2)",
    caja3: "Cholet (Caja 3)",
    caja4: "VIP (Caja 4)",
  };
  const BARRA_CORTA = { principal: "Caja 1 y 2", caja3: "Caja 3", caja4: "Caja 4" };
  const CATEGORIAS_DIRECTAS = ["Cócteles", "Shots", "Vasos de casa", "Sin alcohol", "Otros"];

  let datos = null;
  let grupoElegido = null; // solo administradores pueden mirar otra barra
  let grupoPropio = null;
  let consultando = false;
  let ultimaFirma = "";
  const filas = new Map(); // producto_id -> { fila, entradas[], dev, uti }
  const guardando = new Map(); // "id:campo" -> timeout

  window.payposStock = { mapa: new Map(), activa: false };

  function texto(etiqueta, clase, contenido) {
    const nodo = document.createElement(etiqueta);
    if (clase) nodo.className = clase;
    nodo.textContent = contenido ?? "";
    return nodo;
  }

  const valorCasilla = (v) => (v === null || v === undefined ? "" : String(v));
  const puedeEditar = () => Boolean(datos?.puede_editar);
  const numero = (v) => Number(v) || 0;

  function hoy() {
    return new Intl.DateTimeFormat("es-BO", {
      day: "2-digit", month: "2-digit", year: "numeric", timeZone: "America/La_Paz",
    }).format(new Date());
  }

  function leerLocal(clave) {
    try { return localStorage.getItem(clave); } catch { return null; }
  }
  function guardarLocal(clave, valor) {
    try { valor === "" || valor === null ? localStorage.removeItem(clave) : localStorage.setItem(clave, valor); } catch { /* sin almacenamiento */ }
  }
  const clavePlata = () => `paypos_plata_real_${datos?.grupo || ""}_${hoy()}`;

  /* ---------- tabla PRODUCTO | ENTREGAS | DEV. | UTI. ---------- */
  function crearFila(producto) {
    const fila = document.createElement("tr");
    fila.dataset.productoId = producto.id;

    const nombre = texto("td", "prod-col", producto.nombre);

    const celdaEntregas = document.createElement("td");
    const multi = document.createElement("div");
    multi.className = "multi-cont";
    const entradas = [];
    for (let i = 0; i < 5; i += 1) {
      const entrada = document.createElement("input");
      // Sin inputMode "numeric" ni min: así el teclado deja poner "-" (ej. -2)
      entrada.type = "number";
      entrada.className = "input-entrega";
      entrada.dataset.campo = `e${i + 1}`;
      entrada.setAttribute("aria-label", `${producto.nombre} · entrega ${i + 1}`);
      multi.append(entrada);
      entradas.push(entrada);
    }
    celdaEntregas.append(multi);

    const celdaDev = document.createElement("td");
    celdaDev.className = "td-dev";
    const dev = document.createElement("input");
    dev.type = "number";
    dev.inputMode = "numeric";
    dev.min = "0";
    dev.className = "input-dev";
    dev.dataset.campo = "dev";
    dev.setAttribute("aria-label", `${producto.nombre} · devolución`);
    celdaDev.append(dev);

    const uti = texto("td", "td-uti", "");

    fila.append(nombre, celdaEntregas, celdaDev, uti);

    [...entradas, dev].forEach((entrada) => {
      entrada.addEventListener("input", () => {
        calcularUti(producto.id);
        programarGuardado(producto.id, entrada);
      });
      entrada.addEventListener("change", () => programarGuardado(producto.id, entrada, 0));
      entrada.addEventListener("keydown", (evento) => {
        if (evento.key === "Enter") {
          evento.preventDefault();
          moverFoco(entrada, evento.shiftKey ? -1 : 1);
        }
      });
    });

    return { fila, nombre, entradas, dev, uti };
  }

  // Igual que el original: UTI. = suma de entregas − devolución
  function calcularUti(productoId) {
    const refs = filas.get(productoId);
    if (!refs) return;
    let entregado = 0;
    let hay = false;
    refs.entradas.forEach((e) => {
      if (e.value !== "") { entregado += numero(e.value); hay = true; }
    });
    const devolucion = numero(refs.dev.value);
    refs.uti.textContent = !hay && refs.dev.value === "" ? "" : String(Math.max(0, entregado - devolucion));
  }

  // Enter baja a la misma casilla de la fila siguiente
  function moverFoco(entrada, paso) {
    const campo = entrada.dataset.campo;
    let destino = paso > 0 ? entrada.closest("tr").nextElementSibling : entrada.closest("tr").previousElementSibling;
    while (destino) {
      const siguiente = destino.querySelector(`input[data-campo="${campo}"]`);
      if (siguiente) {
        // Sin salto: solo mueve la pantalla lo justo si la casilla quedó fuera de vista
        siguiente.focus({ preventScroll: true });
        siguiente.select?.();
        mostrarSinSalto(siguiente);
        return;
      }
      destino = paso > 0 ? destino.nextElementSibling : destino.previousElementSibling;
    }
  }

  function mostrarSinSalto(entrada) {
    const caja = entrada.getBoundingClientRect();
    const alto = window.visualViewport?.height || window.innerHeight;
    const margen = 90;
    if (caja.top < margen) window.scrollBy({ top: caja.top - margen, behavior: "instant" });
    else if (caja.bottom > alto - margen) window.scrollBy({ top: caja.bottom - (alto - margen), behavior: "instant" });
  }

  // Pone las filas en orden sin sacarlas de la tabla: así la casilla donde
  // escribes no pierde el foco y la tabla no salta.
  function ordenarFilas(contenedor, filasNuevas) {
    filasNuevas.forEach((fila, i) => {
      const actual = contenedor.children[i];
      if (actual !== fila) contenedor.insertBefore(fila, actual || null);
    });
    while (contenedor.children.length > filasNuevas.length) contenedor.lastElementChild.remove();
  }

  // Cambia el contenido de una tabla solo si de verdad cambió algo
  function reemplazarSiCambia(contenedor, fragmento) {
    const nuevo = [...fragmento.childNodes].map((n) => n.outerHTML).join("");
    if (contenedor.dataset.firma === nuevo) return false;
    contenedor.dataset.firma = nuevo;
    contenedor.replaceChildren(fragmento);
    return true;
  }

  function pintarProductos() {
    const productos = datos?.productos || [];
    const ids = new Set(productos.map((p) => p.id));
    for (const [id, refs] of filas) {
      if (!ids.has(id)) { refs.fila.remove(); filas.delete(id); }
    }

    const editable = puedeEditar();
    const orden = [];
    productos.forEach((producto) => {
      let refs = filas.get(producto.id);
      if (!refs) { refs = crearFila(producto); filas.set(producto.id, refs); }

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
      calcularUti(producto.id);

      // El stock no tiene columna en la planilla original: se ve al pasar el mouse
      const sinStock = datos.activa && numero(producto.stock) <= 0;
      refs.fila.classList.toggle("fila-sin-stock", sinStock);
      refs.nombre.title = datos.activa ? `${producto.nombre} · Stock: ${producto.stock} (vendido ${producto.uti})` : producto.nombre;

      orden.push(refs.fila);
    });
    ordenarFilas(cuerpo, orden);
  }

  /* ---------- VENTAS DIRECTAS ---------- */
  function pintarDirectas() {
    const items = (datos?.catalogo || [])
      .filter((p) => CATEGORIAS_DIRECTAS.includes(p.categoria))
      .sort((a, b) => CATEGORIAS_DIRECTAS.indexOf(a.categoria) - CATEGORIAS_DIRECTAS.indexOf(b.categoria) || a.nombre.localeCompare(b.nombre, "es"));

    const fragmento = document.createDocumentFragment();
    items.forEach((v) => {
      const fila = document.createElement("tr");
      const precio = texto("td", "", `${numero(v.precio)} Bs`);
      precio.style.width = "50px";
      precio.style.background = "#f9f9f9";
      const total = texto("td", "", v.cant ? `${numero(v.subtotal)} Bs` : "");
      total.style.textAlign = "center";
      total.style.fontWeight = "bold";
      fila.append(
        texto("td", "prod-col", v.nombre),
        precio,
        texto("td", "td-cant-directa", v.cant ? String(v.cant) : ""),
        total,
      );
      fila.firstChild.title = v.nombre;
      fragmento.append(fila);
    });
    reemplazarSiCambia(cuerpoDirectas, fragmento);
  }

  /* ---------- DETALLE VENTAS (COMBOS Y OTROS) + totales ---------- */
  function pintarResumen() {
    const catalogoDatos = datos?.catalogo || [];
    const porId = new Map(catalogoDatos.map((p) => [p.id, p]));

    // Como el original: botellas que son base de un combo no van sueltas
    // (salvo que el POS haya vendido la botella sola).
    const bases = new Set();
    (datos?.combos || []).forEach((c) =>
      c.receta.forEach((r) => { if (r.categoria === "Botellas") bases.add(r.producto_id); }),
    );

    const filasResumen = [
      ...(datos?.combos || []).map((c) => ({ ...porId.get(c.id), combo: c })).filter((c) => c.id),
      ...(datos?.productos || [])
        .map((p) => porId.get(p.id))
        .filter((p) => p && (!bases.has(p.id) || p.cant > 0)),
    ];

    const fragmento = document.createDocumentFragment();
    filasResumen.forEach((item) => {
      const fila = document.createElement("tr");
      fila.append(
        texto("td", "", item.nombre),
        texto("td", "c-cant", item.cant ? String(item.cant) : ""),
        texto("td", "", String(numero(item.precio))),
        texto("td", "c-sub", item.cant ? String(numero(item.subtotal)) : ""),
      );
      if (item.combo) {
        const lleva = item.combo.receta.length
          ? item.combo.receta.map((r) => `${r.cantidad > 1 ? r.cantidad + "× " : ""}${r.nombre}`).join(" + ")
          : "sin receta";
        fila.title = `Lleva: ${lleva}${datos.activa ? ` · Stock: ${item.combo.stock ?? 0}` : ""}`;
        if (datos.es_admin) {
          fila.classList.add("combo-editable");
          fila.title += " · Toca para cambiar qué lleva";
          fila.addEventListener("click", () => abrirReceta(item.combo));
        }
      }
      fragmento.append(fila);
    });
    cuerpoResumen.replaceChildren(fragmento);

    // TOTAL Producto = todo lo vendido en el POS − descuentos
    const bruto = catalogoDatos.reduce((suma, p) => suma + numero(p.subtotal), 0);
    const descuento = numero(datos?.descuento_bs);
    const total = Math.max(0, bruto - descuento);
    campoDescuento.value = descuento ? String(descuento) : "";
    celdaTotal.textContent = total > 0 ? `${total} ` : "";
    celdaTotal.dataset.total = String(total);
    mostrarEstado(false);
  }

  function mostrarEstado(avisar) {
    const plata = numero(campoPlata.value);
    const total = numero(celdaTotal.dataset.total);
    celdaEstado.replaceChildren();
    if (!campoPlata.value || plata === 0) return;

    const cajero = campoCajero.value.trim() || "Cajero";
    const span = document.createElement("span");
    let mensaje;
    if (plata === total) {
      span.style.color = "green";
      span.textContent = "CUADRA ✔";
      mensaje = `¡Felicidades ${cajero}! Cuadraste a la perfección.`;
    } else if (plata > total) {
      const dif = plata - total;
      span.style.color = "orange";
      span.textContent = `SOBRANTE  (+${dif} Bs)`;
      mensaje = `No es preocupante ${cajero}, tienes sobrante de ${dif} Bs.`;
    } else {
      const dif = total - plata;
      span.style.color = "red";
      span.textContent = `FALTANTE  (${dif} Bs)`;
      mensaje = `Qué mal ${cajero}, tienes un faltante de ${dif} Bs.`;
    }
    celdaEstado.append(span);
    if (avisar) window.payposToast?.(mensaje);
  }

  campoPlata?.addEventListener("input", () => guardarLocal(clavePlata(), campoPlata.value.trim()));
  campoPlata?.addEventListener("change", () => mostrarEstado(true));
  campoCajero?.addEventListener("input", () => guardarLocal("paypos_planilla_cajero", campoCajero.value));

  /* ---------- cabecera ---------- */
  function pintarCabecera() {
    campoBarra.value = BARRA_CORTA[datos.grupo] || datos.grupo;
    campoFecha.value = hoy();
    if (document.activeElement !== campoCajero && !campoCajero.value) {
      const guardado = leerLocal("paypos_planilla_cajero");
      campoCajero.value = guardado ?? String(datos.caja_nombre || "").replace(/^caja\s*\d+\s*/i, "");
    }
    if (document.activeElement !== campoPlata) {
      campoPlata.value = leerLocal(clavePlata()) || "";
    }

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

  /* ---------- Generar PDF (imprime solo la hoja) ---------- */
  $("planilla-pdf")?.addEventListener("click", () => {
    const titulo = document.title;
    const limpiar = (t) => String(t || "").replace(/\s+/g, "_").replace(/[\/\\:*?"<>|]/g, "");
    document.title = ["caja", limpiar(campoBarra.value), limpiar(campoFecha.value)].filter(Boolean).join("_");
    document.body.classList.add("imprimir-planilla");
    const terminar = () => {
      document.body.classList.remove("imprimir-planilla");
      document.title = titulo;
      window.removeEventListener("afterprint", terminar);
    };
    window.addEventListener("afterprint", terminar);
    window.print();
    setTimeout(terminar, 1500);
  });

  /* ---------- stock visible al vender (tarjetas de Inicio) ---------- */
  function actualizarMapaVenta(info) {
    const mapa = new Map();
    if (info?.activa) {
      (info.productos || []).forEach((p) => mapa.set(p.id, Math.max(0, numero(p.stock))));
      (info.combos || []).forEach((c) => {
        if (c.receta?.length) mapa.set(c.id, Math.max(0, numero(c.stock)));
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
  if (catalogo) new MutationObserver(() => marcarTarjetas()).observe(catalogo, { childList: true });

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

      const firma = JSON.stringify([data.grupo, data.activa, data.puede_editar, data.productos, data.combos, data.catalogo, data.descuento_bs]);
      if (firma !== ultimaFirma) {
        ultimaFirma = firma;
        pintarCabecera();
        pintarProductos();
        pintarDirectas();
        pintarResumen();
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
    if (crudo === "-") { guardando.delete(clave); return; } // todavía escribiendo
    const minimo = entrada.dataset.campo === "dev" ? 0 : -9999; // entregas pueden ser negativas
    if (valor !== null && (!Number.isFinite(valor) || valor < minimo || valor > 9999)) {
      entrada.classList.add("input-error");
      guardando.delete(clave);
      return;
    }
    entrada.classList.remove("input-error");
    entrada.classList.add("input-guardando");
    try {
      const { error } = await db.rpc("pos_planilla_guardar", {
        p_producto_id: productoId,
        p_campo: entrada.dataset.campo,
        p_valor: valor,
      });
      if (error) throw error;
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
  const lineasReceta = $("planilla-receta-lineas");
  const errorReceta = $("planilla-receta-error");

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
    $("planilla-receta-titulo").textContent = combo.nombre;
    errorReceta.textContent = "";
    lineasReceta.replaceChildren(
      ...(combo.receta.length ? combo.receta.map((r) => lineaReceta(r.producto_id, r.cantidad)) : [lineaReceta()]),
    );
    dialogo.showModal();
  }

  $("planilla-receta-agregar")?.addEventListener("click", () => lineasReceta.append(lineaReceta()));
  $("planilla-receta-cancelar")?.addEventListener("click", () => dialogo.close());
  $("planilla-receta-form")?.addEventListener("submit", async (evento) => {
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
  const enPantalla = () => !pagina.hidden && document.visibilityState === "visible";
  let ultimoFondo = 0;
  setInterval(() => {
    if (document.visibilityState !== "visible") return;
    // En Configuración: cada 2 s. En el resto: cada 6 s (stock de las tarjetas).
    if (enPantalla() || Date.now() - ultimoFondo >= 6000) {
      ultimoFondo = Date.now();
      consultar();
    }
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
      cuerpoDirectas.replaceChildren();
      delete cuerpoDirectas.dataset.firma;
      cuerpoResumen.replaceChildren();
      consultar();
    }
  }, 1000);

  // Con la rueda del mouse o el touchpad encima de una casilla con número,
  // la página baja/sube normal y no cambia el número sin querer.
  cuerpo.addEventListener("wheel", (evento) => {
    const entrada = evento.target.closest?.("input[type=number]");
    if (entrada && document.activeElement === entrada) entrada.blur();
  }, { passive: true });

  document.addEventListener("paypos:ventas-actualizadas", () => consultar());
  document.addEventListener("paypos:turno-cambiado", () => consultar());
})();
