# Portafolio DREMARC

Landing de una sola página (Inicio, Nosotros, Galería, Testimonios, Contacto, además de Portafolio y Música). HTML, CSS y JavaScript sin frameworks. El formulario de contacto guarda los mensajes en MySQL.

Hay dos versiones del servidor:

- **Node.js** (Express + mysql2): la que se despliega en Railway.
- **PHP** (`legacy-php/`): la que sigue en InfinityFree.

Estado: la versión PHP está en vivo y fue probada en Railway: https://portafolio-interfaz-production.up.railway.app
La versión Node todavía no está desplegada ni probada en Railway.

## Estructura

```
portfolio-landing/
├── server.js           Servidor Node: sirve public/ y recibe el formulario
├── package.json        Dependencias y script start
├── package-lock.json   Versiones exactas de las dependencias
├── railway.json        Comando de arranque para Railway (node server.js)
├── .gitignore          Archivos que no se suben a GitHub
├── README.md           Este archivo
├── public/             Sitio que se sirve (lo único público)
│   ├── css/            Estilos
│   ├── js/             Scripts y datos (galería, testimonios, música)
│   ├── vendor/         GSAP (animaciones)
│   └── assets/         Imágenes, iconos y emblema SVG
├── legacy-php/         Versión PHP para InfinityFree
│   └── mensajes/       Registros y límites de la versión PHP (protegida)
└── docs/               Guía de Railway y detalle de cada archivo
```

Detalle de cada archivo: `docs/estructura.md`.

## Correr en local (Node)

Requiere Node.js 20 o más.

```bash
npm install
npm start
```

Abre http://localhost:8080. El puerto sale de `PORT` (por defecto 8080).

Base de datos (opcional para ver el sitio; sin ella el formulario responde "no configurado"):

- `MYSQL_URL=mysql://USUARIO:CLAVE@HOST:3306/BASE`, o bien `MYSQLHOST`, `MYSQLPORT`, `MYSQLUSER`, `MYSQLPASSWORD`, `MYSQLDATABASE`.
- PowerShell: `$env:MYSQL_URL="mysql://USUARIO:CLAVE@127.0.0.1:3306/BASE"; npm start`

La tabla `contactos` se crea sola al arrancar.

## Desplegar en Railway

1. **New Project → Add → GitHub Repo →** `DDREMARC/Portafolio-interfaz`. Revisa que la rama sea `node-backend` (o `main` después del merge).
2. **Add → Database → MySQL** dentro del mismo proyecto.
3. En el servicio web: **Variables → Add Reference** y elige `MYSQL_URL` del servicio MySQL (queda `${{MySQL.MYSQL_URL}}`).
4. **Settings → Networking → Generate Domain**.
5. En los logs debe salir `Tabla contactos lista.`

Guía completa: `docs/guia-railway.md` (sección 13 para Node).

## Probar con curl

```bash
URL=https://TU-DOMINIO.up.railway.app
curl -s -o /dev/null -w "%{http_code}\n" $URL/                                                  # 200
curl -s -X POST -d "name=Prueba&email=a@b.com&message=Mensaje de prueba largo" $URL/contacto.php  # {"ok":true,...}
curl -s -X POST -d "name=A&email=malo&message=corto" $URL/contacto.php                            # 422 con "errors"
curl -s -o /dev/null -w "%{http_code}\n" $URL/server.js                                          # 404
```

En PowerShell usa `curl.exe` (el alias `curl` no es el mismo). Borra las filas de prueba en la pestaña Data de Railway.

## Versión PHP (`legacy-php/`)

Solo para InfinityFree. Node no la usa.

1. Copia `legacy-php/config.sample.php` como `config.php` (misma carpeta) y cambia:
   - `destino`: tu correo real.
   - `remitente`: `no-reply@TU-DOMINIO.epizy.com`.
2. En `htdocs` sube el contenido de `public/` y, a su lado, `contacto.php`, `config.php`, `.htaccess` y `mensajes/` (de `legacy-php/`). No subas `server.js`, `package.json` ni `node_modules`.
3. Revisa que `mensajes/` tenga permisos de escritura. Si no, no hay registro ni límite.
4. Prueba desde la URL real del sitio. Abrir el archivo con doble clic no sirve: no hay PHP.

`config.php` no se sube a GitHub (está en `.gitignore`). `router.php` solo sirve para correr PHP en local con `php -S`. `composer.json` son metadatos del paquete PHP.

## Testimonios

Las opiniones van en `public/js/testimonios.js`, dentro de `window.TESTIMONIOS`. Cada una tiene `nombre`, `rol` (Compañero o Docente), `ciclo` y `texto`. Solo opiniones reales y con permiso de quien las dijo. Si faltan, se muestran tarjetas "Pendiente". Cuando ya tengas todas, pon `TESTIMONIOS_MINIMO = 0`.

## Qué falta

- Correo destino real (`destino` en `config.php`). La versión Node todavía no envía correo: guarda en MySQL.
- Testimonios reales en `public/js/testimonios.js`.
- Fotos reales de la galería en `public/js/galeria-data.js` (hoy son de muestra).
- URL real de la tarjeta "Landing page responsive" (`data-url="#"` en `public/index.html`).
- Desplegar y probar la versión Node en Railway.
