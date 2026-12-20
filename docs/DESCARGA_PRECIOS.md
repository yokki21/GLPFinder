# Descarga de los precios del Ministerio

Desde el 9 de diciembre de 2026 el servidor del Ministerio corta las conexiones que llegan desde GitHub Actions. Desde una conexión doméstica en España sí responde. `scripts/actualizar_datos.mjs` prueba estas vías por orden y usa la primera que funcione:

1. Los dos servidores del Ministerio, directamente.
2. El **Worker de Cloudflare** del bot, que reenvía la petición (`/ministerio/…`).
3. La **copia subida desde casa** a la release `datos-casa`, si tiene menos de 6 horas.
4. Si todo falla, vuelve a publicar la última copia buena. La web y el bot avisan de que los precios no están al día, y la ejecución de la Action termina en error para que GitHub te mande un correo.

En el resumen de cada ejecución (pestaña Actions → la ejecución → Summary) se ve qué vía se ha usado.

## 1. Worker de Cloudflare (una vez)

1. En Cloudflare → Workers → el Worker del bot → **Edit code**, sustituye el código por el de `bot/worker.js` y despliega.
2. En **Settings → Variables and Secrets**, añade un secreto `CLAVE_DATOS` con una contraseña larga inventada. Por ejemplo, la que genera esto en PowerShell:
   ```powershell
   -join ((48..57)+(65..90)+(97..122) | Get-Random -Count 40 | % {[char]$_})
   ```
3. En GitHub → el repositorio → **Settings → Secrets and variables → Actions → New repository secret**, crea:
   - `WORKER_DATOS_URL`: la dirección del Worker, por ejemplo `https://glpfinder-bot.tu-usuario.workers.dev`
   - `WORKER_DATOS_CLAVE`: la misma contraseña que `CLAVE_DATOS`
4. Lanza la Action a mano: **Actions → Actualizar datos y desplegar → Run workflow**. En el resumen debe salir «vía **Worker de Cloudflare**».
   - Si sale `Worker de Cloudflare: HTTP 502 El Ministerio tampoco responde desde Cloudflare…`, el Ministerio también bloquea a Cloudflare. Entonces la vía buena es la del apartado 2.
   - Si sale `HTTP 401`, la clave de GitHub y la del Worker no coinciden.

## 2. Copia desde casa (respaldo)

Necesitas un ordenador que esté encendido a menudo (tu PC o una Raspberry Pi) con **Node.js 18 o posterior**. Solo hace falta el fichero `scripts/subir_desde_casa.mjs`; no hace falta clonar el repositorio entero.

### Token de GitHub

GitHub → foto de perfil → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**:

- Repository access: **Only select repositories** → `GLPFinder`
- Permissions → Repository permissions → **Contents: Read and write**
- Caducidad: la que quieras. Apúntate la fecha: cuando caduque, el script dará error 401 y tendrás que crear otro.

### Probarlo

En Windows (PowerShell):

```powershell
setx GLP_GITHUB_TOKEN "github_pat_..."
```

Cierra y vuelve a abrir la terminal para que coja la variable, y después:

```powershell
node C:\ruta\a\subir_desde_casa.mjs --prueba
node C:\ruta\a\subir_desde_casa.mjs
```

La primera orden solo descarga y comprueba. La segunda sube el fichero y crea la release `datos-casa` la primera vez. No borres esa release.

### Programarlo cada 2 horas

En Windows (desde una terminal normal):

```powershell
schtasks /Create /SC HOURLY /MO 2 /TN "glpfinder subir precios" /TR "\"C:\Program Files\nodejs\node.exe\" \"C:\ruta\a\subir_desde_casa.mjs\""
```

La tarea solo se ejecuta mientras tienes la sesión iniciada. Para quitarla: `schtasks /Delete /TN "glpfinder subir precios"`.

En Linux o Raspberry Pi (`crontab -e`):

```
17 */2 * * * GLP_GITHUB_TOKEN=github_pat_... /usr/bin/node /home/pi/subir_desde_casa.mjs >> /home/pi/glpfinder.log 2>&1
```

## 3. Comprobar que funciona

- El sello del mapa vuelve a decir «Actualizado hoy a las…».
- En GitHub → Actions, las ejecuciones vuelven a terminar en verde y el paso «Comprobar que los precios están al día» dice «Correcto».
- Vuelven a aparecer commits «Historial de precios …» en `main`.
