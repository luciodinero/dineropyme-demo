# Instrucciones para agentes (Codex y otros)

Las reglas de este repo están en `CLAUDE.md` y valen para cualquier agente, no solo para Claude: léelo antes de tocar nada.

La regla de comentarios se repite aquí porque se aplica siempre:

## Comentarios en el código (regla común de todos los repos, v1 2026-12-19)
Los agentes copian lo que ven en el repo y lo toman por la forma correcta de hacer las cosas. Un comentario que justifica un arreglo rápido convierte la chapuza en norma para el siguiente agente.
- Los comentarios explican el *porqué* de lo que no es obvio (una decisión, una restricción, un caso límite, una lección). No narran lo que el código ya dice ni cuentan cómo se llegó a él.
- Prohibido justificar en un comentario un arreglo rápido, un duplicado o una lógica rara («lo hice así porque fallaba X»). Se arregla bien o se marca como parche.
- Un parche consciente se marca en una sola línea, sin justificarlo: `PARCHE(AAAA-MM-DD): no copiar. Correcto: <cómo debería hacerse>. <issue o nota en el archivo de estado>`. Nunca se copia un código marcado como PARCHE.
- Antes de escribir una función, buscar si ya existe una que haga lo mismo y reutilizarla. Si se duplica por necesidad, se marca como PARCHE.
- Nada de `TODO:`, `FIXME:`, `HACK:` ni «workaround/hotfix/quick fix/chapuza/apaño» en el código: lo pendiente va al archivo de estado del proyecto o a un issue.
- Al cambiar código, actualizar o borrar los comentarios que dejen de ser ciertos. Un comentario falso es peor que ninguno.
- Comprobación: `node scripts/revisar-comentarios.mjs` antes de cada commit (sale con 1 si hay fallos; solo mira comentarios y docstrings, no el texto de la interfaz). En Claude Code lo hace solo un hook de `.claude/settings.json` (Bash y PowerShell), que revisa lo que entra en el commit y lo bloquea. La CI revisa el repo entero. El script es igual en todos los repos: si se cambia, se cambia en todos.
