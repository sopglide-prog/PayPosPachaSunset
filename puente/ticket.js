// Arma la comanda de PayPos Pacha Sunset en comandos ESC/POS
// (Epson TM y compatibles, papel de 80 mm). Mismo contenido que el ticket de la página:
// logo, caja, fecha, orden, pago, productos, "PRODUCTO A ENTREGAR" y nota.

import { LOGO } from './logo.js';

let W = 48;      // columnas por línea (80 mm, fuente A = 48; si sale cortado usa 42)
let ACC = true;  // true: imprime acentos y ñ (tabla WPC1252); false: sin acentos

const sinAcentos = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '');

function limpio(s) {
  let t = String(s ?? '')
    .replace(/[Ōō]/g, (c) => (c === 'Ō' ? 'O' : 'o'))
    .replace(/[–—]/g, '-')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[•·]/g, '-')
    .replace(/\r/g, '');
  if (!ACC) t = sinAcentos(t);
  return t.replace(ACC ? /[^\x20-\x7E\n -ÿ]/g : /[^\x20-\x7E\n]/g, '');
}

function cortar(s, ancho = W) {
  const lineas = [];
  for (const parrafo of limpio(s).split('\n')) {
    let linea = '';
    for (const palabra of parrafo.split(/\s+/).filter(Boolean)) {
      if (!linea) linea = palabra;
      else if ((linea + ' ' + palabra).length <= ancho) linea += ' ' + palabra;
      else { lineas.push(linea); linea = palabra; }
      while (linea.length > ancho) { lineas.push(linea.slice(0, ancho)); linea = linea.slice(ancho); }
    }
    lineas.push(linea);
  }
  return lineas.length ? lineas : [''];
}

