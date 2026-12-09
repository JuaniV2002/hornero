# Hornero: design spec for timer, Recetas, daily idea, "Ideas para ahora" and the plan's "Receta" tab

Scope: four features, plus the two tabs of the plan screen (section 11), on top of `public/index.html`. Sections 1 to 10 were written against commit e8063a6; section 11 and the mockup's base CSS are against 9866de8. Light mode only. Targets are iPhone 13 mini (375x812) and iPhone 13 (390x844). Nothing here adds a dependency, a font or a remote asset.

Merged into Recetas: the "Favoritos" filter of the Cuaderno and the separate "Recetario" tab of earlier versions of this spec are now one thing, the "Recetas" segment of the Cuaderno (section 5).

A static mockup of the tight screens is in `docs/mockup-features.html` (open it for the index of states; `?s=<state>` shows one, `&safe=1` adds the home-indicator inset at the bottom). Its base CSS and step-card code are copied from `index.html`; its new CSS is the block in section 10 of this file. The plan-screen states (`plan-*`) belong to section 11.

## 1. What stays, what is new

The app has three materials and this spec keeps them:

- Leather (header, tab bar, main buttons): chrome.
- Yellow pad (`.pad`): what the couple writes or keeps. Recipes go here.
- White index card (`.ficha`): what the oven says. Oven steps stay here.

One new surface: the oven glass (`.glass`), a dark panel with amber digits. It is the oven drawing's own window (`#g-glass`, `#FFC07E`) at full width, used only for the running clock and its mini strip in the header. It is flat: no pulsing, no glow animation. If it reads as too much on the phone, the fallback is one line: drop `.glass` colors and render the same markup on a `.ficha` with `.code` ink digits.

Everything else reuses existing classes: `.title`, `.sub`, `.btn`, `.btn-main`, `.btn-wide`, `.quiet`, `.field`, `.lbl`, `.err`, `.pad`, `.pad.ruled`, `.ficha`, `.wait`, `.rot`, `.row`, `.blank`, `.pill`, `.n`, `.seg`, `.tip`, `stepCard()`, `toast()`, `confirm()`.

### Views

| View id | What | Tab lit | Back button label |
|---|---|---|---|
| `v-cook` | Running timer | the one lit before | Volver |
| `v-book` | Cuaderno (exists today), now "Recetas" and "Historial" (5.1) | Cuaderno | none |
| `v-rnew` | Add a recipe (paste or photo) | Cuaderno | Cuaderno |
| `v-redit` | Review a new recipe, or edit one of their own | Cuaderno | Cuaderno (Volver when editing) |
| `v-today` | Idea of the day | Cocinar | Cocinar |
| `dialog#avisos` | Notifications sheet | unchanged | none (closes with its button, Esc or backdrop tap) |

`v-plan` is not a new view, but it gains two tabs, "En el horno" and "Receta" (section 11). There is no screen for a recipe alone: a saved dish opens `v-plan`. The recipe page (`article.pad.ruled.page`, 11.3) is one component shared by `v-today` and that tab.

`show()` gains the new ids. The back button is shown on every view in this table that has a label.

### Header and tab bar changes

- Header right side gets a bell button (`.bell`, 44x44, `aria-label="Avisos"`) that opens the Avisos sheet. It carries an amber dot (`.bell.off`) while notifications are not active on this phone. Hidden on the gate.
- While a cooking exists, the header also holds the live strip (`button.live`) under the stitched line, on every view except `v-cook`. Tapping it opens `v-cook`.
- Tab bar: unchanged. Two tabs, Cocinar and Cuaderno. Recipes live in the Cuaderno (section 5).

```html
<!-- inside .bar-in, after .brand -->
<button class="bell off" id="bell" type="button" aria-label="Avisos">
  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 17v-6a6 6 0 0 1 12 0v6l1.5 2h-15zM10 21a2.2 2.2 0 0 0 4 0"/></svg>
</button>
<!-- inside .bar, after .bar-in -->
<button class="live" id="live" type="button" hidden><b>Pollo al horno con papas</b><time>24:10</time></button>
```

## 2. Primary action per screen

One brown `.btn-main` at most per screen or state. Everything else is cream `.btn` or `.quiet`.

| Screen or state | Primary (`.btn-main`) | Secondary |
|---|---|---|
| Plan, "En el horno" | Empezar cocción | Guardar en recetas, nota (as today) |
| Plan, "Receta" | none (reading is the action) | `.btn` Editar receta on a recipe of their own; on error `.btn` Reintentar |
| Plan, another cooking running | none | `.btn` Ver la cocción en marcha |
| Timer: preheating | none (waiting is the action) | `.btn` Ya está en el horno, `.btn` Pausar |
| Timer: waiting for food | Ya está en el horno | `.quiet` Cancelar cocción |
| Timer: running | none | `.btn` Pausar, `.quiet` Cancelar cocción |
| Timer: reminder due | Hecho | `.btn` Pausar |
| Timer: change program | Ya cambié el programa | `.quiet` Cancelar cocción |
| Timer: paused | Seguir | `.quiet` Cancelar cocción |
| Timer: done | Anotar cómo salió (plan has an id) or Cerrar | `.quiet` Cerrar |
| Avisos sheet: not installed | Entendido | `.quiet` Seguir sin avisos (only when it came from Empezar cocción) |
| Avisos sheet: can ask | Activar avisos | `.quiet` Ahora no |
| Avisos sheet: active | Listo | switches, hour, `.btn` Mandar un aviso de prueba |
| Avisos sheet: blocked or unsupported | Listo | none |
| Cocinar home | Ver cómo hornearlo (unchanged) | recipe chip, "Ideas para ahora" rows |
| Cuaderno, "Recetas", empty | Agregar receta | none |
| Cuaderno, "Recetas", with recipes | none (rows are the action) | the "Agregar receta" line that opens the list |
| Cuaderno, "Historial" | none (rows are the action) | when empty, `.btn` Consultar un plato (as today) |
| Add recipe | Leer receta | `.btn` Usar una foto, `.quiet` Escribirla a mano |
| Review recipe | Guardar receta (Guardar cambios when editing) | `.quiet` Descartar (Cancelar when editing) |
| Idea of the day | Guardar en recetas | `.btn` Empezar cocción |

## 3. Feature 1: cooking timer

There is one oven, so there is one cooking at a time, shared by both phones. The server owns its state; either phone can confirm, pause or cancel. The client draws the clock from server timestamps and never counts on its own.

### 3.1 Plan screen

Add under `#plan-meta`, before `#plan-steps` (both now inside the `#plan-oven` panel, section 11.1):

```html
<button class="btn btn-main btn-wide" id="cook-start" type="button">Empezar cocción</button>
```

Rules:

- Shown when the plan has at least one step. Plans with no steps keep the "Para esto no hace falta horno" card and get no button.
- Works for plans without an id (idea of the day): the cooking stores a snapshot of the plan and dish name.
- If a cooking is running for this same plan: the button reads `Ver el reloj` and opens `v-cook`.
- If a cooking is running for another dish: replace it with `<p class="sub">Ya hay una cocción en marcha: Pollo al horno con papas.</p>` and a cream `.btn.btn-wide` `Ver la cocción en marcha`.
- While the start request is in flight: disabled, text `Empezando…`. On failure: toast with the error and the button comes back.
- Reminders show on the static step card as extra lines in `.how`, after the preheat line: `A los 25 min: dalo vuelta.`

Tapping it, in order: if notifications were never asked on this phone, open the Avisos sheet first (section 4) and start after it closes, whatever the answer. Then start the cooking and open `v-cook`.

### 3.2 Timer screen `v-cook`

```html
<section id="v-cook" hidden>
  <h1 class="title" tabindex="-1">Pollo al horno con papas</h1>
  <div class="glass" id="cook-glass">
    <p class="what" id="cook-what" aria-live="polite">Paso 1 de 2: Cocción</p>
    <time class="clock" id="cook-clock" role="timer"><i>2</i><i>4</i><i class="c">:</i><i>1</i><i>0</i></time>
    <div class="burn" id="cook-burn">
      <progress max="50" value="26" aria-label="Avance del paso"></progress>
      <i style="left:50%"></i>
    </div>
    <p class="next" id="cook-next" aria-live="polite">En 4 min: <b>dalo vuelta</b></p>
    <p class="ends" id="cook-ends">Termina a eso de las 21:14</p>
  </div>
  <aside class="pad now" id="cook-now" hidden>
    <h2>Dalo vuelta</h2>
    <p class="sub">Quedan 25 min de este paso.</p>
    <button class="btn btn-main btn-wide" type="button">Hecho</button>
  </aside>
  <button class="btn btn-main btn-wide" id="cook-go" type="button">Ya está en el horno</button>
  <p class="sub hint" id="cook-hint"></p>
  <div id="cook-step"><!-- stepCard(current step) --></div>
  <aside class="pad tip" id="cook-tip" hidden><!-- plan.tip, done state only --></aside>
  <button class="btn btn-wide" id="cook-pause" type="button">Pausar</button>
  <button class="quiet" id="cook-cancel" type="button">Cancelar cocción</button>
  <p class="sub hint" id="cook-nopush" hidden>Sin avisos en este teléfono. Mirá el reloj acá.</p>
</section>
```

