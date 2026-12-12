#!/usr/bin/env node
// Puente de impresión PayPos · Pacha Sunset
//
// Corre en la laptop que tiene la impresora USB de una caja:
//   Laptop Caja 1  -> imprime las comandas de Caja 1 y Caja 2
//   Laptop Caja 3  -> imprime las comandas de Caja 3 (Cholet)
//   Laptop Caja 4  -> imprime las comandas de Caja 4 (VIP)
// Cada 2 segundos pregunta a Supabase si hay comandas para su impresora,
// las reserva (nadie más las imprime), las imprime y confirma.
// Si la impresora falla, la comanda vuelve a la cola y se reintenta sola.
// No necesita instalar librerías: solo Node.js 18 o más nuevo.
//
//   node puente.js            -> inicia el puente
//   node puente.js --listar   -> muestra las impresoras instaladas
//   node puente.js --prueba   -> imprime un ticket de prueba (sin internet)

import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { armarComanda, armarPrueba } from './ticket.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ARCHIVO_CONFIG = path.join(DIR, 'config.json');
const ARCHIVO_LOG = path.join(DIR, 'puente.log');
const SCRIPT_RAW = path.join(DIR, 'imprimir-raw.ps1');
const PUERTO_UNICO = 17892; // evita que corran dos puentes en la misma laptop

// ---------- registro ----------
function log(...partes) {
  const linea = `[${new Date().toLocaleString('es-BO', { hour12: false, timeZone: 'America/La_Paz' })}] ${partes.join(' ')}`;
  console.log(linea);
  try {
    fs.appendFileSync(ARCHIVO_LOG, linea + os.EOL);
    if (fs.statSync(ARCHIVO_LOG).size > 2_000_000) fs.renameSync(ARCHIVO_LOG, ARCHIVO_LOG + '.anterior');
  } catch (_) {}
}
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- configuración ----------
function leerConfig() {
  if (!fs.existsSync(ARCHIVO_CONFIG)) {
    console.error('\nFalta config.json en esta carpeta. Usa la carpeta que te dieron para esta caja.\n');
    process.exit(1);
  }
  let c;
  try { c = JSON.parse(fs.readFileSync(ARCHIVO_CONFIG, 'utf8').replace(/^﻿/, '')); }
  catch (e) { console.error('config.json tiene un error de formato:', e.message); process.exit(1); }
  for (const k of ['supabaseUrl', 'supabaseKey', 'correo', 'contrasena']) {
    if (!c[k]) { console.error(`Falta "${k}" en config.json.`); process.exit(1); }
  }
  c.nombre = c.nombre || os.hostname();
  c.intervalo = Math.max(1000, (Number(c.intervaloSegundos) || 2) * 1000);
  c.copias = Math.max(1, Math.min(3, Number(c.copias) || 1));
  c.opcionesTicket = { columnas: Number(c.columnas) || 48, acentos: c.acentos !== false, logo: c.logo !== false, tamano: c.tamano === 'grande' ? 'grande' : 'normal' };
  return c;
}

// ---------- impresoras de Windows ----------
function powershell(args, timeout = 30000) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args],
      { windowsHide: true, timeout },
      (err, stdout, stderr) => (err ? reject(new Error(String(stderr || err.message).trim())) : resolve(stdout)));
  });
}

// Solo para pruebas fuera de Windows: PAYPOS_SIMULAR=carpeta guarda los tickets como archivos.
const SIMULAR = process.env.PAYPOS_SIMULAR || '';

async function listarImpresoras() {
  if (SIMULAR) return [{ nombre: 'Microsoft Print to PDF', puerto: 'PORTPROMPT:', driver: 'Microsoft' }, { nombre: 'EPSON TM-T20III Receipt', puerto: 'USB001', driver: 'EPSON TM-T20III Receipt5' }];
  if (process.platform !== 'win32') return [];
  const salida = await powershell(['-Command',
    'Get-Printer | Select-Object Name,PortName,DriverName,PrinterStatus | ConvertTo-Json -Compress']);
  const datos = salida.trim() ? JSON.parse(salida) : [];
  return (Array.isArray(datos) ? datos : [datos]).map((p) => ({
    nombre: p.Name, puerto: String(p.PortName || ''), driver: String(p.DriverName || ''), estado: p.PrinterStatus,
  }));
}

