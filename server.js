'use strict';
/**
 * server.js - sitio estático (carpeta public/) + formulario de contacto (Node.js, Express y MySQL).
 *
 * Misma lógica y mismo contrato JSON que legacy-php/contacto.php:
 *   POST /contacto.php  (alias: /api/contacto)  ->  {ok, message}  (en 422 añade "errors")
 *
 * Base de datos: MYSQL_URL, o MYSQLHOST / MYSQLPORT / MYSQLUSER / MYSQLPASSWORD / MYSQLDATABASE.
 * Sin base configurada el formulario responde 500 "no configurado" (el sitio estático sigue funcionando).
 * Nunca se imprimen la URL ni la contraseña de la base en los logs.
 */

const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const multer = require('multer');
const mysql = require('mysql2/promise');

const PUERTO = Number(process.env.PORT) || 8080;
const CARPETA_PUBLICA = path.join(__dirname, 'public');   // lo único que se sirve como archivos
const RUTAS_CONTACTO = ['/contacto.php', '/api/contacto']; // /contacto.php = ruta que usa el frontend
const LIMITE_ENVIOS = 5;                                   // mensajes por IP por hora (la hora está en enviosRecientes)
const TAM_MAX_CUERPO = 20 * 1024;                          // 20 KB por campo / cuerpo urlencoded y JSON
const TAM_MAX_PETICION = 64 * 1024;                        // tope por Content-Length
const MS_CONSULTA = 8000;                                  // tiempo máximo de cada consulta

const MSG = {
  ok: 'Mensaje enviado. Gracias, te respondo pronto.',
  soloPost: 'Este formulario solo acepta envíos por POST.',
  noConfigurado: 'El formulario todavía no está configurado en el servidor. Inténtalo más tarde.',
  limite: 'Has enviado varios mensajes seguidos. Inténtalo de nuevo dentro de un rato.',
  textoInvalido: 'El texto no es válido. Revisa los campos e inténtalo de nuevo.',
  revisa: 'Revisa los campos marcados.',
  nombre: 'Escribe tu nombre (entre 2 y 80 caracteres).',
  correo: 'Escribe un correo válido.',
  mensaje: 'El mensaje debe tener entre 10 y 2000 caracteres.',
  noGuardado: 'No se pudo guardar el mensaje en este momento. Inténtalo más tarde.',
  muyGrande: 'El envío es demasiado grande. Acorta el mensaje e inténtalo de nuevo.',
  peticion: 'La petición no es válida. Revisa los campos e inténtalo de nuevo.',
  servidor: 'El servidor no pudo procesar el mensaje. Inténtalo más tarde.'
};

/* ---------- base de datos ---------- */

