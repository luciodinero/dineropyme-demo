#!/usr/bin/env node
// Regla de comentarios (v1, 2026-12-19; detector v2): ningún comentario puede justificar un arreglo rápido o una chapuza,
// porque los agentes copian lo que ven en el repo y lo toman por la forma correcta de trabajar.
// Un arreglo provisional consciente se marca así, en una sola línea:
//   PARCHE(AAAA-MM-DD): no copiar. Correcto: <cómo debería hacerse>. <issue o nota en estado/HANDOFF>
// Este archivo es igual en todos los repos de Alaiur: si se cambia, se cambia en todos.
//
// Uso:
//   node scripts/revisar-comentarios.mjs            revisa todos los archivos de código del repo (sale con 1 si hay fallos)
//   node scripts/revisar-comentarios.mjs --hook     modo hook de Claude Code (PreToolUse de Bash o PowerShell): solo
//                                                   actúa ante «git commit», revisa lo que entra en el commit y lo
//                                                   bloquea (salida 2) si hay fallos
//   node scripts/revisar-comentarios.mjs --prueba   comprueba el detector con casos fijos
// Solo se revisan comentarios (y docstrings de Python/GDScript): el texto de la interfaz y las cadenas no cuentan.
// Un comentario que de verdad necesite una de esas palabras lleva en la misma línea «revisar-comentarios: ignorar».
// Límite conocido del hook: «git commit <rutas>» no se revisa aquí; lo revisa la CI, que mira el repo entero.

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, resolve, extname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const CARPETAS_FUERA = new Set(["node_modules", "vendor", "third_party", "dist", "build", "target",
  ".git", ".godot", ".svelte-kit", ".next", "coverage"]);
const ESTE = fileURLToPath(import.meta.url);

// Cómo se escriben los comentarios en cada tipo de archivo.
//   linea: marcas de comentario de línea; bloques: [apertura, cierre]; comillas: delimitadores de cadena;
//   multilinea: comillas que pueden cruzar líneas; triple: cadenas """/''' que cuentan como comentario (docstrings);
//   trasEspacio: «#» solo es comentario al principio o tras un espacio (YAML, TOML, shell);
//   charRust: «'» solo abre algo si es un carácter ('a', '\n'): si no, es un lifetime de Rust.
const C = { linea: ["//"], bloques: [["/*", "*/"]], comillas: ["'", '"', "`"], multilinea: ["`"] };
const ALMOHADILLA = { linea: ["#"], bloques: [], comillas: ["'", '"'], multilinea: [] };
const LENGUAJES = {
  js: C, mjs: C, cjs: C, jsx: C, ts: C, mts: C, cts: C, tsx: C,
  rs: { linea: ["//"], bloques: [["/*", "*/"]], comillas: ['"', "'"], multilinea: ['"'], charRust: true },
  css: { linea: [], bloques: [["/*", "*/"]], comillas: ["'", '"'], multilinea: [] },
  scss: { linea: ["//"], bloques: [["/*", "*/"]], comillas: ["'", '"'], multilinea: [] },
  html: { ...C, bloques: [["/*", "*/"], ["<!--", "-->"]] },
  htm: { ...C, bloques: [["/*", "*/"], ["<!--", "-->"]] },
  py: { ...ALMOHADILLA, triple: true }, gd: { ...ALMOHADILLA, triple: true },
  sh: { ...ALMOHADILLA, trasEspacio: true }, yml: { ...ALMOHADILLA, trasEspacio: true },
  yaml: { ...ALMOHADILLA, trasEspacio: true }, toml: { ...ALMOHADILLA, trasEspacio: true },
  ps1: { ...ALMOHADILLA, bloques: [["<#", "#>"]], trasEspacio: true },
  sql: { linea: ["--"], bloques: [["/*", "*/"]], comillas: ["'", '"'], multilinea: [] },
  bat: "bat", cmd: "bat",
};

const L = "[\\p{L}\\p{N}_]";
const MARCA = new RegExp(`(?<!${L})(TODO|FIXME|HACK|XXX)\\s*[:(]`, "u");
const PALABRAS = new RegExp(`(?<!${L})(workaround|work-around|quick[ -]?fix|hot-?fix|chapuza|apaño|ñapa|parche)(?!${L})`, "iu");
const PARCHE_BIEN = /PARCHE\(\d{4}-\d{2}-\d{2}\):.*\bCorrecto:\s*\S/u;
const IGNORAR = "revisar-comentarios: ignorar";