const PARECE_TERMICA = /epson|tm-?t|tm-?m|receipt|thermal|t[eé]rmica|pos-?80|pos80|xprinter|80mm|bixolon|star tsp/i;
const NO_ES_TERMICA = /pdf|xps|onenote|fax|send to|enviar a/i;

// Usa la impresora de config.json; si está vacía, busca sola la térmica USB.
async function elegirImpresora(cfg) {
  const lista = await listarImpresoras();
  if (cfg.impresora) {
    const exacta = lista.find((p) => p.nombre === cfg.impresora)
      || lista.find((p) => p.nombre.toLowerCase() === String(cfg.impresora).toLowerCase());
    if (exacta) return { nombre: exacta.nombre };
    return { nombre: cfg.impresora, error: `No se encontró la impresora "${cfg.impresora}". Instaladas: ${lista.map((p) => p.nombre).join(' | ') || 'ninguna'}` };
  }
  const candidatas = lista.filter((p) => !NO_ES_TERMICA.test(p.nombre) && (PARECE_TERMICA.test(p.nombre) || PARECE_TERMICA.test(p.driver)));
  const usb = candidatas.filter((p) => /^usb/i.test(p.puerto));
  const elegida = usb[0] || candidatas[0];
  if (elegida) return { nombre: elegida.nombre };
  return { nombre: '', error: `No encontré una impresora térmica instalada. Instaladas: ${lista.map((p) => p.nombre).join(' | ') || 'ninguna'}` };
}

async function enviarAImpresora(nombreImpresora, bytes, documento) {
  if (SIMULAR) {
    if (fs.existsSync(path.join(SIMULAR, 'FALLAR'))) throw new Error('La impresora no acepto el trabajo (simulado)');
    fs.writeFileSync(path.join(SIMULAR, `${Date.now()}-${documento.replace(/[^\w#-]+/g, '_')}.bin`), bytes);
    return;
  }
  if (process.platform !== 'win32') throw new Error('Este puente imprime solo en Windows.');
  const tmp = path.join(os.tmpdir(), `paypos-${process.pid}-${Date.now()}.bin`);
  fs.writeFileSync(tmp, bytes);
  try { await powershell(['-File', SCRIPT_RAW, '-Printer', nombreImpresora, '-Path', tmp, '-Doc', documento]); }
  finally { try { fs.unlinkSync(tmp); } catch (_) {} }
}

// ---------- Supabase (REST, sin librerías) ----------
class Supabase {
  constructor(cfg) {
    this.cfg = cfg;
    this.base = cfg.supabaseUrl.replace(/\/+$/, '');
    this.sesion = null;
  }

  async pedir(ruta, opciones = {}, token) {
    const control = new AbortController();
    const limite = setTimeout(() => control.abort(), 15000);
    try {
      const r = await fetch(this.base + ruta, {
        ...opciones,
        headers: {
          apikey: this.cfg.supabaseKey,
          Authorization: `Bearer ${token || this.cfg.supabaseKey}`,
          'Content-Type': 'application/json',
        },
        signal: control.signal,
      });
      const texto = await r.text();
      let datos = null;
      try { datos = texto ? JSON.parse(texto) : null; } catch { datos = texto; }
      if (!r.ok) {
        const msg = datos?.message || datos?.error_description || datos?.msg || datos?.error || texto;
        const error = new Error(`${msg}`.slice(0, 300));
        error.status = r.status;
        throw error;
      }
      return datos;
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('Supabase no respondió a tiempo.');
      throw e;
    } finally {
      clearTimeout(limite);
    }
  }

  guardarSesion(datos) {
    this.sesion = {
      token: datos.access_token,
      refresco: datos.refresh_token,
      vence: Date.now() + (Number(datos.expires_in) || 3600) * 1000,
    };
  }