function fechaTexto(valor) {
  const fecha = new Date(valor ?? Date.now());
  if (Number.isNaN(fecha.getTime())) return 'FECHA NO DISPONIBLE';
  return new Intl.DateTimeFormat('es-BO', {
    timeZone: 'America/La_Paz', day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(fecha).replace(',', '');
}

const ETIQUETAS = { efectivo: 'EFECTIVO', qr: 'QR', tarjeta: 'TARJETA' };
const ABREVIADAS = { efectivo: 'EFEC', qr: 'QR', tarjeta: 'TARJ' };

// Igual que la página: "EFECTIVO", o "EFEC-50 QR-30" si es mixto
function pagoTexto(pagos) {
  const importes = new Map();
  for (const pago of Array.isArray(pagos) ? pagos : []) {
    const metodo = String(pago?.metodo || '').trim().toLowerCase();
    const monto = Number(pago?.monto_bs);
    if (!ETIQUETAS[metodo] || !Number.isFinite(monto) || monto <= 0) continue;
    importes.set(metodo, (importes.get(metodo) || 0) + monto);
  }
  const metodos = ['efectivo', 'qr', 'tarjeta'].filter((m) => importes.has(m));
  const formato = new Intl.NumberFormat('es-BO', { maximumFractionDigits: 2 });
  if (metodos.length > 1) return metodos.map((m) => `${ABREVIADAS[m]}-${formato.format(importes.get(m))}`).join(' ');
  return ETIQUETAS[metodos[0]] || 'SIN DATOS';
}

const ESC = 0x1b, GS = 0x1d;

class Ticket {
  constructor() {
    this.partes = [Buffer.from([ESC, 0x40])];      // reiniciar impresora
    if (ACC) this.raw([ESC, 0x74, 16]);             // tabla de caracteres WPC1252
  }
  raw(bytes) { this.partes.push(Buffer.from(bytes)); return this; }
  estilo({ alinear = 'left', negrita = false, ancho = false, alto = false } = {}) {
    return this.raw([
      ESC, 0x61, { left: 0, center: 1, right: 2 }[alinear],
      ESC, 0x45, negrita ? 1 : 0,
      GS, 0x21, (ancho ? 0x10 : 0) | (alto ? 0x01 : 0),
    ]);
  }
  texto(s) { this.partes.push(Buffer.from(limpio(s) + '\n', ACC ? 'latin1' : 'ascii')); return this; }
  linea(s = '', estilo) { if (estilo) this.estilo(estilo); return this.texto(s); }
  lineas(arr, estilo) { if (estilo) this.estilo(estilo); arr.forEach((l) => this.texto(l)); return this; }
  separador(c = '-') { return this.linea(c.repeat(W), {}); }
  avanzar(n = 1) { return this.raw([ESC, 0x64, n]); }
  logo() {
    const bytesFila = LOGO.w / 8;
    this.raw([ESC, 0x61, 1, GS, 0x76, 0x30, 0, bytesFila & 0xff, bytesFila >> 8, LOGO.h & 0xff, LOGO.h >> 8]);
    this.partes.push(LOGO.b);
    return this.raw([0x0a]);
  }
  terminar() {
    this.estilo().avanzar(4).raw([GS, 0x56, 66, 0]); // avanzar y cortar papel
    return Buffer.concat(this.partes);
  }
}

// Tabla CANT | PRODUCTO, con letra grande para que se lea rápido en barra
function tablaProductos(t, productos) {
  const C = 6;
  const anchoNombre = Math.floor(W / 2) - C; // en letra doble ancho caben W/2 columnas
  t.linea('CANT'.padEnd(C) + 'PRODUCTO', { negrita: true });
  t.separador();
  for (const p of productos) {
    const cantidad = String(p?.cantidad ?? '');
    const nombre = cortar(String(p?.nombre ?? '').toUpperCase(), anchoNombre);
    t.lineas(nombre.map((l, i) => (i ? '' : cantidad).padEnd(C) + l), { negrita: true, ancho: true, alto: true });
  }
  t.estilo().separador();
}

/**
 * trabajo: fila de pos_impresion_trabajos (id, copia_de, contenido, creado_en)
 * opciones: { columnas, acentos, logo }
 */
export function armarComanda(trabajo, opciones = {}) {
  W = opciones.columnas || 48;
  ACC = opciones.acentos !== false;
  const d = trabajo?.contenido || {};
  const t = new Ticket();
  const esCopia = Boolean(trabajo?.copia_de) || /COPIA/i.test(String(d.nota || '').split('\n')[0] || '');

  if (esCopia) t.linea('*** COPIA ***', { alinear: 'center', negrita: true, ancho: true });
  if (opciones.logo !== false) t.logo();

  const numeroCaja = Number(d.caja_numero);
  const codigoCaja = Number.isSafeInteger(numeroCaja) && numeroCaja > 0 ? `C${numeroCaja}` : (d.caja_nombre || 'CAJA');

  t.linea(codigoCaja, { alinear: 'center', negrita: true, ancho: true, alto: true });
  t.linea(fechaTexto(d.creada_en ?? trabajo?.creado_en), { alinear: 'center' });
  t.avanzar(1);
  t.linea(`ORDEN #${d.numero ?? ''}`, { alinear: 'left', negrita: true, ancho: true, alto: true });
  t.linea(`PAGO: ${pagoTexto(d.pagos)}`, { negrita: true });
  t.separador();

  tablaProductos(t, Array.isArray(d.productos) ? d.productos : []);

  t.linea('PRODUCTO A ENTREGAR', { alinear: 'center', negrita: true });

  const nota = String(d.nota || '').trim();
  if (nota) {
    t.avanzar(1);
    t.linea('NOTA', { alinear: 'left', negrita: true });
    t.lineas(cortar(nota), { negrita: false });
  }
  return t.terminar();
}

// Ticket de prueba (no necesita internet)
export function armarPrueba(opciones = {}, impresora = '') {
  return armarComanda({
    id: 'prueba',
    contenido: {
      numero: 0,
      caja_numero: opciones.cajaPrueba || 1,
      creada_en: new Date().toISOString(),
      pagos: [{ metodo: 'efectivo', monto_bs: 10 }],
      productos: [{ nombre: 'Prueba de impresión', cantidad: 1 }, { nombre: 'Piña colada', cantidad: 2 }],
      nota: `PRUEBA DEL PUENTE PAYPOS\nImpresora: ${impresora || '-'}`,
    },
  }, opciones);
}