The clock shows minutes and seconds, with minutes running up to 300 (`70:00`, not `1:10:00`): the plan and the oven panel both talk in minutes. Each character sits in its own `<i>` cell because American Typewriter has no tabular figures and the digits would jitter.

`.burn` is the current step only: `<progress>` is elapsed minutes over step minutes, and each `<i>` tick is a reminder at `left: at_min / minutes`. Hidden outside the running and paused states.

`#cook-step` always holds the existing `stepCard()` of the step the oven should be set to, so the program code, drawing, temperature and level are the same card the couple already knows.

| State | `.what` | Clock | `.next` | `#cook-go` | Other |
|---|---|---|---|---|---|
| Preheating | Precalentando | preheat left, amber | Después: meter la comida | cream `.btn`: Ya está en el horno | hint: `¿Ya está caliente? Meté la comida y tocá el botón.` Pausar shown |
| Waiting for food | Meté la comida (after preheat) or Prendé el horno y meté la comida (no preheat) | step 1 minutes, grey (`.glass.idle`) | El reloj arranca cuando toques el botón | `.btn-main`: Ya está en el horno | Pausar hidden |
| Running | Paso 1 de 2: Cocción (one step: just the purpose) | step time left, amber | next event, see below | hidden | Pausar shown, `.burn` shown |
| Reminder due | as Running | as Running | as Running | hidden | `#cook-now` shown with the reminder text |
| Change program | Cambiá el programa | next step minutes, grey | El reloj arranca cuando toques el botón | `.btn-main`: Ya cambié el programa | `#cook-step` shows the new step. Pausar hidden |
| Paused | En pausa | frozen, grey | Los avisos también están en pausa | `.btn-main`: Seguir | Pausar hidden |
| Done | Se cumplió el tiempo | the word `Listo` | Ya se puede sacar del horno | `.btn-main`: Anotar cómo salió, or Cerrar when the plan has no id | `#cook-tip` shown; Cancelar becomes `.quiet` Cerrar; `#cook-step` hidden |

`.next` while running, always the nearest event:

- `En 4 min: dalo vuelta` (reminder text with its first letter lowercased)
- `En 12 min: cambiar a P07, 230 °C, nivel B`
- `En 8 min: listo`
- under one minute: `En menos de 1 min: …`

`.ends` shows `Termina a eso de las 21:14` in Preheating, Running and Reminder states (sum of what is left, confirmations not counted). Hidden otherwise.

Behavior:

- The preheat clock starts on "Empezar cocción". Step clocks start only on a tap: "Ya está en el horno" for step 1 and "Ya cambié el programa" for each later step. Those two confirmations are the only ones.
- "Ya está en el horno" is available during preheat too (cream), for an oven that got hot early. It turns brown when the preheat ends.
- Only step 1 preheats. A `preheat_min` above 0 on a later step is ignored by the timer; the change state adds the hint `El horno tarda unos minutos en llegar a 230 °C.`
- A reminder never stops the clock. "Hecho" hides the card on this phone only; it also hides by itself at the next event.
- Pausar freezes the clock and the pushes. Available in Preheating, Running and Reminder states.
- Cancelar cocción asks `confirm('¿Cancelar la cocción? Se apagan los avisos, el horno no.')`, then returns to where the user was with the toast `Cocción cancelada`.
- "Anotar cómo salió" closes the cooking and opens the plan with the note editor focused. "Cerrar" closes the cooking and goes back.
- Done stays until someone closes it, on both phones.
- Opening the app, coming back to it (`visibilitychange`) and every confirmation refetch the cooking.

Live strip (header), by state:

| State | Text | Time |
|---|---|---|
| Preheating | Precalentando | preheat left |
| Waiting for food | Meté la comida | none |
| Running, Reminder | dish name | step time left |
| Change program | Cambiá a P07 | none |
| Paused | En pausa | frozen |
| Done | Listo: pollo al horno con papas | none |

### 3.3 Pushes

All cooking pushes go to both phones and open `/?v=cook`. iOS decides sound and vibration.

| Moment | Title | Body |
|---|---|---|
| Preheat ends | Horno caliente | Meté la comida y tocá "Ya está en el horno". |
| Reminder | the reminder text, e.g. Dalo vuelta | Pollo al horno con papas: quedan 25 min de este paso. |
| A step ends and another follows | Cambiá el horno a P07 | 230 °C, nivel B, 8 min. Tocá cuando lo cambies. |
| Last step ends | Listo: pollo al horno con papas | Se cumplió el tiempo. Ya se puede sacar del horno. |
| A confirmation is still pending after 3 min (once) | ¿Ya está en el horno? or ¿Ya cambiaste a P07? | El reloj está esperando. |
| Test from the Avisos sheet | Hornero | Así suenan los avisos. |
| Daily idea (section 6) | Hoy: empanadas de atún | Tocá para ver la receta y cómo hornearla. Opens `/?v=today`. |

### 3.4 States the matrix asks for

| Case | What the user sees |
|---|---|
| Empty (no cooking) | No live strip. `/?v=cook` with nothing running goes to Cocinar with the toast `No hay ninguna cocción en marcha`. |
| Loading | Start button: `Empezando…`. Confirm buttons: disabled while the request is in flight. Opening `v-cook` cold: `.glass.idle` with `.what` `Abriendo el reloj…` and the clock as `--:--`. |
| Error | Start or confirm failed: toast with the message, button enabled again. Refetch failed while a cooking is on screen: keep drawing from the last timestamps and show under the glass `<p class="err">Sin conexión. El reloj sigue y los avisos llegan igual.</p>`. |
| Permission denied or not asked | Timer works on screen. `#cook-nopush` is shown, the bell keeps its dot. |

## 4. Avisos: permission, install card, settings

One native `<dialog class="sheet" id="avisos">` opened with `showModal()`. It is a bottom sheet with the desk paper as background. It shows exactly one of the panels below.

When it opens by itself: once per phone, the first time Cocinar is shown after the gate (key `hornero_avisos_seen`), and once more on the first "Empezar cocción" if notifications are still not active. After that only the bell opens it.

Which panel:

1. Push is not available in this browser and the app is not running from the Home Screen: Install.
2. Running from the Home Screen but push is not available: Unsupported.
3. Permission not asked yet: Ask.
4. Permission denied: Blocked.
5. Permission granted: Settings.

### Install (running in Safari)

```html
<h2>Primero, Hornero a la pantalla de inicio</h2>
<p>El iPhone solo deja mandar avisos a las apps que están en la pantalla de inicio. Son tres pasos:</p>
<ol class="steps">
  <li><span class="n">1</span><span>Tocá Compartir <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V3M8 7l4-4 4 4M7 11H5v10h14V11h-2"/></svg> en Safari.</span></li>
  <li><span class="n">2</span><span>Elegí <b>Agregar a inicio</b>.</span></li>
  <li><span class="n">3</span><span>Abrí Hornero desde el ícono nuevo. Te va a pedir el código de la casa otra vez.</span></li>
</ol>
<button class="btn btn-main btn-wide">Entendido</button>
<button class="quiet">Seguir sin avisos</button>
```

The steps are numbered because they are a sequence. Step 1 shows the glyph and does not say where the button is, because Safari moves it between versions. `Seguir sin avisos` is only shown when the sheet came from "Empezar cocción".

### Ask

```html
<h2>¿Te aviso?</h2>
<p>El teléfono suena cuando hay que dar vuelta la comida, cambiar el programa o sacarla. Y a la mañana llega una idea para cocinar.</p>
<button class="btn btn-main btn-wide">Activar avisos</button>
<button class="quiet">Ahora no</button>
```

"Activar avisos" calls the system permission prompt directly from the tap. While subscribing: disabled, `Activando…`. Granted: toast `Avisos activados`, panel switches to Settings. Denied: panel switches to Blocked. Subscription failed: `<p class="err">No pude activar los avisos. Probá de nuevo.</p>` under the button.

### Settings (active)

```html
<h2>Avisos</h2>
<p class="sub">Activados en este teléfono.</p>
<div class="ficha opts">
  <label class="opt"><span>Idea del día<small>Un plato sugerido cada mañana.</small></span>
    <input class="sw" type="checkbox" role="switch" id="daily-on" checked></label>
  <label class="opt"><span>Hora<small>La misma para los dos teléfonos.</small></span>
    <select class="field" id="daily-hour"><option>7:00</option><option>8:00</option><option selected>9:00</option><!-- 6:00 to 21:00 --></select></label>
</div>
<button class="btn btn-main btn-wide">Listo</button>
<button class="btn btn-wide">Mandar un aviso de prueba</button>
<button class="quiet">Desactivar avisos en este teléfono</button>
```

- Changes save on change, optimistic, like the save button of the plan screen: on failure the control goes back and a toast shows the error.
- With "Idea del día" off, the Hora row is disabled (`disabled` on the select, row at 60% opacity).
- "Mandar un aviso de prueba": toast `Aviso enviado. Tiene que llegar en unos segundos.`
- "Desactivar avisos en este teléfono": `confirm('¿Desactivar los avisos en este teléfono?')`, then the panel goes back to Ask.
- Loading the settings: controls disabled until they arrive. Load failed: `<p class="err">No pude cargar los ajustes.</p>` and a `.btn` `Reintentar`.