  async iniciarSesion() {
    const datos = await this.pedir('/auth/v1/token?grant_type=password', {
      method: 'POST',
      body: JSON.stringify({ email: this.cfg.correo, password: this.cfg.contrasena }),
    });
    this.guardarSesion(datos);
  }

  async asegurarSesion() {
    if (this.sesion && Date.now() < this.sesion.vence - 120000) return;
    if (this.sesion?.refresco) {
      try {
        const datos = await this.pedir('/auth/v1/token?grant_type=refresh_token', {
          method: 'POST', body: JSON.stringify({ refresh_token: this.sesion.refresco }),
        });
        this.guardarSesion(datos);
        return;
      } catch (_) { /* si falla, vuelve a entrar con correo y contraseña */ }
    }
    await this.iniciarSesion();
  }

  async rpc(funcion, args = {}) {
    await this.asegurarSesion();
    try {
      return await this.pedir(`/rest/v1/rpc/${funcion}`, { method: 'POST', body: JSON.stringify(args) }, this.sesion.token);
    } catch (e) {
      if (e.status === 401) { this.sesion = null; await this.asegurarSesion(); return this.pedir(`/rest/v1/rpc/${funcion}`, { method: 'POST', body: JSON.stringify(args) }, this.sesion.token); }
      throw e;
    }
  }
}

// ---------- ciclo principal ----------
async function imprimirTrabajo(cfg, db, estado, trabajo) {
  const d = trabajo.contenido || {};
  const etiqueta = `${trabajo.copia_de ? 'Copia' : 'Comanda'} orden #${d.numero ?? '?'} (C${d.caja_numero ?? '?'})`;

  const inicio = await db.rpc('pos_impresion_iniciar', { p_trabajo_id: trabajo.id, p_reserva_token: trabajo.reserva_token });
  if (!inicio?.iniciar) { log('Omitida', etiqueta, '- ya estaba', inicio?.estado || 'procesada'); return true; }

  // 1) imprimir
  try {
    const bytes = armarComanda(trabajo, cfg.opcionesTicket);
    for (let i = 0; i < cfg.copias; i++) await enviarAImpresora(estado.impresora, bytes, `PayPos ${etiqueta}`);
  } catch (e) {
    log('ERROR', etiqueta, '-', e.message, '(vuelve a la cola y se reintenta)');
    estado.errorImpresora = e.message;
    try { await db.rpc('pos_impresion_devolver', { p_trabajo_id: trabajo.id, p_reserva_token: trabajo.reserva_token, p_error: e.message.slice(0, 900) }); }
    catch (e2) { log('No se pudo devolver a la cola:', e2.message); }
    return false;
  }

  // 2) confirmar (ya salió el papel: nunca se vuelve a imprimir)
  for (let intento = 1; intento <= 5; intento++) {
    try {
      await db.rpc('pos_impresion_finalizar', { p_trabajo_id: trabajo.id, p_reserva_token: trabajo.reserva_token });
      break;
    } catch (e) {
      if (intento === 5) log('Impresa pero sin confirmar en Supabase:', e.message);
      else await esperar(1000 * intento);
    }
  }
  estado.errorImpresora = null;
  log('OK   ', etiqueta, '->', estado.impresora);
  return true;
}