/** Devuelve el motivo del fallo de un texto de comentario, o null si está bien. */
export function revisarComentario(texto) {
  if (PARCHE_BIEN.test(texto)) return null;
  if (texto.includes("PARCHE(")) return "PARCHE sin el formato completo «PARCHE(AAAA-MM-DD): … Correcto: …»";
  const m = texto.match(MARCA) || texto.match(PALABRAS);
  return m ? `«${m[1] ?? m[0]}»: marca un parche con PARCHE(AAAA-MM-DD) o arréglalo bien` : null;
}

/** Texto de los comentarios de cada línea: Map(número de línea desde 1 → texto). */
export function comentarios(texto, ext) {
  const lang = LENGUAJES[ext];
  const res = new Map();
  if (!lang) return res;
  const lineas = texto.split(/\r?\n/);
  if (lang === "bat") {
    lineas.forEach((l, i) => { const m = l.match(/^\s*@?\s*(?:rem(?:\s|$)|::)(.*)$/i); if (m) res.set(i + 1, m[1]); });
    return res;
  }
  const add = (n, s) => res.set(n, (res.get(n) ?? "") + s);
  let bloque = null;      // cierre del comentario de bloque abierto
  let cadena = null;      // delimitador de la cadena abierta
  let triple = null;      // """ o ''' abierto (cuenta como comentario)
  lineas.forEach((l, i) => {
    const n = i + 1;
    if (cadena && !lang.multilinea.includes(cadena)) cadena = null;
    let j = 0;
    while (j < l.length) {
      if (bloque) {
        const k = l.indexOf(bloque, j);
        if (k < 0) { add(n, l.slice(j)); j = l.length; } else { add(n, l.slice(j, k)); j = k + bloque.length; bloque = null; }
        continue;
      }
      if (triple) {
        const k = l.indexOf(triple, j);
        if (k < 0) { add(n, l.slice(j)); j = l.length; } else { add(n, l.slice(j, k)); j = k + 3; triple = null; }
        continue;
      }
      const ch = l[j];
      if (cadena) {
        if (ch === "\\") j += 2;
        else { if (ch === cadena) cadena = null; j++; }
        continue;
      }
      if (lang.triple && (l.startsWith('"""', j) || l.startsWith("'''", j))) { triple = l.slice(j, j + 3); j += 3; continue; }
      const ab = lang.bloques.find(([a]) => l.startsWith(a, j));
      if (ab) { bloque = ab[1]; j += ab[0].length; continue; }
      const ml = lang.linea.find((m) => l.startsWith(m, j));
      if (ml && (!lang.trasEspacio || j === 0 || /\s/.test(l[j - 1]))) { add(n, l.slice(j + ml.length)); break; }
      if (lang.comillas.includes(ch)) {
        if (lang.charRust && ch === "'") {
          const m = l.slice(j).match(/^'(?:\\.[^']*|[^'\\])'/);
          j += m ? m[0].length : 1;
          continue;
        }
        cadena = ch; j++; continue;
      }
      j++;
    }
  });
  return res;
}

/** Fallos de un archivo a partir de su contenido. */
export function revisarTexto(rel, texto) {
  const fallos = [];
  if (texto.includes("\0")) return fallos;
  const lineas = texto.split(/\r?\n/);
  for (const [n, com] of comentarios(texto, extname(rel).slice(1).toLowerCase())) {
    const linea = lineas[n - 1] ?? "";
    if (linea.length > 2000 || linea.includes(IGNORAR)) continue; // minificado o excepción a la vista
    const motivo = revisarComentario(com);
    if (motivo) fallos.push(`${rel}:${n}: ${motivo}\n    ${linea.trim().slice(0, 160)}`);
  }
  return fallos;
}

function seRevisa(rel) {
  if (rel.split(/[\\/]/).some((p) => CARPETAS_FUERA.has(p))) return false;
  if (!LENGUAJES[extname(rel).slice(1).toLowerCase()] || /\.min\.[a-z]+$/i.test(rel)) return false;
  return basename(rel) !== "revisar-comentarios.mjs";
}

function git(raiz, args) {
  return execFileSync("git", ["-C", raiz, ...args], { encoding: "utf8", maxBuffer: 64 << 20 });
}

