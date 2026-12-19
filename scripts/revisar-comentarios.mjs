#!/usr/bin/env node
// Regla de comentarios (v1, 2026-12-19): ningún comentario puede justificar un arreglo rápido o una chapuza,
// porque los agentes copian lo que ven en el repo y lo toman por la forma correcta de trabajar.
// Un arreglo provisional consciente se marca así, en una sola línea:
//   PARCHE(AAAA-MM-DD): no copiar. Correcto: <cómo debería hacerse>. <issue o nota en estado/HANDOFF>
// Este archivo es igual en todos los repos de Alaiur: si se cambia, se cambia en todos.
//
// Uso:
//   node scripts/revisar-comentarios.mjs            revisa los archivos de código del repo (sale con 1 si hay fallos)
//   node scripts/revisar-comentarios.mjs --hook     modo hook de Claude Code (PreToolUse): solo actúa ante «git commit»
//                                                   y lo bloquea (salida 2) si hay fallos
//   node scripts/revisar-comentarios.mjs --prueba   comprueba los patrones con casos fijos
// Una línea que de verdad necesite una de esas palabras (un texto de la interfaz, por ejemplo) lleva al final
// «revisar-comentarios: ignorar»; queda a la vista en la revisión.

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, resolve, extname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const EXT = new Set([".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx", ".rs", ".gd", ".py",
  ".sql", ".html", ".htm", ".css", ".scss", ".sh", ".bat", ".cmd", ".ps1", ".yml", ".yaml", ".toml"]);
const CARPETAS_FUERA = new Set(["node_modules", "vendor", "third_party", "dist", "build", "target",
  ".git", ".godot", ".svelte-kit", ".next", "coverage"]);
const ESTE = fileURLToPath(import.meta.url);

const L = "[\\p{L}\\p{N}_]";
const MARCA = new RegExp(`(?<!${L})(TODO|FIXME|HACK|XXX)\\s*[:(]`, "u");
const PALABRAS = new RegExp(`(?<!${L})(workaround|work-around|quick[ -]?fix|hot-?fix|chapuza|apaño|ñapa|parche)(?!${L})`, "iu");
const PARCHE_BIEN = /PARCHE\(\d{4}-\d{2}-\d{2}\):.*\bCorrecto:\s*\S/u;
const IGNORAR = "revisar-comentarios: ignorar";

/** Devuelve el motivo del fallo de una línea, o null si está bien. */
export function revisarLinea(linea) {
  if (linea.includes(IGNORAR)) return null;
  if (PARCHE_BIEN.test(linea)) return null;
  if (linea.includes("PARCHE(")) return "PARCHE sin el formato completo «PARCHE(AAAA-MM-DD): … Correcto: …»";
  const m = linea.match(MARCA) || linea.match(PALABRAS);
  return m ? `«${m[1] ?? m[0]}»: marca un parche con PARCHE(AAAA-MM-DD) o arréglalo bien` : null;
}

function archivosDelRepo(raiz) {
  try {
    const salida = execFileSync("git", ["-C", raiz, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 64 << 20 });
    return salida.split("\0").filter(Boolean);
  } catch {
    const lista = [];
    const andar = (dir) => {
      for (const n of readdirSync(dir)) {
        if (CARPETAS_FUERA.has(n)) continue;
        const p = join(dir, n);
        if (statSync(p).isDirectory()) andar(p); else lista.push(relative(raiz, p));
      }
    };
    andar(raiz);
    return lista;
  }
}

export function revisarRepo(raiz) {
  const fallos = [];
  for (const rel of archivosDelRepo(raiz)) {
    const partes = rel.split(/[\\/]/);
    if (partes.some((p) => CARPETAS_FUERA.has(p))) continue;
    if (!EXT.has(extname(rel).toLowerCase()) || /\.min\.[a-z]+$/i.test(rel)) continue;
    const ruta = join(raiz, rel);
    if (resolve(ruta) === resolve(ESTE) || basename(rel) === "revisar-comentarios.mjs") continue;
    if (!existsSync(ruta)) continue; // borrado en el árbol de trabajo pero aún en el índice
    let texto;
    try { texto = readFileSync(ruta, "utf8"); } catch { continue; }
    if (texto.includes("\0")) continue;
    texto.split(/\r?\n/).forEach((linea, i) => {
      if (linea.length > 2000) return; // código minificado o generado
      const motivo = revisarLinea(linea);
      if (motivo) fallos.push(`${rel}:${i + 1}: ${motivo}\n    ${linea.trim().slice(0, 160)}`);
    });
  }
  return fallos;
}