async function principal() {
  const cfg = leerConfig();
  const db = new Supabase(cfg);
  const estado = { impresora: '', impresoraOk: false, errorImpresora: null, ultimoPing: 0, ultimaBusqueda: 0, conectado: null };
  let fallos = 0;

  log(`Puente "${cfg.nombre}" iniciado.`);

  for (;;) {
    try {
      // Buscar la impresora al iniciar y cada minuto
      if (Date.now() - estado.ultimaBusqueda > 60000) {
        estado.ultimaBusqueda = Date.now();
        try {
          const elegida = await elegirImpresora(cfg);
          if (elegida.nombre !== estado.impresora || !elegida.error !== estado.impresoraOk) {
            if (elegida.error) log('IMPRESORA:', elegida.error);
            else log('Impresora:', elegida.nombre);
          }
          estado.impresora = elegida.nombre;
          estado.impresoraOk = !elegida.error;
          estado.errorBusqueda = elegida.error || null;
        } catch (e) {
          estado.impresoraOk = false;
          estado.errorBusqueda = 'No se pudo consultar las impresoras: ' + e.message;
          log(estado.errorBusqueda);
        }
      }

      // Señal de vida cada 30 s (la página muestra si el puente está conectado)
      if (Date.now() - estado.ultimoPing > 30000) {
        const info = await db.rpc('pos_impresion_ping', {
          p_equipo: `${cfg.nombre} (${os.hostname()})`,
          p_impresora: estado.impresora || null,
          p_impresora_ok: estado.impresoraOk,
          p_error: estado.errorBusqueda || estado.errorImpresora || null,
        });
        estado.ultimoPing = Date.now();
        if (estado.conectado !== true) {
          const cajas = (info?.cajas || []).map((c) => `C${c.numero}${c.modo === 'puente' ? '' : ' (aún no activa)'}`).join(', ');
          log(`Conectado a Supabase como "${info?.nombre}". Imprime: ${cajas || '-'}.`);
          estado.conectado = true;
        }
      }

      if (!estado.impresoraOk) { await esperar(5000); continue; }

      const trabajo = await db.rpc('pos_impresion_reservar');
      if (trabajo && trabajo.id) {
        const ok = await imprimirTrabajo(cfg, db, estado, trabajo);
        fallos = ok ? 0 : fallos + 1;
        if (!ok) {
          estado.ultimaBusqueda = 0; // vuelve a buscar la impresora
          await esperar(Math.min(30000, 3000 * fallos));
        }
        continue; // si hay más comandas, siguen de inmediato
      }
    } catch (e) {
      if (/autorizado|Invalid login|invalid_grant|credentials/i.test(e.message)) {
        log('ERROR de cuenta:', e.message, '- revisa correo y contraseña en config.json.');
        await esperar(30000);
      } else if (estado.conectado !== false) {
        log('Sin conexión con Supabase:', e.message, '- reintentando...');
      }
      estado.conectado = false;
      estado.ultimoPing = 0;
      await esperar(5000);
      continue;
    }
    await esperar(cfg.intervalo);
  }
}

// Solo un puente por laptop
function bloquearInstanciaUnica() {
  return new Promise((resolve) => {
    const servidor = net.createServer();
    servidor.once('error', () => {
      console.error('\nEl puente ya está funcionando en esta laptop (en segundo plano). No hace falta abrirlo otra vez.\n');
      process.exit(0);
    });
    servidor.listen(PUERTO_UNICO, '127.0.0.1', () => resolve(servidor));
  });
}

// ---------- comandos ----------
const argv = process.argv.slice(2);
if (argv[0] === '--listar') {
  listarImpresoras()
    .then((lista) => {
      console.log('\nImpresoras instaladas:\n');
      for (const p of lista) console.log(` - ${p.nombre}   [puerto ${p.puerto}]  ${p.driver}`);
      if (!lista.length) console.log(' (ninguna)');
      console.log('\nSi el puente no elige la correcta, copia el nombre exacto en "impresora" de config.json.\n');
    })
    .catch((e) => { console.error(e.message); process.exit(1); });
} else if (argv[0] === '--prueba') {
  const cfg = leerConfig();
  elegirImpresora(cfg)
    .then(async (p) => {
      if (p.error) throw new Error(p.error);
      await enviarAImpresora(p.nombre, armarPrueba({ ...cfg.opcionesTicket, cajaPrueba: cfg.cajaPrueba }, p.nombre), 'PayPos prueba');
      console.log(`\nListo: se mandó la prueba a "${p.nombre}".\n`);
    })
    .catch((e) => { console.error('\nNo se pudo imprimir:', e.message, '\n'); process.exit(1); });
} else {
  bloquearInstanciaUnica().then(principal);
}