function archivosDelRepo(raiz) {
  try {
    return git(raiz, ["ls-files", "-z"]).split("\0").filter(Boolean);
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
    if (!seRevisa(rel)) continue;
    const ruta = join(raiz, rel);
    if (resolve(ruta) === resolve(ESTE) || !existsSync(ruta)) continue;
    let texto;
    try { texto = readFileSync(ruta, "utf8"); } catch { continue; }
    fallos.push(...revisarTexto(rel, texto));
  }
  return fallos;
}

/** Lo que va a entrar en el commit: lo preparado en el índice y, con -a/--all, también lo modificado en disco. */
export function revisarCommit(raiz, todo) {
  const fallos = [];
  const lista = (args) => git(raiz, args).split("\0").filter(Boolean);
  const preparados = lista(["diff", "--cached", "--name-only", "-z", "--diff-filter=ACMR"]);
  const vistos = new Set();
  for (const rel of preparados) {
    if (!seRevisa(rel)) continue;
    vistos.add(rel);
    let texto;
    try { texto = git(raiz, ["show", `:${rel}`]); } catch { continue; }
    if (!todo) fallos.push(...revisarTexto(rel, texto));
  }
  if (todo) {
    // con -a entra el contenido del disco de todo lo modificado respecto a HEAD
    let cambiados = [];
    try { cambiados = lista(["diff", "HEAD", "--name-only", "-z", "--diff-filter=ACMR"]); } catch { cambiados = [...vistos]; }
    for (const rel of new Set([...cambiados, ...vistos])) {
      if (!seRevisa(rel)) continue;
      const ruta = join(raiz, rel);
      if (!existsSync(ruta)) continue;
      try { fallos.push(...revisarTexto(rel, readFileSync(ruta, "utf8"))); } catch { /* ilegible: no es código */ }
    }
  }
  return fallos;
}

function raizGit(dir) {
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  } catch { return null; }
}

/** Repos y modo (-a) de cada «git commit» de una orden de Bash o PowerShell. */
export function commitsDeOrden(orden, cwd) {
  // «commit» como subcomando de git, con opciones globales delante (-C <ruta>, -c clave=valor, --algo)
  const ARG = `(?:"[^"]*"|'[^']*'|[^\\s"';&|]+)`;
  const COMMIT = new RegExp(`(?<![\\w-])git((?:\\s+(?:-C|-c)\\s+${ARG}|\\s+--?[\\w-]+(?:=${ARG})?)*)\\s+commit(?![\\w-])([^;&|\\n]*)`, "g");
  const CD = /(?<![\w-])(?:cd|pushd|Set-Location|Push-Location|sl)\s+(?:-Path\s+)?(?:"([^"]*)"|'([^']*)'|([^\s;&|]+))/gi;
  const res = [];
  for (const m of orden.matchAll(COMMIT)) {
    let dir = cwd;
    for (const d of orden.slice(0, m.index).matchAll(CD)) dir = resolve(dir, d[1] ?? d[2] ?? d[3]);
    const c = m[1].match(/-C\s+(?:"([^"]*)"|'([^']*)'|(\S+))/);
    const raiz = raizGit(resolve(dir, c ? (c[1] ?? c[2] ?? c[3]) : "."));
    // -a, --all o una agrupación corta que lleve «a» (-am, -qam); el texto entre comillas no cuenta
    const opciones = m[2].replace(/"[^"]*"|'[^']*'/g, " ");
    const todo = /(?:^|\s)(?:--all\b|-[a-zA-Z]*a[a-zA-Z]*\b)/.test(opciones);
    if (raiz) res.push({ raiz, todo });
  }
  return res;
}

function modoHook() {
  let entrada = {};
  try { entrada = JSON.parse(readFileSync(0, "utf8") || "{}"); } catch { process.exit(0); }
  const commits = commitsDeOrden(String(entrada?.tool_input?.command ?? ""), entrada.cwd || process.cwd());
  const fallos = [];
  for (const { raiz, todo } of commits) {
    for (const f of revisarCommit(raiz, todo)) fallos.push(commits.length > 1 ? `${raiz}/${f}` : f);
  }
  if (!fallos.length) process.exit(0);
  process.stderr.write(`Commit bloqueado por la regla de comentarios (CLAUDE.md, «Comentarios en el código»):\n${fallos.join("\n")}\n`);
  process.exit(2);
}