### Blocked

```html
<h2>Avisos bloqueados</h2>
<p>Este teléfono no deja que Hornero mande avisos. Para cambiarlo: Ajustes del iPhone, Notificaciones, Hornero, Permitir notificaciones.</p>
<button class="btn btn-main btn-wide">Listo</button>
```

### Unsupported

```html
<h2>Este iPhone no recibe avisos</h2>
<p>Hace falta una versión más nueva de iOS. Actualizá el iPhone y volvé a probar. Mientras tanto, el reloj funciona con la app abierta.</p>
<button class="btn btn-main btn-wide">Listo</button>
```

## 5. Feature 2: Recetas, inside the Cuaderno

The Cuaderno keeps two lists. "Recetas" is what the couple decided to keep. "Historial" is everything they asked, and it fills by itself. A recipe is not a separate object: it is a Cuaderno row with the saved flag on (section 8). Every row opens the plan screen with its two tabs (section 11), so anything in "Recetas" can be read and cooked from the same place.

A dish gets into "Recetas" in two ways:

- A dish they asked for: "Guardar en recetas" on its plan screen (11.6). It keeps the recipe the assistant wrote.
- A recipe of their own: "Agregar receta" here, pasted, photographed or typed (5.2, 5.3). When it is saved the assistant makes the oven plan for it, so it can be cooked right away. Their text stays as they wrote it.

Mockup states: `book`, `book-empty`, `book-history`, `rnew`, `rnew-wait`, `redit`, `redit-wait`; the chip is in `home`. The edit mode of `v-redit` (5.3) has no state of its own: it is the same form with other words.

### 5.1 Cuaderno `v-book`

```html
<section id="v-book" hidden>
  <div class="book-head">
    <h1 class="title" tabindex="-1">Cuaderno</h1>
    <div class="seg" role="radiogroup" aria-label="Qué mostrar">
      <input class="sr" type="radio" name="f" id="f-fav" value="fav" checked><label for="f-fav">Recetas</label>
      <input class="sr" type="radio" name="f" id="f-all" value=""><label for="f-all">Historial</label>
    </div>
  </div>
  <div class="pad book" id="book"><!-- ul > li > button.row, painted by renderBook() --></div>
</section>
```

```html
<!-- first line of the "Recetas" list -->
<li><button class="row add" type="button" id="rec-add"><span class="plus" aria-hidden="true">+</span><span class="mid"><b>Agregar receta</b></span></button></li>
```

- It is today's view and today's `renderBook()`. The two radios keep their ids; they swap places, change their labels, and "Recetas" is the one checked when the app opens. It is what they come back for.
- "Recetas" filters by the saved flag. "Historial" shows every row, the ones in "Recetas" too.
- Rows are today's `.row`: dish, program pills, date and quantity, and the note in handwriting. Newest first, painted from the localStorage copy first.
- The gold star in the margin column marks saved rows on "Historial" only (screen-reader text `En recetas: `). On "Recetas" every row is saved, so the column stays clear and the only thing written in it is the "+".
- "Agregar receta" is the first line of the "Recetas" list, written like a line of the notebook: a "+" in the margin column, the words in the softer ink (`--ink-2`), no chevron, 52px tall. It opens `v-rnew`. It is not painted on "Historial", nor while the list is empty, loading or in error (the empty state has its own button).
- A row opens the plan screen on "En el horno", with the back button `Cuaderno`, as today. Coming back, the Cuaderno shows the segment it was on.

| State | What the user sees |
|---|---|
| Recetas, empty (first use) | `.blank`: `Todavía no hay recetas. Abrí un plato y tocá "Guardar en recetas", o agregá una tuya.` with a `.btn.btn-main` `Agregar receta` |
| Recetas, with recipes | The "Agregar receta" line, then the saved rows |
| Historial, empty | As today: `El cuaderno está vacío. Cada plato que consulten queda anotado acá.` with a `.btn` `Consultar un plato` |
| Historial, with rows | Every row; the saved ones carry the star |
| Loading (nothing cached) | As today: `.blank` `Abriendo el cuaderno…` |
| Error (nothing cached) | As today: `.blank` with the message and `.btn` `Reintentar` |
| Error (list cached) | As today: the cached list stays, toast with the message |

### 5.2 Add `v-rnew`

```html
<section id="v-rnew" hidden>
  <h1 class="title" tabindex="-1">Receta nueva</h1>
  <p class="sub">Pegá el texto o usá una foto. Antes de guardar la revisás.</p>
  <p class="err" id="rnew-err" role="alert" hidden></p>
  <form class="pad form" id="rnew" novalidate>
    <label class="lbl" for="rtext">Texto de la receta</label>
    <textarea class="field" id="rtext" rows="6" maxlength="8000" placeholder="Pegala como esté: ingredientes y pasos."></textarea>
    <button class="btn btn-main btn-wide" id="rnew-go">Leer receta</button>
  </form>
  <p class="or">o</p>
  <label class="btn btn-wide file">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3.5L9 6h6l1.5 2H20v11H4z"/><circle cx="12" cy="13.2" r="3.2"/></svg>
    Usar una foto
    <input class="sr" type="file" accept="image/*" id="rphoto">
  </label>
  <button class="quiet" type="button" id="rnew-hand">Escribirla a mano</button>
  <div class="ficha wait" id="rnew-wait" role="status" hidden><!-- h2 + .rot --></div>
</section>
```

- One file input covers both camera and library: iOS offers the choice itself. Choosing a photo starts reading at once; there is no preview, so no thumbnail is needed (the CSP would block a `blob:` preview anyway).
- The error goes above the form, so it shows without scrolling whichever of the two ways failed.
- "Leer receta" with an empty textarea focuses it and does nothing else.
- "Escribirla a mano" opens `v-redit` empty.

| State | What the user sees |
|---|---|
| Loading | Form, photo button and quiet link hidden. `.ficha.wait` with `<h2>Leyendo la receta</h2>` and the four `.rot` lines: `Mirando lo que mandaste…`, `Separando los ingredientes…`, `Ordenando los pasos…`, `Ya casi…`. No oven drawing. Screen-reader text: `Leyendo la receta. Tarda unos segundos.` |
| Error: could not read | Form comes back with its text kept. `.err`: `No pude leer la receta. Probá con una foto más nítida o pegá el texto.` |
| Error: not a recipe | `.err`: `Eso no parece una receta. Probá con otra foto o pegá el texto.` |
| Error: network or timeout | `.err` with the existing messages (`No hay conexión…`, `Tardó demasiado…`) |
| Photo permission denied | iOS handles it inside its own picker; the app sees no file and stays as it was. |

### 5.3 Review and edit `v-redit`

```html
<section id="v-redit" hidden>
  <h1 class="title" tabindex="-1">Revisá la receta</h1>
  <p class="sub">Corregí lo que haga falta. Un ingrediente o un paso por renglón.</p>
  <form class="pad form" id="redit" novalidate>
    <label class="lbl" for="r-title">Título</label>
    <input class="field" id="r-title" type="text" maxlength="120" autocomplete="off" required>
    <label class="lbl" for="r-yield">Rinde (opcional)</label>
    <input class="field" id="r-yield" type="text" maxlength="60" autocomplete="off" placeholder="Ej.: 12 empanadas, o para 4">
    <label class="lbl" for="r-ing">Ingredientes</label>
    <textarea class="field" id="r-ing" rows="7" maxlength="4000"></textarea>
    <label class="lbl" for="r-steps">Pasos</label>
    <textarea class="field" id="r-steps" rows="8" maxlength="8000"></textarea>
    <button class="btn btn-main btn-wide" id="redit-save">Guardar receta</button>
    <p class="err" id="redit-err" role="alert" hidden></p>
  </form>
  <button class="quiet" type="button" id="redit-drop">Descartar</button>
  <div class="ficha wait" id="redit-wait" role="status" hidden><!-- h2 + .rot --></div>
</section>
```

Two plain textareas, one item per line. No per-item editor: pasting, fixing and reordering are all just typing.

- Empty title: `.err` `Ponele un título.` and focus the field. No ingredients and no steps: `.err` `Falta al menos un ingrediente o un paso.`
- "Descartar" asks `confirm('¿Descartar esta receta?')` only when something was read or typed.

Saving a new recipe is one request that also asks the assistant for the oven plan (section 8), so it is a waiting state and not a disabled button.

| State | What the user sees |
|---|---|
| Saving | Form and "Descartar" hidden. `.ficha.wait` with `<h2>Guardando la receta</h2>` and the four `.rot` lines: `Anotando la receta…`, `Viendo cómo va al horno…`, `Eligiendo el programa…`, `Ya casi…`. Screen-reader text: `Guardando la receta y armando el plan del horno. Tarda unos segundos.` |
| Saved | The new row's plan screen, on "En el horno", back button `Cuaderno`, toast `Receta guardada`. The dish is in "Recetas" and in "Historial", and "Empezar cocción" is right there |
| Failed | The form comes back with everything that was typed. `.err`: `No pude guardar la receta. Probá de nuevo.`, or the existing network and timeout messages. Nothing is saved half-way: the row exists only once it has its plan |
| Recipe that needs no oven | Saved like any other. Its plan has no steps, and "En el horno" shows the existing "Para esto no hace falta horno" card |