/** Lee la conexión de las variables de entorno; null si no hay (o la URL no sirve). */
function leerConfigDb() {
  const url = (process.env.MYSQL_URL || '').trim();
  if (url) {
    try {
      const u = new URL(url);
      if (u.protocol !== 'mysql:' || !u.hostname) throw new Error('url');
      return {
        host: u.hostname,
        port: Number(u.port) || 3306,
        user: decodeURIComponent(u.username),
        password: decodeURIComponent(u.password),
        database: decodeURIComponent(u.pathname.replace(/^\//, ''))
      };
    } catch (_) {
      console.error('MYSQL_URL no es una URL mysql:// válida; se ignora.');   // sin imprimir su contenido
    }
  }
  if (process.env.MYSQLHOST) {
    return {
      host: process.env.MYSQLHOST,
      port: Number(process.env.MYSQLPORT) || 3306,
      user: process.env.MYSQLUSER || '',
      password: process.env.MYSQLPASSWORD || '',
      database: process.env.MYSQLDATABASE || ''
    };
  }
  return null;
}

const dbConfig = leerConfigDb();
const SECRETOS = [process.env.MYSQL_URL, process.env.MYSQLPASSWORD, dbConfig && dbConfig.password]
  .filter((s) => typeof s === 'string' && s.length >= 3);

/** Texto de un error apto para logs: sin la URL ni la contraseña de la base. */
function mensajeSeguro(err) {
  let m = String((err && err.message) || err || 'error');
  for (const s of SECRETOS) m = m.split(s).join('***');
  m = m.replace(/mysql:\/\/\S+/gi, 'mysql://***');
  return String((err && err.code) || 'ERROR') + ': ' + m.slice(0, 300);
}

const pool = dbConfig
  ? mysql.createPool({
    ...dbConfig,
    charset: 'utf8mb4',
    waitForConnections: true,
    connectionLimit: 5,
    queueLimit: 20,
    connectTimeout: 5000,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
    maxIdle: 2,
    idleTimeout: 60000
  })
  : null;

const SQL_CREAR_TABLA = 'CREATE TABLE IF NOT EXISTS contactos ('
  + 'id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, creado TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, '
  + 'ip_hash CHAR(64) NOT NULL, nombre VARCHAR(80) NOT NULL, correo VARCHAR(120) NOT NULL, '
  + 'mensaje TEXT NOT NULL, enviado_mail SMALLINT NOT NULL DEFAULT 0)';

let tablaLista = false;
let preparando = null;

/** Crea la tabla si falta. Reintenta `intentos` veces (la base puede tardar en arrancar). */
async function prepararBase(intentos, esperaMs) {
  for (let i = 1; i <= intentos; i++) {
    try {
      await pool.query({ sql: SQL_CREAR_TABLA, timeout: MS_CONSULTA });
      tablaLista = true;
      return;
    } catch (err) {
      console.error('Base de datos no lista (intento ' + i + '/' + intentos + '): ' + mensajeSeguro(err));
      if (i === intentos) throw err;
      await new Promise((r) => setTimeout(r, esperaMs));
    }
  }
}

/** Una sola preparación a la vez; si ya está lista no hace nada. */
function asegurarBase() {
  if (tablaLista) return Promise.resolve();
  if (!preparando) preparando = prepararBase(1, 0).finally(() => { preparando = null; });
  return preparando;
}

async function enviosRecientes(ipHash) {
  const [filas] = await pool.execute({
    sql: 'SELECT COUNT(*) AS n FROM contactos WHERE ip_hash = ? AND creado > (NOW() - INTERVAL 1 HOUR)',
    values: [ipHash],
    timeout: MS_CONSULTA
  });
  return Number(filas[0].n);
}

async function guardarMensaje(ipHash, nombre, correo, mensaje) {
  await pool.execute({
    sql: 'INSERT INTO contactos (ip_hash, nombre, correo, mensaje, enviado_mail) VALUES (?, ?, ?, ?, ?)',
    values: [ipHash, nombre, correo, mensaje, 0],   // enviado_mail = 0: todavía no se envía correo
    timeout: MS_CONSULTA
  });
}

/* ---------- validación (igual que contacto.php) ---------- */

/** trim() de PHP: solo espacio, \t, \n, \r, \0 y \x0B (no todo el espacio Unicode). */
const recortar = (s) => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');

/** Largo en caracteres (no en unidades UTF-16). */
const largo = (s) => Array.from(s).length;

/** El cuerpo ya viene decodificado: UTF-8 roto aparece como U+FFFD o como sustituto suelto. */
const textoValido = (s) => s.isWellFormed() && !s.includes('�');

const ATOMO_LOCAL = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+$/;
const ETIQUETA_DOMINIO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

/** Equivalente práctico a FILTER_VALIDATE_EMAIL: ASCII, un @, dominio con punto y TLD que empieza con letra. */
function correoValido(c) {
  const partes = c.split('@');
  if (partes.length !== 2) return false;
  const [local, dominio] = partes;
  if (!local || local.length > 64 || !dominio || dominio.length > 253) return false;
  if (!local.split('.').every((a) => ATOMO_LOCAL.test(a))) return false;
  const etiquetas = dominio.split('.');
  return etiquetas.length >= 2
    && etiquetas.every((e) => ETIQUETA_DOMINIO.test(e))
    && /^[A-Za-z]/.test(etiquetas[etiquetas.length - 1]);
}

/* ---------- aplicación ---------- */

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);   // detrás del proxy de Railway: req.ip = IP real del visitante

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

function responder(res, codigo, ok, mensaje, extra) {
  return res.status(codigo).json({ ok, message: mensaje, ...extra });
}

/** Primero: solo POST (405 con Allow) y tope de tamaño, antes de leer el cuerpo. */
function soloPost(req, res, next) {
  res.set('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.set('Allow', 'POST');
    return responder(res, 405, false, MSG.soloPost);
  }
  if (Number(req.headers['content-length']) > TAM_MAX_PETICION) {
    return responder(res, 413, false, MSG.muyGrande);
  }
  next();
}

// Acepta JSON, urlencoded y multipart (FormData del frontend). Multipart: solo campos de texto, sin archivos.
const leerJson = express.json({ limit: TAM_MAX_CUERPO });
const leerUrlencoded = express.urlencoded({ extended: false, limit: TAM_MAX_CUERPO, parameterLimit: 20 });
const leerMultipart = multer({
  storage: multer.memoryStorage(),
  limits: { fieldNameSize: 50, fieldSize: TAM_MAX_CUERPO, fields: 8, files: 0, parts: 10, headerPairs: 20 }
}).none();

/** IP del visitante (con trust proxy). Sin el prefijo ::ffff: para que el hash sea el mismo en IPv4. */
function ipDelCliente(req) {
  return String(req.ip || (req.socket && req.socket.remoteAddress) || '0.0.0.0').replace(/^::ffff:/i, '');
}

async function manejarContacto(req, res) {
  const cuerpo = req.body && typeof req.body === 'object' ? req.body : {};
  /** Campo como texto; '' si no llegó o no es texto. */
  const campo = (nombre) => (Object.hasOwn(cuerpo, nombre) && typeof cuerpo[nombre] === 'string' ? cuerpo[nombre] : '');

  // Campo trampa (honeypot): si viene relleno es un bot. Éxito falso, sin guardar nada.
  if (recortar(campo('website')) !== '') return responder(res, 200, true, MSG.ok);

  if (!pool) return responder(res, 500, false, MSG.noConfigurado);
  try {
    await asegurarBase();
  } catch (err) {
    console.error('contacto: base: ' + mensajeSeguro(err));
    return responder(res, 500, false, MSG.noGuardado);
  }

  // Límite por IP (hash sha256 de la IP; si la consulta falla se registra y se sigue, como en PHP)
  const ipHash = crypto.createHash('sha256').update(ipDelCliente(req)).digest('hex');
  let recientes = 0;
  try {
    recientes = await enviosRecientes(ipHash);
  } catch (err) {
    console.error('contacto: límite: ' + mensajeSeguro(err));
  }
  if (recientes >= LIMITE_ENVIOS) return responder(res, 429, false, MSG.limite);

  // Validación
  const nombreCrudo = campo('name');
  const correoCrudo = campo('email');
  const mensajeCrudo = campo('message');
  if (![nombreCrudo, correoCrudo, mensajeCrudo].every(textoValido)) {
    return responder(res, 422, false, MSG.textoInvalido);
  }

  const nombre = recortar(nombreCrudo);
  const correo = recortar(correoCrudo);
  const mensaje = recortar(mensajeCrudo.replace(/\r\n|\r/g, '\n').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ''));

  const errores = {};
  // Nombre: una sola línea, sin caracteres de control
  if (/[\x00-\x1F\x7F]/.test(nombre) || largo(nombre) < 2 || largo(nombre) > 80) errores.name = MSG.nombre;
  // Correo: válido y sin espacios, saltos ni separadores
  if (correo === '' || largo(correo) > 120 || /[\x00-\x20,;<>"\x7F]/.test(correo) || !correoValido(correo)) {
    errores.email = MSG.correo;
  }
  if (largo(mensaje) < 10 || largo(mensaje) > 2000) errores.message = MSG.mensaje;

  if (Object.keys(errores).length) return responder(res, 422, false, MSG.revisa, { errors: errores });

  try {
    await guardarMensaje(ipHash, nombre, correo, mensaje);
  } catch (err) {
    console.error('contacto: insert: ' + mensajeSeguro(err));
    return responder(res, 500, false, MSG.noGuardado);
  }
  return responder(res, 200, true, MSG.ok);
}

app.all(RUTAS_CONTACTO, soloPost, leerJson, leerUrlencoded, leerMultipart, manejarContacto);

// Archivos estáticos: SOLO public/. Lo que está fuera (server.js, package.json, legacy-php/, .git, docs/...) no se sirve nunca.
const ARCHIVO_PRIVADO = /\.(php|log|bak|orig)$|\.pre-[^/]*$/i;   // por si alguna vez se cuela en public/
const noEncontrado = (req, res) => res.status(404).type('text/plain; charset=utf-8').send('No encontrado');
app.use((req, res, next) => (ARCHIVO_PRIVADO.test(req.path) ? noEncontrado(req, res) : next()));
app.use(express.static(CARPETA_PUBLICA, { dotfiles: 'ignore', index: 'index.html', extensions: false }));
app.use(noEncontrado);

// Errores de lectura del cuerpo (muy grande, JSON roto, archivos no permitidos, etc.): siempre JSON.
const MULTER_TAMANO = new Set(['LIMIT_FIELD_VALUE', 'LIMIT_FIELD_KEY', 'LIMIT_FIELD_COUNT', 'LIMIT_PART_COUNT']);
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const estado = err.status || err.statusCode;
  let codigo = 500;
  let mensaje = MSG.servidor;
  if (estado === 413 || (err instanceof multer.MulterError && MULTER_TAMANO.has(err.code))) {
    codigo = 413; mensaje = MSG.muyGrande;
  } else if (estado === 400 || estado === 415 || err instanceof multer.MulterError
    || /^(Unexpected end of form|Malformed|Multipart|Missing|Unexpected)/i.test(String(err.message))) {
    codigo = 400; mensaje = MSG.peticion;
  } else {
    console.error('Error no controlado: ' + mensajeSeguro(err));
  }
  res.set('Cache-Control', 'no-store');
  responder(res, codigo, false, mensaje);
});

/* ---------- arranque ---------- */

const servidor = app.listen(PUERTO, '0.0.0.0', () => {
  console.log('Servidor escuchando en el puerto ' + PUERTO + '. Base de datos: ' + (pool ? 'configurada' : 'NO configurada'));
});
servidor.keepAliveTimeout = 65000;    // más que el tiempo de inactividad del proxy de Railway
servidor.headersTimeout = 66000;
servidor.requestTimeout = 30000;

// La base puede tardar en estar lista: se reintenta unos segundos sin frenar el sitio estático.
if (pool) {
  prepararBase(10, 3000)
    .then(() => console.log('Tabla contactos lista.'))
    .catch(() => console.error('No se pudo preparar la base al arrancar; se reintentará con cada envío.'));
}

function apagar() {
  setTimeout(() => process.exit(0), 5000).unref();   // por si alguna conexión no cierra
  servidor.close(async () => {
    try { if (pool) await pool.end(); } catch (_) { /* ya se cierra */ }
    process.exit(0);
  });
}
process.on('SIGTERM', apagar);
process.on('SIGINT', apagar);