function raizGit(dir) {
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  } catch { return null; }
}

function modoHook() {
  let entrada = {};
  try { entrada = JSON.parse(readFileSync(0, "utf8") || "{}"); } catch { process.exit(0); }
  const orden = String(entrada?.tool_input?.command ?? "");
  const cwd = entrada.cwd || process.cwd();
  // «commit» como subcomando de git, con opciones globales delante (-C <ruta>, -c clave=valor, --algo)
  const ARG = `(?:"[^"]*"|'[^']*'|[^\\s"';&|]+)`;
  const COMMIT = new RegExp(`(?<![\\w-])git((?:\\s+(?:-C|-c)\\s+${ARG}|\\s+--?[\\w-]+(?:=${ARG})?)*)\\s+commit(?![\\w-])`, "g");
  const raices = new Set();
  for (const m of orden.matchAll(COMMIT)) {
    // carpeta de partida: la del último «cd <ruta>» anterior en la misma orden, o la de la sesión
    let dir = cwd;
    for (const d of orden.slice(0, m.index).matchAll(/(?<![\w-])cd\s+(?:"([^"]*)"|'([^']*)'|([^\s;&|]+))/g)) {
      dir = resolve(dir, d[1] ?? d[2] ?? d[3]);
    }
    const c = m[1].match(/-C\s+(?:"([^"]*)"|'([^']*)'|(\S+))/);
    const raiz = raizGit(resolve(dir, c ? (c[1] ?? c[2] ?? c[3]) : "."));
    if (raiz) raices.add(raiz);
  }
  const fallos = [...raices].flatMap((r) => revisarRepo(r).map((f) => (raices.size > 1 ? `${r}/${f}` : f)));
  if (!fallos.length) process.exit(0);
  process.stderr.write(`Commit bloqueado por la regla de comentarios (CLAUDE.md, «Comentarios en el código»):\n${fallos.join("\n")}\n`);
  process.exit(2);
}

function modoPrueba() {
  const casos = [
    ["// TODO: quitar esto", true], ["# FIXME(alaiur) roto", true], ["// HACK: así va", true],
    ["/* workaround para el bug de Tauri */", true], ["// quick fix", true], ["// quickfix", true],
    ["// hotfix de anoche", true], ["-- chapuza temporal", true], ["// un apaño", true], ["// parche rápido", true],
    ["// PARCHE: sin fecha", true], ["// PARCHE(2026-12-19): no copiar", true],
    ["// PARCHE(2026-12-19): no copiar. Correcto: usar guardar(). Issue: estado.md", false],
    ["console.log(\"TODO OK\");", false], ["select 'TODO OK' as resultado;", false],
    ["// borrar del servidor todo lo de este espacio", false], ["/// Escribe en un temporal y lo renombra", false],
    ["// provisional; boot() lo sustituye", false], ["const parcheado = 1;", false], ["// XXXL talla", false],
    ["texto('hotfix') // revisar-comentarios: ignorar", false], ["// Todo: listo", false],
  ];
  let mal = 0;
  for (const [linea, falla] of casos) {
    if ((revisarLinea(linea) !== null) !== falla) { mal++; console.error(`MAL: ${linea}`); }
  }
  console.log(mal ? `${mal} casos mal de ${casos.length}` : `${casos.length} casos bien`);
  process.exit(mal ? 1 : 0);
}

const args = process.argv.slice(2);
if (resolve(process.argv[1] ?? "") === resolve(ESTE)) {
  if (args.includes("--hook")) modoHook();
  else if (args.includes("--prueba")) modoPrueba();
  else {
    const raiz = raizGit(process.cwd()) ?? process.cwd();
    const fallos = revisarRepo(raiz);
    if (fallos.length) {
      console.error(`Regla de comentarios: ${fallos.length} línea(s) a corregir\n${fallos.join("\n")}`);
      process.exit(1);
    }
    console.log("Regla de comentarios: sin fallos");
  }
}