The same view edits a recipe of their own. It is reached from "Editar receta" on the plan's "Receta" tab (11.2).

- Title `Editar receta`, button `Guardar cambios`, quiet `Cancelar`, back button `Volver`.
- Saving an edit is a plain write, with no model call: the button is disabled and reads `Guardando…`, then the plan screen comes back on "Receta" with the toast `Receta guardada`. On failure, `.err` with the message; nothing typed is lost.
- The oven plan is not asked again. When the change calls for a new plan, "Pedir otra sugerencia" does it (11.5).
- Only their own recipes can be edited. A recipe the assistant wrote has no "Editar receta".

### 5.4 A saved dish

There is no recipe screen. A row of "Recetas" opens the plan screen of section 11. What a recipe screen would do lives there:

| They want to | Where |
|---|---|
| Read the recipe | "Receta" tab (11.3) |
| Cook it | "Empezar cocción" on "En el horno" (3.1). No model call: the plan is already on the row |
| Edit it (their own only) | "Editar receta" under the page on "Receta" (5.3) |
| Take it out of "Recetas" | A dish they asked for: tap `En recetas` again (11.6). A recipe of their own: delete it |
| Delete it | "Borrar del cuaderno" in the shared footer, as today |

- A recipe of their own is marked twice: `Con tu receta` as a small italic line in `#plan-meta` on "En el horno" (same as `De tu cuaderno`), and `Tu receta` on "Receta" (11.2).
- "Borrar del cuaderno" asks `confirm('¿Borrar Empanadas de atún del cuaderno?')` as today. When the row is in "Recetas" the question adds a second sentence: `También se va de tus recetas.` Toast `Borrado del cuaderno`, as today.
- A row that the other phone deleted behaves as any Cuaderno row does today.

### 5.5 Chip on Cocinar

Right after `#dish`, inside the ask form:

```html
<p class="using" id="using" hidden>
  <button class="chip" type="button"><span>En tus recetas: <b>Empanadas de atún</b></span><span class="go" aria-hidden="true">›</span></button>
</p>
```

- Appears on `input` when the typed dish (4 characters or more, compared with the same normalization as the server key) equals the name of a dish in "Recetas", is contained in one, or contains one. Several matches: exact first, then their own recipes, then the shortest name.
- Tapping it opens that dish's plan screen (back button `Cocinar`). No model call: it is a shortcut to something they already have.
- Ignoring it and tapping "Ver cómo hornearlo" asks as always. The ask never carries a recipe.
- It reads from the phone's copy of the Cuaderno. No saved dishes, or the Cuaderno not loaded yet: no chip, nothing else changes.
- It takes one 48px row and pulls up into the field's 16px margin, so the form stays on the 32px rule grid. Long names are cut with an ellipsis. The chip is 30px tall and its `::after` stretches the tap area to 44px.

### 5.6 Copy, and the words that change in the app

| Where | Text |
|---|---|
| Cuaderno segments | `Recetas`, `Historial`; the group label for screen readers stays `Qué mostrar` |
| First line of "Recetas" | `Agregar receta`, with a "+" in the margin |
| "Recetas", empty | `Todavía no hay recetas. Abrí un plato y tocá "Guardar en recetas", o agregá una tuya.` and the button `Agregar receta` |
| Star on "Historial" rows, screen readers | `En recetas: ` |
| Saving a new recipe | `Guardando la receta`; lines `Anotando la receta…`, `Viendo cómo va al horno…`, `Eligiendo el programa…`, `Ya casi…` |
| Recipe saved, new or edited | toast `Receta guardada` |
| Recipe not saved | `No pude guardar la receta. Probá de nuevo.` |
| Editing | `Editar receta`, `Guardar cambios`, `Guardando…`, `Cancelar` |
| Delete, when the row is in "Recetas" | `¿Borrar Empanadas de atún del cuaderno? También se va de tus recetas.` |
| Chip on Cocinar | `En tus recetas: Empanadas de atún` |
| Plan screen | 11.7 |

Words already in `public/index.html` that change. Ids, values and the API stay as they are.

| Line | Becomes |
|---|---|
| 317 to 319, the two segments | `Recetas` first and checked (`#f-fav`), then `Historial` (`#f-all`) |
| 307 and 594, `#fav-txt` | `Guardar en recetas` and, pressed, `En recetas` |
| 626, the two toasts | `Guardado en recetas`, `Sacado de recetas` |
| 758, the filtered list when empty | The "Recetas, empty" text and button above |
| 766 to 768, star and its screen-reader text | Only when "Historial" is showing; `En recetas: ` |
| 639, delete question | Second sentence when the row is saved |
| 366 to 374, API comment | `recipe`, `recipe_src` and the routes of section 8 |

## 6. Feature 3: idea of the day

### 6.1 Push and card

Push at the chosen hour (default 9:00) to every phone with "Idea del día" on: title `Hoy: empanadas de atún`, opens `/?v=today`.

A dismissed push must not lose the idea, so it is also the last row of the "Ideas para ahora" card on Cocinar (section 7) whenever today has one. That row does not depend on notifications being active.

The idea is either a dish they already have in "Recetas" or a new one (section 8). When it is a saved dish, the push and the "Hoy" row open that dish's plan screen (back button `Cocinar`) and `v-today` is not used. If that row is deleted or taken out of "Recetas" during the day, they open `v-today` again: the idea keeps its own plan and recipe.

### 6.2 Screen `v-today`

```html
<section id="v-today" hidden>
  <h1 class="title" tabindex="-1">Empanadas de atún</h1>
  <p class="sub">La idea de hoy. Rinde 12 empanadas.</p>
  <button class="btn btn-main btn-wide" id="today-save">Guardar en recetas</button>
  <article class="pad ruled page"><!-- Ingredientes + Pasos, the page of 11.3 --></article>
  <h2 class="sec">En el horno</h2>
  <div id="today-steps"><!-- stepCard() per step --></div>
  <aside class="pad tip"><h3>Consejo</h3><p></p></aside>
  <button class="btn btn-wide" id="today-cook" type="button">Empezar cocción</button>
</section>
```

- "Guardar en recetas": disabled with `Guardando…`. Then the idea is a Cuaderno row with the saved flag, its plan and its recipe, and the app opens that row's plan screen on "En el horno" (back button `Cocinar`) with the toast `Guardado en recetas`. From then on the "Hoy" row and the push open that screen. On failure, a toast with the error and the button comes back.
- "Empezar cocción" follows the plan-screen rules in 3.1.
- The page is the shared recipe component (11.3). Here the oven cards follow on the same screen, so the page carries no oven slips. Until it is saved the idea has no Cuaderno row, so it has no tabs, no note and no re-ask; saving gives it all three.

| State | What the user sees |
|---|---|
| Empty (no idea today, or the feature is off for the house) | `.pad` `.blank`: `Hoy no hay idea del día. Llega a la mañana, a la hora que elijan en Avisos.` with a `.btn` `Ir a Cocinar` |
| Loading | `.ficha.wait` with `<h2>Buscando la idea de hoy</h2>` |
| Error | `.err` with the message and a `.btn` `Reintentar` |
| Permission denied | Nothing changes here: the "Hoy" row on Cocinar still leads to the idea. Only the push is missing; the bell dot says so. |

Settings for this feature live in the Avisos sheet (section 4): a switch per phone and one hour for the house.

## 7. Feature 4: "Ideas para ahora"

A short list under the "¿Qué cocinamos hoy?" card: three or four dishes that make sense at this hour, plus the day's idea. It is a white card because it is the assistant talking, and it sits below the form, so the main card never moves.

```html
<!-- in v-home, after #ask-err and #wait -->
<section class="ficha ideas" id="ideas" aria-labelledby="ideas-h" hidden>
  <h2 id="ideas-h">Ideas para ahora</h2>
  <button class="idea" type="button"><span>Budín de limón</span>
    <svg role="img" aria-label="De tus recetas"><use href="#i-star"/></svg>
    <span class="go" aria-hidden="true">›</span></button>
  <button class="idea" type="button"><span>Scones de queso</span><span class="go" aria-hidden="true">›</span></button>
  <button class="idea" type="button"><span>Tostados de jamón y queso</span><span class="go" aria-hidden="true">›</span></button>
  <button class="idea" type="button"><span>Granola casera</span><span class="go" aria-hidden="true">›</span></button>
  <button class="idea" type="button" id="today-row"><span>Hoy: empanadas de atún</span><span class="go" aria-hidden="true">›</span></button>
</section>
```