function modoPrueba() {
  // [extensión, texto, debe fallar]
  const casos = [
    ["js", "// TODO: quitar esto", true], ["py", "# FIXME(alaiur) roto", true], ["ts", "// HACK: así va", true],
    ["js", "/* workaround para el bug de Tauri */", true], ["rs", "// quick fix", true], ["js", "// quickfix", true],
    ["js", "// hotfix de anoche", true], ["sql", "-- chapuza temporal", true], ["js", "// un apaño", true],
    ["js", "// parche rápido", true], ["js", "// PARCHE: sin fecha", true], ["js", "// PARCHE(2026-12-19): no copiar", true],
    ["js", "// PARCHE(2026-12-19): no copiar. Correcto: usar guardar(). Issue: estado.md", false],
    ["js", "console.log(\"TODO OK\");", false], ["sql", "select 'TODO: x' as resultado;", false],
    ["js", "// borrar del servidor todo lo de este espacio", false], ["rs", "/// Escribe en un temporal y lo renombra", false],
    ["js", "// provisional; boot() lo sustituye", false], ["js", "const parcheado = 1; // ok", false], ["js", "// XXXL talla", false],
    ["js", "texto('hotfix') // hotfix revisar-comentarios: ignorar", false], ["js", "// Todo: listo", false],
    // solo comentarios: las cadenas y el texto de la interfaz no cuentan
    ["js", "const t = \"Aplicar parche\";", false], ["ts", "boton('Quick fix')", false],
    ["js", "const u = \"http://x/TODO: y\"; // bien", false], ["js", "const u = 'a//b'; // TODO: sí", true],
    ["js", "const s = `línea\n// TODO: dentro de la plantilla\n`;", false],
    ["js", "/* uno\n   chapuza en la segunda línea */", true], ["js", "const x = 'it\\'s'; // apaño", true],
    ["rs", "fn f<'a>(x: &'a str) {} // parche", true], ["rs", "let c = '\"'; // bien", false],
    ["rs", "let s = \"// TODO: no es comentario\";", false],
    ["css", "a { background: url(http://x/hotfix.png) }", false], ["css", "/* hotfix */", true],
    ["html", "<p>Aplicar parche</p>", false], ["html", "<!-- workaround -->", true],
    ["html", "<script>\nlet a = 1; // TODO: algo\n</script>", true],
    ["py", "\"\"\"Docstring con workaround.\"\"\"", true], ["py", "x = \"hotfix\"  # bien", false],
    ["gd", "## Doc: chapuza", true], ["gd", "var s = \"#ff0000 parche\"", false],
    ["yml", "url: http://a#parche", false], ["yml", "# TODO: x", true], ["sh", "echo $# # hotfix", true],
    ["sh", "echo \"quick fix\"", false], ["toml", "nombre = \"parche\" # bien", false],
    ["ps1", "<# workaround #>", true], ["bat", "rem hotfix", true], ["bat", ":: apaño", true], ["bat", "echo parche", false],
    ["json", "{\"a\": \"// TODO: x\"}", false],
  ];
  let mal = 0;
  for (const [ext, texto, falla] of casos) {
    if ((revisarTexto(`x.${ext}`, texto).length > 0) !== falla) { mal++; console.error(`MAL (${ext}): ${texto}`); }
  }
  // detección de «git commit» y de -a en la orden
  const cwd = process.cwd();
  const ordenes = [
    ["git commit -m \"x\"", 1, false], ["git commit -am \"x\"", 1, true], ["git commit --all -m x", 1, true],
    ["git commit -m \"añadir a\"", 1, false], ["git log --grep commit", 0, false], ["echo git commit", 1, false],
    ["git -C . commit -qam x", 1, true], ["Set-Location .; git commit -m x", 1, false],
  ];
  if (raizGit(cwd)) {
    for (const [orden, n, todo] of ordenes) {
      const r = commitsDeOrden(orden, cwd);
      if (r.length !== n || (n && r[0].todo !== todo)) { mal++; console.error(`MAL (orden): ${orden}`); }
    }
  }
  const total = casos.length + (raizGit(cwd) ? ordenes.length : 0);
  console.log(mal ? `${mal} casos mal de ${total}` : `${total} casos bien`);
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