- Rows are 44px, one line each, cut with an ellipsis. The "Hoy" row is a row like the others; the word `Hoy:` is what sets it apart. The server keeps dish names to 32 characters so that rarely happens.
- A dish that comes from "Recetas" carries the gold star the Cuaderno uses for saved rows (`#i-star`, 18px, no text). It is the only marker.
- Tapping a new idea fills `#dish` and submits the form: the same path as typing it and tapping "Ver cómo hornearlo" (and the same code path as today's `data-ex` demo buttons).
- Tapping a "Recetas" idea opens that dish's plan screen (back button `Cocinar`), with no model call. "Empezar cocción" is right there.
- Tapping the "Hoy" row opens `v-today`, or the dish's plan screen when the idea is one of their saved dishes (6.1).

Which ideas show: the phone picks the slot from its own clock; nothing is asked from the model when the app opens.

| Slot | Local hours | Kind of dish |
|---|---|---|
| Mañana | 6:00 to 10:59 | desayuno: budín, scones, tostados, granola |
| Mediodía | 11:00 to 14:59 | almuerzo |
| Tarde | 15:00 to 18:59 | merienda |
| Noche | 19:00 to 5:59 | cena, and at most one postre |

The slot is read when Cocinar is shown, not on a ticking timer. A day of ideas runs from 6:00 to 5:59, so at half past midnight the list is still last night's.

| State | What the user sees |
|---|---|
| Loading | Nothing. If this phone has today's ideas in localStorage they are painted at once; otherwise the card stays hidden until the answer arrives. No skeleton. |
| Empty (job has not run, or the slot has no ideas) | Card hidden. If there is a day's idea but no slot ideas, the card shows with the heading and the "Hoy" row only. |
| Offline or error | Today's cached ideas if there are any; otherwise hidden. No message, no toast. |
| While the waiting card is up | Card hidden, like the form. |
| A "Recetas" idea whose row was deleted or taken out of "Recetas" | The row is left out. |

Fit, measured in the mockup at 375 x 762 (`?s=home-plain&safe=1`): the form card ends at y = 373, the ideas card runs from 389 to 657 and the tab bar starts at 667. So on a normal day the heading, four ideas and the "Hoy" row all show without scrolling on the mini, with more room on the iPhone 13. With a cooking running and a recipe chip (`?s=home`), three ideas show and the rest is one short scroll. The main card is never pushed.

## 8. Data the UI relies on

Names are suggestions; the shapes are what the screens need.

- Plan step gains `reminders: [{ at_min: integer, text: string }]`, 0 to 3 items, `1 <= at_min <= minutes - 1`, ascending, `text` up to 40 characters, an order in voseo that fits the dish's gender (`Dalo vuelta`, `Dala vuelta`, `Rotá la bandeja`). It must go into `RESPONSE_SCHEMA` (which has `additionalProperties: false`) and `validatePlan`. The prompt should say that flips go in `reminders` and not also in `note`, or the card shows them twice. Old rows have no `reminders`: treat as empty.
- Cooking (one per house, or none): dish name, plan snapshot, plan id or null, state (`preheat`, `wait_food`, `run`, `wait_change`, `paused`, `done`), current step index, the server time when the current phase ends, seconds left when paused, and the server's "now" in every answer so the phone can correct its clock.
- A recipe is a Cuaderno row, not a table of its own. `history` gains two nullable columns: `recipe` (JSON, shapes in 11.8) and `recipe_src` (`'sonnet'` or `'mine'`; NULL while the row has no recipe yet). The existing `favorite` column is the saved flag: 1 means "in Recetas". It keeps its name in the database, the API and the code; only the words on screen change (5.6).
- Rows saved before this change have the flag and no recipe. They show in "Recetas" at once, and their recipe is made the first time their "Receta" tab is opened (11.4), as `'sonnet'`.
- Adding a recipe of their own: `POST /api/history` with `{ dish, servings, ingredients: [line], steps: [line] }`. The server asks the model for the oven plan of that recipe and only then inserts the row, with `favorite = 1`, `recipe_src = 'mine'`, `quantity` = `servings` and the two keys as for any row. It answers the row as `GET /api/history` gives it. If the model call fails nothing is stored. The phone uses the same 60 s abort as for `/api/suggest`. A row is always inserted, even when the same dish and quantity were asked before: their recipe is a different thing from the assistant's.
- Reading a pasted text or a photo into those fields is a separate call that stores nothing: `POST /api/recipe/read`, which answers `{ dish, servings, ingredients, steps }` or an error that tells "could not read" from "not a recipe" (5.2).
- Editing a recipe of their own: `POST /api/history/:id` also takes `{ dish, servings, ingredients, steps }` when the row is `'mine'` (400 otherwise). It rewrites `dish`, `quantity`, the keys and `recipe`; `plan` is left alone.
- `POST /api/suggest` is unchanged for a new dish. An ask never carries a recipe, so there is no second cache entry per recipe. Its lookup of an existing row (today `ORDER BY favorite DESC, id DESC`, `src/index.js:48`) should put a `'mine'` row first among the saved ones, so asking by hand for the same dish and quantity gives back their own recipe. A re-ask (`fresh: true`) also sends the row `id`, and the server replaces that row and not the winner of the lookup: now two rows can share a dish and quantity (theirs and the assistant's), and today the row is found by those keys alone. On a `'mine'` row the model gets the recipe text along with the dish, and only `plan` is replaced (11.5).
- `GET /api/history` keeps returning every saved row besides the newest 100, as today (`src/index.js:103-105`). A recipe of their own is always saved (11.6), so its text cannot fall out of that window.
- Idea of the day: date, title, yield, plan (same shape as today), recipe (the 11.8 shape) and `row_id`: the Cuaderno row when the idea was picked from "Recetas", or once it has been saved; otherwise null. Saving it (`POST /api/today/save`) inserts a row with the idea's plan and recipe, `favorite = 1` and `recipe_src = 'sonnet'`, writes the row id on the idea and answers the row.
- Ideas for now: one object per day from the same daily job as the push, `{ day, slots: { manana, mediodia, tarde, noche } }`, each slot 3 or 4 items `{ dish, id or null }`, where `id` is the Cuaderno row of a saved dish and `dish` is up to 32 characters. One model call per day fills all four slots and the day's idea, mixing dishes from "Recetas" and new ones and skipping what was suggested or cooked in the last days. All hours in this spec are Argentina time (UTC-3, no daylight saving): the job runs before 6:00 in Argentina, which is before 9:00 UTC in the Worker cron, and `day` is the Argentine date of the 6:00 that opens it. The push goes out later, at the chosen hour. The phone picks the slot with its own clock. Cached in localStorage next to the history.
- Per phone: push subscription, daily switch. Per house: daily hour.
- Recipe written by the assistant for a plan: `POST /api/history/:id/recipe`. Shape and rules are in 11.8.
- One paid run per row's recipe: the run claims the row (`history.recipe_claimed_at`) and finishes in `ctx.waitUntil` if the phone goes away; another ask for the row waits for it, takes over a claim from a run that died (stale after 130 s), and the app asks again by itself when it comes back from the background after a failed ask.
- Launch routing: `?v=cook` and `?v=today`, read once after the gate. No personal data goes in the URL.

## 9. Notes for the builder

- The installed app uses the `default` status bar style: the page starts below the status bar. Nothing in this spec draws under it or needs `env(safe-area-inset-top)`; the usable height on the mini is about 762px.
- `DECISIONS.md` says "no service worker". Push needs a decision here: either a minimal worker that only handles `push` and `notificationclick` (no caching), or Safari's Declarative Web Push if it covers this case. Check which applies before building; the UI is the same either way.
- Check these on the real phones, do not take them from this spec: the exact label of the Home Screen item in the couple's iOS language (step 2 of the install card), the path in iOS Settings (Blocked panel), the minimum iOS version, whether the permission prompt can be shown from this tap flow in standalone mode, and whether a Home Screen install shares storage with Safari (the install card says the code is asked again).
- The switch knob is `.sw::after` on the checkbox itself, drawn with `appearance:none`. It was only rendered in a desktop browser for the mockup; look at it on the phone, and if the knob is missing draw it as a background on the input instead.
- Standalone test: `navigator.standalone === true || matchMedia('(display-mode: standalone)').matches`.
- Photos: downscale on a canvas before upload (long side about 1600px, JPEG) so the request stays small.
- Everything from the API reaches the DOM through `textContent`, as now. Tick positions are set with `el.style.left`.
- `?demo` needs canned answers for the cooking (a short one, so the states can be walked through), two saved dishes among the demo rows with one of them a recipe of their own (`recipe_src: 'mine'`), a canned answer for adding a recipe, an idea of the day, the four slots of ideas, and a generated recipe for the canned plan (delayed a moment, so the Loading state of the "Receta" tab can be seen).
- Reduced motion: the sheet's slide-up is covered by the existing `*{animation:none!important}` rule. Nothing else animates.
- Screen readers: `.what` and `.next` are polite live regions, so each event is announced once; the ticking clock is `role="timer"` and is not announced on every second.

Left out on purpose: extra minutes at the end ("5 minutos más"), more than one cooking at a time, search in the Cuaderno, "otra idea" on the daily screen, recipe photos in the list, scaling a recipe of their own to another quantity.

## 10. New CSS

Add after the existing rules, before `#toast`. Uses only existing variables. `.go` duplicates `.row .go`; the builder can merge the two selectors.

```css
/* Header: bell and live strip */
.bell{position:relative;grid-column:3;grid-row:1;justify-self:end;display:grid;place-items:center;width:44px;height:44px;padding:0;border-radius:8px;border:1px solid #3F200D;
  background:linear-gradient(#8B5330,#5E3317);color:#FFF1D6;box-shadow:inset 0 1px 0 rgba(255,255,255,.28),0 1px 0 rgba(255,255,255,.14)}
.bell:active{background:linear-gradient(#5E3317,#7A4526)}
.bell svg{width:22px;height:22px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
.bell.off::after{content:"";position:absolute;top:6px;right:6px;width:9px;height:9px;border-radius:50%;background:#FF8A2A;border:1px solid #5E3317}
.live{display:flex;align-items:center;gap:9px;width:100%;max-width:520px;min-height:44px;margin:2px auto 7px;padding:0 10px 0 12px;border:1px solid #2A190E;border-radius:8px;
  background:linear-gradient(#3B2A20,#1B110B);color:#EFEAE0;font:700 15px var(--f-ui);text-align:left;box-shadow:inset 0 1px 3px rgba(0,0,0,.5),0 1px 0 rgba(255,255,255,.16)}
.live::before{content:"";flex:none;width:8px;height:8px;border-radius:50%;background:#FF8A2A}
.live::after{content:"›";flex:none;font-size:22px;line-height:1;color:#A89C8C}
.live b{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.live time{flex:none;font:700 18px/1 var(--f-display);color:#FFC07E}
.bell:focus-visible,.live:focus-visible{outline-color:#FFE9B8}

/* Timer: the oven's own glass */
#v-cook .title{margin-bottom:12px}
#cook-start{margin-bottom:16px}
.glass{margin-bottom:14px;padding:14px 12px 15px;border:1px solid #4A3D33;border-radius:10px;background:linear-gradient(#3B2A20,#1B110B);color:#EFEAE0;text-align:center;
  box-shadow:inset 0 1px 0 rgba(255,255,255,.1),0 1px 0 #fff,0 12px 18px -13px rgba(var(--shade),.6)}
.glass .what{font-weight:700;font-size:16px;line-height:1.3}
.clock{display:block;margin:8px 0 6px;font:700 76px/1 var(--f-display);color:#FFC07E}
.clock i{display:inline-block;width:.6em;font-style:normal}
.clock i.c{width:.32em}
.glass.idle .clock{color:#8E857A}
.glass .next{font-size:15.5px;color:#CFC6B8}
.glass .next b{color:#fff}
.glass .ends{margin-top:2px;font-size:14px;color:#A89C8C}
.burn{position:relative;height:14px;margin:10px 8px}
.burn progress{display:block;width:100%;height:4px;position:absolute;top:5px;left:0;border:0;border-radius:2px;background:#6B594D;overflow:hidden;-webkit-appearance:none;appearance:none}
.burn progress::-webkit-progress-bar{background:#6B594D}
.burn progress::-webkit-progress-value{background:#FFC07E}
.burn progress::-moz-progress-bar{background:#FFC07E}
.burn i{position:absolute;top:0;width:2px;height:14px;margin-left:-1px;border-radius:1px;background:#EFEAE0}
.now{display:grid;gap:8px;margin-bottom:14px}
.now h2{font:700 24px/1.2 var(--f-display)}
.hint{margin:10px 0 0;font-size:15px;text-align:center}
#cook-step{margin-top:18px}
#cook-pause{margin-top:2px}

/* Sheet: native dialog from the bottom */
.sheet{width:100%;max-width:520px;max-height:calc(100dvh - 48px);margin:auto auto 0;overflow-y:auto;
  padding:20px max(16px,env(safe-area-inset-right)) calc(14px + env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left));
  border:0;border-top:1px solid #C9B88D;border-radius:14px 14px 0 0;background:var(--desk) var(--noise);color:var(--ink);
  box-shadow:inset 0 1px 0 rgba(255,255,255,.7),0 -6px 24px rgba(30,12,0,.35);animation:up .2s ease-out}
.sheet::backdrop{background:rgba(43,27,16,.5)}
.sheet h2{font:700 24px/1.2 var(--f-display);margin-bottom:8px;text-shadow:0 1px 0 rgba(255,255,255,.75)}
.sheet h2:focus{outline:0}
.sheet .btn-main{margin-top:18px}
.sheet .btn+.btn{margin-top:10px}
.sheet .quiet{margin-top:6px}
@keyframes up{from{transform:translateY(28px);opacity:0}}
.steps{display:grid;gap:14px;margin-top:14px}
.steps li{display:flex;gap:12px;align-items:flex-start}
.steps li>span:last-child{padding-top:2px}
.steps svg{width:20px;height:20px;vertical-align:-4px;fill:none;stroke:var(--blue);stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.opts{margin-top:14px;padding:2px 14px}
.opt{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:60px;padding:8px 0;font-weight:700}
.opt+.opt{border-top:1px solid #DDD2B4}
.opt small{display:block;font-weight:400;font-size:14px;color:var(--ink-2)}
.opt select.field{flex:none;width:auto;min-height:44px;padding:8px 34px 8px 12px;font-weight:700;
  background:#FFFEFA url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8'%3E%3Cpath d='M1 1.5l5 5 5-5' fill='none' stroke='%2365503A' stroke-width='2'/%3E%3C/svg%3E") no-repeat right 12px center}
.opt:has(:disabled){opacity:.6}
.sw{flex:none;position:relative;width:62px;height:32px;margin:0;border:1px solid #9C8A63;border-radius:16px;background:#D9CFB6;box-shadow:inset 0 2px 4px rgba(80,50,20,.3);
  -webkit-appearance:none;appearance:none;transition:background .15s}
.sw::after{content:"";position:absolute;top:1px;left:1px;width:28px;height:28px;border-radius:50%;border:1px solid #A8966F;background:linear-gradient(#FFFEF9,#E2D6B5);
  box-shadow:inset 0 1px 0 #fff,0 1px 2px rgba(var(--shade),.4);transition:transform .15s}
.sw:checked{border-color:#4F2A11;background:#8C4E28}
.sw:checked::after{transform:translateX(30px)}

/* Cuaderno: the "Agregar receta" line. Add and edit forms */
.row.add{min-height:52px;color:var(--ink-2)}
.row .plus{justify-self:center;font:700 27px/1 var(--f-display)}
.err+.form{margin-top:12px}
.form .field{margin:6px 0 14px}
.form textarea.field{resize:vertical}
.form .btn-main{margin-top:4px}
#v-rnew .sub,#v-redit .sub{margin:6px 0 16px}
.or{margin:12px 0;text-align:center;color:var(--ink-2)}
.file:focus-within{outline:3px solid var(--blue);outline-offset:2px}
#v-today .sub{margin:6px 0 16px}
.page{--mx:38px;--lh:32px;--ry:13px;margin:16px 0;padding:16px 14px 32px calc(var(--mx) + 16px);line-height:32px}
.page h2{font:700 20px/32px var(--f-display)}
.page ul+h2{margin-top:32px}
.page ol{margin:0;padding:0;list-style:none;counter-reset:paso}
.page ol li{position:relative;counter-increment:paso}
.page ol li::before{content:counter(paso);position:absolute;left:calc(-16px - var(--mx));width:var(--mx);text-align:center;font:700 18px/32px var(--f-display);color:var(--ink-2)}
.sec{margin:22px 0 12px;font:700 21px/1.2 var(--f-display);text-shadow:0 1px 0 rgba(255,255,255,.75)}

/* Cocinar: recipe chip and "Ideas para ahora" */
.using{display:flex;align-items:center;min-height:48px;margin-top:-16px}
.chip{position:relative;display:inline-flex;align-items:center;max-width:100%;height:30px;padding:0 4px 0 11px;border:1px solid #CDBE93;border-radius:15px;background:#FFFBEA;font-size:15px;box-shadow:inset 0 1px 0 #fff}
.chip::after{content:"";position:absolute;inset:-8px 0}
.chip>span:first-child{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.chip .go{flex:none;width:20px;font-size:20px;text-align:center}
.ideas{margin-top:16px;padding:12px 6px 4px 16px}
.ideas h2{font:700 19px/30px var(--f-display)}
.idea{display:grid;grid-template-columns:1fr auto 22px;align-items:center;gap:8px;width:100%;min-height:44px;padding:0 4px 0 0;border:0;border-top:1px solid #E6DCC0;
  background:none;text-align:left;font-weight:700;font-size:16.5px}
.idea:active{background:#F6F0DD}
.idea>span:first-child{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.idea svg{grid-column:2;width:18px;height:18px;fill:#D69A0B;stroke:#8A5E00;stroke-width:1.2;stroke-linejoin:round}
.idea .go{grid-column:3}
.go{font-size:24px;line-height:1;color:#A8966F;text-align:right}

/* Plan: two tabs and the recipe page */
#v-plan .seg{margin:12px 0 14px}
#v-plan:has(#pt-oven:checked) #plan-recipe,#v-plan:has(#pt-recipe:checked) #plan-oven{display:none}
#plan-oven .meta{margin-top:0}
#plan-recipe{margin-bottom:16px}
#plan-recipe .meta{margin:0 0 12px}
#plan-recipe .page{margin:0 0 16px}
#recipe-retry{margin-top:12px}
.page ol+h2{margin-top:32px}
.slip{display:flex;align-items:center;gap:10px;width:100%;height:52px;margin:6px 0;padding:0 8px 0 12px;border:1px solid #D8CBA9;border-radius:6px;background:var(--card);
  line-height:1.2;text-align:left;box-shadow:inset 0 1px 0 #fff,0 1px 2px rgba(var(--shade),.25)}
.slip:active{background:#F6F0DD}
.slip b{flex:none;font:700 25px/1 var(--f-display)}
.slip b+span{flex:1;min-width:0;font-weight:700;font-size:15.5px}
```

## 11. Plan screen: "En el horno" and "Receta"

The plan answers "how do I set the oven". The new tab answers "what do I buy and what do I do before that", for the same dish and the same quantity. The plan arrives exactly as fast as today; the recipe is asked for right after, in the background, and is stored with the Cuaderno row.

Mockup states: `plan-oven`, `plan-recipe`, `plan-recipe-loading`, `plan-recipe-error`, `plan-recipe-saved`, `plan-recipe-mine`, `plan-recipe-cold` (`?s=plan` still opens `plan-oven`).

### 11.1 Layout

```html
<section id="v-plan" hidden>
  <h1 class="title" id="plan-dish" tabindex="-1"></h1>
  <div class="seg" id="plan-tabs" role="radiogroup" aria-label="Qué ver">
    <input class="sr" type="radio" name="pt" id="pt-oven" checked><label for="pt-oven">En el horno</label>
    <input class="sr" type="radio" name="pt" id="pt-recipe"><label for="pt-recipe">Receta</label>
  </div>
  <div id="plan-oven">
    <div class="meta sub" id="plan-meta"></div>
    <button class="btn btn-main btn-wide" id="cook-start" type="button">Empezar cocción</button>
    <div id="plan-steps"></div>
    <aside class="pad tip" id="plan-tip"><h3>Consejo</h3><p id="plan-tip-text"></p></aside>
  </div>
  <div id="plan-recipe">
    <div class="ficha wait" id="recipe-wait" role="status" hidden><!-- 11.2 --></div>
    <p class="err" id="recipe-err" role="alert" hidden></p>
    <button class="btn btn-wide" type="button" id="recipe-retry" hidden>Reintentar</button>
    <div class="meta sub" id="recipe-meta" hidden></div>
    <article class="pad ruled page" id="recipe-page" hidden></article>
    <button class="btn btn-wide" type="button" id="recipe-edit" hidden>Editar receta</button>
  </div>
  <div id="plan-own" hidden><!-- #note-sec, #fav (now "Guardar en recetas", 11.6), #again, #del --></div>
</section>
```

- The control is the existing `.seg`, the same one the Cuaderno uses for "Recetas / Historial". No new component and no new look.
- It sits right under the title, above the meta lines. It switches everything from there down to the shared footer, so it has to be above all of it; under the meta it would read as part of the oven plan.
- Switching is one CSS rule with `:has()` (section 10), no JS and no `hidden` toggling. The spec already relies on `:has()` for `.opt:has(:disabled)`.
- JS does little: `openPlan()` sets `pt-oven` checked (the screen always opens on "En el horno"); a `change` listener on the group scrolls to the top and asks for the recipe when "Receta" is chosen and there is none yet (11.4); a tap on an oven slip goes back to the first tab (11.3).
- Plans without an id (`row.id == null`, the same test that hides `#plan-own`) get no tabs: `#plan-tabs` is hidden and only the oven panel shows. There is no row to keep the recipe on.

Where each thing lives:

| Element | Where | Why |
|---|---|---|
| `#plan-meta` (cantidad, what was assumed, the summary line, `De tu cuaderno`, `Con tu receta`) | En el horno | It describes the oven plan |
| `#cook-start` and its variants (3.1) | En el horno | Starting the oven is that tab's action. "Receta" has no `.btn-main` |
| Step cards, Consejo | En el horno | The tip is about the cooking, and it would push the recipe page down |
| Nota, when it has text | En el horno, above the cards | Today's rule in `openPlan()` (it moves `#note-sec` before `#plan-steps`) is kept as is |
| Nota when empty, Guardar en recetas, the re-ask link, Borrar del cuaderno | Shared `#plan-own`, under both tabs | They act on the Cuaderno row, not on one tab. One save button keeps the whole dish: plan, recipe and note |
| `Rinde…`, `Tu receta`, the recipe page, Editar receta | Receta | |

Measured in the mockup with `&safe=1`: the tabs cost about 70px. On the mini, "En el horno" still shows the title, the three meta lines, "Empezar cocción" and the first card down to its Temperatura / Tiempo / Nivel row (bottom at 669px, tab bar at 717px). No state scrolls sideways at 375 or 390, and the last element of every state ends at least 35px above the tab bar at full scroll.

### 11.2 States of the "Receta" tab

| State | When | What the user sees |
|---|---|---|
| Loading | "Receta" tapped before the recipe arrived, or first time on an old Cuaderno row | `.ficha.wait` with `<h2>Armando la receta</h2>` and the rotating lines of 11.7. The shared footer stays below |
| Ready, written by the assistant | The row has a recipe and `recipe_src` is `'sonnet'` | `.sub` `Rinde 4 porciones.` and the page. No button on the tab: saving is in the shared footer (11.6) |
| Ready, their own | `recipe_src` is `'mine'` | `.sub` `Rinde 12 empanadas.` and under it the italic `.from` line `Tu receta`; their text as they saved it; the oven steps at the foot of the page (11.3); a cream `.btn.btn-wide` `Editar receta` that opens `v-redit` (5.3) |
| Saved in "Recetas" | The row has the saved flag | Nothing changes on the tab. The footer button is the gold `aria-pressed="true"` state reading `En recetas` (11.6) |
| Error | The request failed or timed out | `.err` with the message and a cream `.btn.btn-wide` `Reintentar`. The shared footer stays |
| No oven | The plan has no steps ("Para esto no hace falta horno") | Same as ready, with no oven slip. Nothing is special-cased. If the recipe comes back with no ingredients and no steps: a `.pad` `.blank` `Para esto no hace falta receta.` |

- A recipe of their own needs no request and has no Loading or Error state: it came with the row.
- Nothing on "En el horno" and nothing on the tab label shows that the recipe is on its way. Someone who taps early sees the waiting card; everyone else never sees a loading state.
- A background failure is silent. It shows as the Error state only when the tab is open or gets opened.
- `Rinde…` is hidden when `servings` is empty.

### 11.3 The recipe page

One component for the two places a recipe is read: `v-today` (6.2) and this tab.

```html
<article class="pad ruled page">
  <h2>Ingredientes</h2>
  <ul><li><b>500 g</b> papas</li><!-- … --></ul>
  <h2>Pasos</h2>
  <ol><li>Cortá las papas en gajos, sin pelar.</li><!-- … --></ol>
</article>
```

The recipe is one ruled page of the pad. Text sits on the 32px rules; step numbers are written in the margin column, left of the red line, like a notebook.

Ingredients written by the assistant put the amount in bold, notebook style, with no "de": `<li><b>500 g</b> papas</li>`. Amount is `qty` and `unit` joined by a space; an ingredient with neither (`Sal y pimienta`) is plain. A recipe of their own is plain lines, as they typed them.

The oven setting is a slip of white card on the yellow page:

```html
<li>Al horno en la bandeja lisa, con las papas alrededor.
  <button class="slip" type="button"><b>P01</b><span>200 °C, 50 min, nivel C</span><span class="sr">Ver en el horno</span><span class="go" aria-hidden="true">›</span></button>
</li>
```

- The phone builds the slip from `plan.steps[i]` (`program`, `temp_c`, `minutes`, `position`). It is never model text, so the recipe cannot disagree with the plan, and after "Pedir otra sugerencia" it follows the new plan by itself.
- It is white `.ficha` material on purpose: on this app white card means "what the oven says".
- Tapping it goes to "En el horno": one delegated `click` listener on `#recipe-page` checks `pt-oven`, moves focus to it (the tapped button is now in a hidden panel) and scrolls to the top. It is a `<button>` and not a `<label for="pt-oven">`, which would need no JS but would add every slip to the first tab's accessible name.
- It is 52px tall with 6px above and below: two rules of the page, so the text under it stays on the grid.
- It shows the four numbers and nothing else. Preheat, tray and reminders stay on the step card.
- Any plan step that no recipe step points to is listed at the foot of the page under `<h2>En el horno</h2>`: one `<li>` per step with the step's `purpose` (or `Cocción`) and its slip, in an `<ol>` when there are several and a `<ul>` when there is one. This is always the case for a recipe of their own, whose steps are plain lines. It also means a wrong `oven` index from the model costs nothing: the step is ignored there and the setting still shows at the foot.

Reference code for all of this is `slip()` and `recipePage()` in the mockup.

### 11.4 When the recipe is asked for

- New plan: `POST /api/suggest` answers as today. Once the plan is on screen, if the row has an id and no recipe, the phone calls `POST /api/history/:id/recipe` in the background. Nothing is drawn for it.
- Tapping "Receta": recipe there, show it. Request in flight, Loading. Neither (a row from before this feature), start the request and show Loading.
- "Guardar en recetas" on a row that has no recipe yet starts the same request, so everything in "Recetas" ends up with both parts without anyone opening the tab.
- From the Cuaderno: `GET /api/history` rows carry the recipe, so the tab is instant and costs nothing.
- The answer is written into the local history cache whether or not the plan screen is still open. No toast either way.
- The request uses the same 60 s abort as `/api/suggest` (today the timer in `api()` is only set for that path). So does `POST /api/history` when a recipe of their own is saved (5.3).

### 11.5 "Pedir otra sugerencia"

- Recipe written by the assistant (`'sonnet'`): both are regenerated, saved or not. The server clears the stored recipe in the same UPDATE that stores the new plan, the screen comes back on "En el horno", and the recipe is asked for in the background as for a new plan. The prep depends on the method (cut, tray, order), so a recipe written for the old plan cannot stay.
- Recipe of their own (`'mine'`): the text is never regenerated. Only the plan is asked again, with the recipe text sent along, and the slips follow the new plan. That UPDATE must not touch `recipe`.
- A recipe request still in flight for the old plan must not come back: the server stores a recipe only if the row's plan is still the one it was generated for, and the phone drops an answer for a plan it has already replaced.
- The row id, the saved flag and the note survive a re-ask, as today.

### 11.6 "Guardar en recetas"

One save button for the whole dish. It is today's `#fav` button with new words, in the shared footer under both tabs. It replaces the two buttons an earlier version of this spec had (one for the plan, one for the recipe).

- `aria-pressed="false"` reads `Guardar en recetas`; pressed (the existing gold state) reads `En recetas`. Toasts: `Guardado en recetas` and `Sacado de recetas`. Same optimistic update and rollback as today (`public/index.html:619-629`).
- It only sets the saved flag on the Cuaderno row. Nothing is copied: the row already holds the plan and the note, and the recipe as soon as it arrives. If the row has no recipe yet, saving starts that request (11.4).
- Tapping `En recetas` takes the dish out of "Recetas". The row stays in "Historial" with its plan, recipe and note.
- On a recipe of their own the button is hidden (`#fav.hidden = row.recipe_src === 'mine'`): it is always in "Recetas", and the way out is `Borrar del cuaderno`. Taken out, their text would live only in "Historial", which shows the newest 100 rows, so one day it would drop out of sight.
- No review screen on the way in: nothing was read from a photo, so there is nothing to correct.

### 11.7 Copy

| Where | Text |
|---|---|
| Tabs | `En el horno`, `Receta`; group label for screen readers `Qué ver` |
| Under the tabs | `Rinde 4 porciones.` |
| Markers for a recipe of their own | `Tu receta` on "Receta"; `Con tu receta` in `#plan-meta` on "En el horno" |
| Page headings | `Ingredientes`, `Pasos`, `En el horno` |
| Slip | `P01` and `200 °C, 50 min, nivel C`; for screen readers `Ver en el horno` |
| Buttons | `Guardar en recetas`, `En recetas`, `Editar receta`, `Reintentar` |
| Toasts | `Guardado en recetas`, `Sacado de recetas` |
| Loading title | `Armando la receta` |
| Loading lines (`.rot`) | `Calculando las cantidades…`, `Ordenando los pasos…`, `Acomodándola al plan del horno…`, `Ya casi…` |
| Loading, screen readers | `Armando la receta. Tarda unos segundos.` |
| Error | `No pude armar la receta. Probá de nuevo.` The two existing ones from `api()` also apply: `Tardó demasiado. Probá de nuevo.` and `No hay conexión. Revisá el wifi y probá de nuevo.` |
| Empty recipe | `Para esto no hace falta receta.` |
| Oven step written by the model | starts with `Al horno` or says what changes (`Cambiá el programa para dorar la piel.`), with no numbers |
| Preheat step written by the model | `Prendé el horno así va calentando.` |

### 11.8 Data

Names are suggestions; the shapes are what the screen needs.

```json
{
  "servings": "4 porciones",
  "ingredients": [
    { "qty": "500", "unit": "g", "item": "papas" },
    { "qty": "", "unit": "", "item": "Sal y pimienta" }
  ],
  "steps": [
    { "text": "Cortá las papas en gajos, sin pelar.", "oven": null },
    { "text": "Al horno en la bandeja lisa, con las papas alrededor.", "oven": 0 }
  ]
}
```

- `servings`: what follows "Rinde", up to 30 characters. It is the typed quantity turned into a yield. On a recipe of their own it is the "Rinde" field of 5.3 (up to 60).
- `ingredients`: 0 to 14. `qty` is a string so it can hold `1/2` or `1,5`; `unit` is short (`g`, `kg`, `cdas`, `dientes`) or empty; `item` up to 40 characters. Amounts are for the quantity the plan was asked with.
- `steps`: 0 to 8 (both lists empty only when there is nothing to prepare; the tab then shows the `.blank` of 11.2), each one action, up to 90 characters, in voseo. `oven` is the index of a plan step or `null`; each plan step is pointed to once at most, in order.
- Steps are objects and not plain strings for one reason: the oven setting must match the plan to the letter, so the model only says which plan step a line belongs to and the phone writes the numbers. The prompt must say that step texts carry no program, temperature, minutes or level.
- If the plan preheats, the prompt asks for an early step that turns the oven on, with no numbers.
- The call gets the dish, the quantity and the plan JSON. Schema with `additionalProperties: false`, like `RESPONSE_SCHEMA`.
- A recipe of their own (`recipe_src = 'mine'`) has the same three keys with plain strings, as typed in 5.3: `"ingredients": ["12 tapas para horno", "2 latas de atún al natural"]`, `"steps": ["Rehogá la cebolla y el morrón picados."]`. The server trims the lines, drops the empty ones and keeps up to 60 of each. No model call writes or rewrites it. The page code takes both forms (`recipePage()` in the mockup).
- Storage: the nullable `recipe TEXT` column on `history` holding this JSON, next to `plan`, and `recipe_src` (section 8). No new table: the recipe has no life outside its row and is deleted with it. When the row's plan is asked again, `recipe` is set to NULL only if `recipe_src` is not `'mine'`.
- Route: `POST /api/history/:id/recipe`, no body, answers `{ recipe }` and sets `recipe_src = 'sonnet'`. If the row already has a recipe, of either source, it returns it without calling the model, so the same call serves the first request, "Reintentar" and a second phone.
- `GET /api/history` rows and the `POST /api/suggest` answer include `recipe` (the object or `null`) and `recipe_src`.
- Two phones asking at the same moment make two model calls and the last one is kept. Not worth a lock for two people.

### 11.9 Check before building, and open items

- Check on the real phones, do not take it from this spec: `:has()` needs iOS 15.4, and the iPhone 13 shipped with 15.0. If either phone is older, replace the rule with two lines in the `change` listener that toggle `hidden` on the panels.
- The slip, the tabs and the Cuaderno's "Agregar receta" line were only rendered in desktop Chromium at 375 and 390. Look at the slip's bold line on the phone: at 375 it has 273px for `P01` plus `200 °C, 50 min, nivel C`, which fits with room, but a three-digit time with a long level label has not been drawn.

Product judgment, decided here in the simplest way and easy to flip:

- A recipe of their own is shown as written and is not scaled. Asking the same dish by hand for another quantity makes a new "Historial" row with a recipe by the assistant; scaling theirs would need a model call that rewrites their text.
- "Pedir otra sugerencia" on a saved dish whose recipe the assistant wrote replaces that recipe too (11.5). If a saved recipe should never change, treat saved rows like their own ones: keep `recipe` and re-ask only the plan. It is one condition on the server.
- A recipe of their own cannot be taken out of "Recetas" without deleting it (11.6). The alternative is to show the button and have `GET /api/history` also return every `'mine'` row.
- Editing a recipe of their own keeps its oven plan (5.3). The alternative is to re-ask the plan on every edit: slower, and a typo fix would cost a model call.
- The chip on Cocinar is now a shortcut to the saved dish (5.5). The earlier "×, ask without my recipe" is gone, because an ask never carries a recipe now.
- The gold star stays as the mark of a saved dish (Historial rows, the footer button, "Ideas para ahora"), although the word on screen is now "Recetas". It is the glyph the app already has; the open-book glyph an earlier version of this spec drew is not used anywhere.
- A note with text shows only on "En el horno" (today's placement rule). The alternative is to keep the note always in the shared footer, which undoes the "note first" rule of the plan screen.
- "Pasos" are numbered in the margin, like every recipe page in this spec (11.3), and not bulleted: the order matters and the oven slips sit inside it. Ingredients are the plain list. If bullets were meant literally for the steps too, swap the `<ol>` for a `<ul>` and the margin numbers go away.
- The recipe mentions the preheat only as "Prendé el horno así va calentando.", with no minutes, so the plan stays the one place with numbers.
- Ingredients written by the assistant are structured (`qty`, `unit`, `item`) only to print the amount in bold. If that is not worth the schema, use plain lines like their own recipes and drop the bold.

Left out on purpose: ticking off ingredients, a shopping list, a control to change the portions on the tab, editing a recipe the assistant wrote, remembering the last tab, swiping between tabs, a spinner on the tab label, regenerating only the recipe.
