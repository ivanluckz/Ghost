# Ghost Render and the GRS scene language

Ghost Render is the visual engine behind **Show me**. The model doesn't write HTML, SVG or three.js. It writes a short scene description in **GRS** (Ghost Render Scene), and the built-in component library draws it. Each line is drawn as soon as it arrives.

| | Legacy (custom code) | Ghost Render |
|---|---|---|
| What the model writes | 1,500–4,000 tokens of HTML/SVG/JS | 80–400 tokens of GRS |
| First thing on screen | when the whole answer has arrived (15–40 s) | after the first line (about 1 s after the first token) |
| Broken output | a blank or broken card | invalid lines are dropped and counted; the rest still draws |
| Code from the model | runs in a sandboxed frame | never runs |

Files:
- `ui/ghost-render-core.js`: the schema (`validate`), the streaming parser (`createParser`), the layout engine (`layoutGraph`), the safe expression parser (`compileExpr`) and molecule helpers. It is pure logic, shared by the page and the main process.
- `ui/ghost-render.js` and `ui/ghost-render.css`: the component library, plus `build3d`, the 3D parts kit.
- `electron/ghost-render-ai.js`: the system prompt (built from this document) and the GRS-to-answer mapping.
- `src/llm-stream.js`: streaming completions for Anthropic (API key), the Claude login (Agent SDK partial messages), OpenAI-compatible providers (OpenAI, OpenRouter, Ollama, LM Studio) and Gemini.
- `electron/showme.js` (`grsRun`, `pageSink`, `renderGrs`, `streamVisual`, `screenAsk`) and `ui/showme.js` (the `showme:grs` messages).
- `ui/ghost-render-gallery.html` and `ui/ghost-render-fixtures.js`: a gallery with one fixture for every component.

## The format

The model sends JSON Lines: one JSON object per line, in drawing order. Keys are short and every field has a default. The parser also copes with several objects on one line, objects split across lines, a wrapping `[...]` and code fences. Any text outside the objects is ignored.

```
{"t":"scene","title":"Photosynthesis","speech":"Plants turn light, water and carbon dioxide into sugar."}
{"t":"graph","layout":"lr","flow":true,"n":["sun:Sunlight","leaf:Leaf","glu:Glucose"],"e":["sun>leaf:energy","leaf>glu"]}
{"t":"callout","tone":"key","x":"Oxygen is a **by-product**."}
```

### Forgiving input
The shapes above and below are what the prompt asks for, and every scene written that way reads exactly as it always did. Models drift, though, so `validate()` and the parser also read the nearest things they send instead. None of this is in the prompt; it only stops a good answer being thrown away over its punctuation.

| What arrives | How it's read |
|---|---|
| One object around everything: `{"title", "speech", "elements": [{"t": …}, …]}` (also `els`, `grs`, `lines`, `scene`, `children`, `body`) | unpacked; `title` and `speech` become the scene line. Only entries with a real `"t"` count, so the legacy `{speech, visuals: [{type}]}` answer is still not GRS and the fallback still runs |
| A raw line break or tab inside a string (common in `code`), a comma before `}` or `]` | repaired (`repairJson`), only after `JSON.parse` has failed |
| A line whose string or brace never closed | that line is dropped and counted; the next line that starts `{"t":` draws |
| `kv` / `timeline` items as `{"key": "value"}`, `["key: value"]`, `["1919 – Treaty"]`, `[{k, v}]`, `[{when, what}]`, `[{year, event}]` | pairs. A row that isn't a pair is dropped, not the element |
| `table` rows as objects | the keys become `head` (if none was given). Empty cells keep their column |
| `bullets` / `steps` `items` as one string | split at line breaks (list markers removed) or sentences |
| `chart` `data` as `{"A": 1}`, `[["A", 1]]`, `[{label, value}]` | `labels` + `data`. `data: [[x, y]]` becomes `pts`. `kind: "scatter"` with no points is drawn as a line |
| `graph` / `state` with `e` only | the nodes are the edges' ends |
| Edges written the Mermaid way: `a --> b`, `a -.-> b`, `a -- b`, `a <-> b`, `a <-- b`, `a → b`; as `{from, to, label}`; with node **labels** instead of ids (`"Sunlight>Leaf"`); ids with a hyphen (`"co2-in>leaf"`) | the same edges as `a>b`, `a~>b`, `a-b`, `a<>b`. When a string can be split more than one way, the split that names two real nodes wins |
| `plot` / `transform` `x` or `y` written `[max, min]`, or empty (`[2, 2]`) | put in order; an empty range is dropped and the default used |

### The scene line (first)
`{"t":"scene", "title", "speech", "layout", "theme", "mode", "anchor", "slides", "real"}`
- `speech` is 1–3 spoken sentences. Speaking starts with the first sentence as soon as that sentence has streamed, before the rest of the line arrives (see *Streaming and timing*). Put `layout`, `mode` and `anchor` before `speech`: the card opens with the first sentence.
- `real: true`: the answer shows a real object, so its elements use real colours (see *Colours*).
- `layout` is `card` (the default, 400 px), `side` (docked at the right), `overlay` (520 px) or `full` (780 px, two columns; elements with `"w":"half"` share a row).
- `mode: "add"` keeps what's on screen. `anchor` is `s12` (a page ref), a CSS selector, `cursor` or `side`.
- `slides: true` turns the answer into a short deck: a new slide starts at every `title` and at every element with `"slide": true`. The user steps through with ◀ ▶ (or the arrow keys), and n/N shows where they are. Elements with `say` bring their slide up as their sentence is spoken. Use it for lessons of 3–6 steps, each a title plus one or two elements.
- `{"t":"say","x":"…"}` adds a sentence to the speech at any point.

### Fields every element takes
`id` · `say` (a sentence spoken when the element appears; elements with `say` appear one at a time, in step with the voice) · `beats` (the element builds part by part as each sentence is spoken: see *Beats*) · `step` (wait for that sentence) · `c` (a colour: a theme name `accent ember blue green amber violet pink teal gray red`, or a real colour: `#hex` or a real-world name such as `black white silver gold copper brass steel wood pcb navy`, kept as hex; see *Colours*) · `real` (`true`/`false`: this element shows a real object in its true colours) · `in` (`rise fade pop none`) · `w` (`half`) · `slide` (`true` starts a new slide in a `slides` scene)

### Beats: building in step with the voice
`beats` makes one element build the way a tutor draws on a whiteboard: each sentence is spoken and, as it starts, its part appears (and is lit until the next sentence), while Show me's pointer flies to it.

```
{"t":"scene","title":"Guess and check","speech":"Let's find it by guessing."}
{"t":"graph","layout":"lr","n":["g:[18]","c:[18, 47]","a:[18, 47] → 56"],"e":["g>c:compare","c>a:adjust"],"beats":["Start with a guess: eighteen.","Compare: forty-seven is closer.",["a","Adjust again: fifty-six."]]}
{"t":"steps","items":["Guess","Compare","Adjust"],"beats":["Guess.","Compare.","Adjust and repeat."]}
{"t":"mark","text":"Answer","l":"Type it here","say":"Then type it in here."}
```
- A beat is `"sentence"` (the next part in order), `["part", "sentence"]` or `{"part", "say"}` (also `p`/`to`, `x`); up to 12, 200 characters each. Stored as `[["part", "sentence"]]`, `""` meaning "the next one".
- `part` is what a click-to-ask would name: a graph or state node's id, a `kv` key, a `timeline` date, `"step 2"`, a table row's first cell, a cell organelle, a Venn item…, or its label, or an item's number from 1. Anything else takes the next part in order.
- Parts a beat names start as a faint sketch (16 % opacity, grey); a graph's edges (and their labels and flow) become solid once both their ends have. The last beat shows whatever is left. Parts no beat names are there from the start.
- The element is on screen as soon as it has streamed: while it waits for its `say` or first beat it is a faint sketch (34 % opacity), and it wakes up, solid, when that sentence starts. Nothing that has arrived is held back by the voice; the voice only decides when it becomes solid. Beats queue behind the sentences before them, like `say`.
- While the line is still streaming, an element whose structure is complete and whose `beats` have started is drawn already (as a sketch), and each beat is queued the moment the next one starts (the last when the line ends). So write `beats` last in the line.
- A `mark` with `say` is drawn on the page when its sentence starts, not when its line arrives (in screen mode the marks are still drawn together at the end; the sentence is spoken in turn).
- Muted, or with no voice, each sentence takes its reading time (0.5 s plus 18 ms a character, at most 2.2 s), so the build keeps its pace. `instant` (the gallery) draws everything whole.
- Without `say` or `beats`, nothing waits: a scene reads exactly as it did before.
- Their sentences are part of the answer's speech (`grsToAnswer`), so history and follow-ups know what was said.

### Components (44)

**Text and layout**

| t | fields |
|---|---|
| `title` | `x`, `sub` |
| `text` | `x`, which can contain inline `**bold**`, `*em*`, `` `code` ``, `$latex$` and `==mark==` |
| `bullets` | `items`, `ordered` |
| `callout` | `x`, `h`, `tone`: info, tip, warn, key or ok |
| `kv` | `items: [[key, value]]` |
| `steps` | `items`, `h` (numbered, shown one after another) |
| `compare` | `a: {h, items}`, `b: {h, items}`, `vs` |
| `timeline` | `items: [[when, what]]` |
| `table` | `head`, `rows` (a column of numbers is set right, heading included; an empty cell `""` keeps its place) |
| `quote` | `x`, `by` |
| `code` | `x`, `lang`, `hl: [line numbers]`, `cap` (with syntax highlighting) |
| `math` | `x` (LaTeX-ish, rendered locally as MathML: `\frac \sqrt ^ _ \sum \int`, Greek letters, `\pm \le \ne \to \vec`…), `cap` |
| `image` | `src` (`data:image/png|jpeg|gif|webp` only), `alt`, `cap` |
| `quiz` | `q` (the question), `opts` (2–6 options), `a` (the index of the right one, from 0), `why` (one sentence shown after answering). The user taps an option and gets instant right/wrong feedback. Use it to check understanding at the end of an explanation |

**Diagrams.** The layout engine places every node, and boxes never overlap. Drawings are fitted to the card they are in (see *Fitting the card*).

| t | fields |
|---|---|
| `graph` | `n`: `["id:Label"]`, `[id, label]` or `{id, l, c, s: box\|round\|pill\|circle\|diamond\|db, sub}`. `e`: `"a>b"`, `"a>b:label"`, `"a<>b"`, `"a-b"` (no arrow), `"a~>b"` (dashed), `"a>a:label"` (a loop on the node). `layout`: `lr`, `tb`, `layered`, `tree`, `cycle`, `radial` or `mind`. `flow: true` animates the edges. In `lr`, `tb` and `tree` an edge leaves one side of a box and enters the facing side on a smooth curve; an edge that goes **back** (`"b>q"` in a loop) runs round the outside, on the side with no node in its way, and its label hangs outside too. A labelled edge gets a gap wide enough for its label, and two labels that would land on each other are moved apart. `mind` gives each main branch its own colour (unless a node has its own `c`), a heavier centre and lighter leaves, with no arrowheads. Aliases: `flow`, `tree`, `hierarchy`, `mindmap`, `cycle` |
| `venn` | `sets` (2–3), `items: {A, B, C, AB, AC, BC, ABC}` (up to 5 short items in a set's own region, 3 in an overlap; each is cut to the room its region has) |
| `seq` | `actors`, `m: ["A>B:msg", "B-->A:reply"]` (columns widen for long messages, up to what the card can show; anything longer is cut with `…`) |
| `state` | `n`, `e` (as in `graph`, loops included: `"run>run:tick"`), `start`, `end: [ids]` |

**Charts.** All are SVG and animate in.

| t | fields |
|---|---|
| `chart` | `kind`: bar, hbar, line, area, pie, donut, scatter or hist. Data as `labels` plus `data`, or `series: [{name, data, c}]`. `pts: [[x, y, label]]` for scatter. `x` and `y` axis labels, `unit`, `bins`. Give the real numbers: the axis shortens them itself (`12.5k`, `1.4B`, `2.5×10⁻⁴`), and the left margin grows to fit them. Category names that don't fit under their bars are tilted (and cut at about 14 characters); past 14 points only every second or third is named |
| `bigo` | `fns: ["O(1)", "O(log n)", "O(n)", "O(n log n)", "O(n^2)", "O(2^n)", "O(n!)"]`, `hl` |
| `boxplot` | `data: [numbers]` (the renderer works out the minimum, quartiles, median, maximum and the 1.5 × IQR outliers) or `five: [min, q1, median, q3, max]`; `label`, `unit` |

**Maths and science**

| t | fields |
|---|---|
| `plot` | `fn: ["x^2-2", "2sin(x)"]` (the safe parser: numbers, x/t/n, `+ - * / ^ ( ) | |`, sin cos tan asin acos atan sinh cosh tanh sqrt abs ln log log2 exp floor ceil round sign min max pow sec csc cot, pi, e, tau, implicit multiplication). `x: [min, max]`, `y`, `pts`, `labels`, `xl`, `yl`. `params: {"a": [min, max, default]}` (up to 4) gives each named parameter a labelled slider, and the curves follow it live: `{"t":"plot","fn":["a sin(b x)"],"params":{"a":[0.5,3,1],"b":[0.5,4,1]},"y":[-3.5,3.5]}`. Param names are 1–6 lowercase letters that aren't a function, a constant or x/t/n; put spaces or `*` between them (`a x`, `a*sin(x)`). Give `y` so the axes don't need to change while sliding |
| `transform` | `fn: "x^2"` (one expression), `ops`: applied in order, any of `["shift", h, k]` (right h, up k), `["stretch", sx, sy]` (horizontal ×sx, vertical ×sy), `["reflect", "x"]` (in the x-axis) or `["reflect", "y"]`. Draws the original (dashed) and the result, and writes the result as `y = A·f(px + q) + B`. `x`, `y` |
| `fraction` | `parts: [[n, d, label?]]` (up to 6, d ≤ 24): fraction bars, with the simplified form, mixed number and decimal worked out. `h` |
| `matrix` | `rows: [[…]]` (up to 6 × 6 numbers), `name` (default A), `hl: [[row, col]]` (from 0), `op`: `det` (the determinant, with the working for 2 × 2) or `T` (the transpose) |
| `numline` | `r: [a, b]`, `marks: [[v, label]]`, `iv: [[a, b, "open"\|"closed"]]`, `step`. Marks outside `r` are left out; labels too close together step up a row (three rows), each with a leader line. An interval that runs past the end of the line is drawn to the end, without an end dot there |
| `geo` | `p: {A: [x, y]}`, `s: ["AB"]`, `poly: ["ABC"]`, `circ: [["O", r]]`, `ang: ["ABC"]` (marks and measures the angle at B), `lbl: {AB: "5 cm"}` |
| `forces` | `body`, `f: [[angle° (0 = right, 90 = up), size, label]]`, `ground`. Long labels wrap onto two lines and the frame grows to hold them |
| `vec` | `v: [[x, y, label]]`, `sum` (the resultant, dashed) |
| `circuit` | `parts: ["battery:9 V", "switch:open", "resistor:R1", "bulb", "led", "diode", "capacitor", "ammeter", "voltmeter", "motor"]` (a series loop), `flow` (animated current) |
| `atom` | `el` or `z`, or `shells`; `p`, `n` (Bohr model with orbiting electrons). Any of the 118 elements: the neutron count comes from the atomic mass, and the shells follow the real configuration, exceptions included (Cu 2, 8, 18, 1; Au 2, 8, 18, 32, 18, 1) |
| `molecule` | `f` (a formula: H2O, CO2, CH4, NH3, C2H5OH, C6H6… or any formula, with bonds guessed from valence) or `atoms` with `b: ["0-1", "0=2", "1#2"]`; `name`; `3d: true` gives a ball-and-stick model in three.js |
| `cell` | `kind`: animal, plant or bacteria; `hl: [organelles]` (labelled and highlighted; plurals are fine, and `"cell wall"` means the wall only). The cell sits in the middle with its labels in the margins either side |
| `wave` | `amp`, `cycles`, `kind`: transverse or longitudinal, `lbl`, `speed` |
| `element` | `sym`, `name`, `z`, `mass`, `cat` (a periodic-table tile) |
| `equation` | `x: "Fe + O2 -> Fe2O3"` (a chemical equation; `->`, `→` or `=`; brackets, hydrates `·5H2O` and state symbols are fine), `balance: true` (the renderer balances it itself, by exact linear algebra: here 4, 3, 2), `cap`. Digits become subscripts and an atom count shows each element on both sides. Never balance it yourself; if it can't be balanced it's shown as written, with a note |
| `punnett` | `p1`, `p2`: the parents' genotypes, one or two genes (`"Aa"`, `"RrYy"`); `trait`; `key: {"A": "tall", "a": "short"}` names the phenotypes. The grid and the genotype and phenotype ratios are worked out for you |
| `ptree` | `branches: [[label, p, [children…]?]]` (a probability tree: p as `0.5`, `"1/3"` or `"25%"`; up to 4 levels, 4 branches each). The product along each path is worked out and shown at the leaves: `{"t":"ptree","branches":[["Red","3/5",[["Red","2/4"],["Blue","2/4"]]],["Blue","2/5",[["Red","3/4"],["Blue","1/4"]]]]}` |

**Code and computer science**

| t | fields |
|---|---|
| `stack` | `frames` (top last), `hl` |
| `array` | `items`, `hl`, `ptr: {i: 0}`, `steps: [{hl, sw: [i, j], ptr, x: caption, set}]` (plays step by step, with a Replay button) |
| `list` | `items`, `dbl`, `hl` (a linked list) |
| `bst` | `items` in level order (`""` for a gap), `hl` |

**3D.** These render in a sandboxed three.js frame that reuses Show me's vendor loading.

`{"t":"3d", "title", "parts": [...], "anim": [...], "labels": [[text, [x, y, z]]], "cam": [x, y, z], "model": "real object", "h": 180–520}`
- A part is `{p, id, g, at: [x, y, z], r: [deg, deg, deg], s, c, m, op, n, l, path, ring}`.
- `p` is one of: `box` (s: [w, h, d]), `sphere` (s: r), `cylinder` (s: [r, h]), `cone` (s: [r, h]), `torus` (s: [R, tube]), `capsule` (s: [r, length]), `gear` (s: [r, depth], n: teeth), `fan` (s: r, n: blades; spins), `planet` (s: r, ring: true), `arrow` (d: direction), `tube` (path: points, s: radius), `ring`, `plane`, `grid`, `axes`, `label` or `group` (other parts join it with `g: id`).
- `m` is the material: `metal`, `matte`, `glass`, `glow`, `plastic` or `chrome`. `l` pins a label to the part. The scene carries a small built-in studio (six generated gradients, no files) for `metal`, `chrome` and `glass` to reflect; without it they have nothing to show and render almost black.
- `anim` presets: `rotate` (orbit camera auto-rotation), `explode` (parts move apart and back), `spin:id`, `glow:id`, `pulse:id`, `reveal` (parts appear in order) and `flow:id` (glowing particles along a tube's path).
- `model: "F-35"` loads a real model through `electron/model-library.js` when one is found. The parts are then optional.

**Pointing (`mark`)**

`{"t":"mark", "ref": "s12" | "sel": "css" | "text": "visible text", "l": "label", "st": "box|arrow|highlight|number"}` draws on the real page, using Show me's annotation layer. In screen mode it takes `box: [x, y, w, h]` or `pt: [x, y]` in screenshot pixels, and `st` can also be `point`.

## Fitting the card
The model can't know how wide its card is (about 370 px of drawing room in the default card, half that in a `"w":"half"` column), so the renderer measures the element's box before drawing and makes these choices itself:
- **Graphs.** If the layout asked for would have to be shrunk by more than about 15 % to fit, the same graph is laid out the other way and the narrower result is used: `lr` ↔ `tb`, `layered` → `lr`, and `tree`, `mind` and `radial` → a sideways tree (root at the left, one column per level, leaves stacked down the page; `layoutGraph(…, { layout: "htree" })`). The SVG's class says what was drawn (`is-lr`, `is-tb`, `is-htree`…). `htree` is the renderer's choice, not a GRS `layout` value.
- **Frames follow the drawing.** A graph's or a force diagram's frame is worked out from what was actually drawn (loops, edge labels, the start dot, wrapped labels), so nothing is clipped and nothing spills onto the next element.
- **Text in SVG can't wrap, so it is cut to its room** with `…`: sequence messages, Venn items and set names, circuit labels, axis titles and category names.
- **Numbers on top.** Axis numbers in `plot` and `transform`, point labels and an atom's shell counts are drawn over the curves with an outline in the card's colour (`--gr-halo`), so a line passing behind a number doesn't strike it out.
- **Pies** are drawn at full size beside their legend.

## Interaction (for hosts)

The renderer dispatches DOM events; the host (`ui/showme.js`) decides what to do with them. All bubble.
- **Click to ask.** A plain click (no modifier key) on any element, or on one of its parts, dispatches `new CustomEvent("gr-ask", { bubbles: true, detail: { id, t, part, label } })` from the clicked node. `id` is the element's `id` or a generated `grN`; `t` its type; `part` the clicked part's id or label (a graph node's id, a bar's or slice's label, a cell organelle, a table row's first cell, a list item, a Punnett cell, a tree path, a Venn item, a Big-O curve, a force arrow…) or `null` for the element as a whole; `label` is readable text for it. Clicks on the renderer's own controls (quiz options, sliders, slide buttons) and text selections don't ask. The hover hint (a dashed outline and a help cursor) only shows when an ancestor of the scene has `data-askable="1"`.
- **Staying up.** Show me's card stays on screen until it's dismissed (Esc, its close button, the ghost menu). Switching tabs (or opening one) moves the card and its conversation to the active tab (`follow()` in `electron/showme.js`): the old tab's page marks are cleared, and a follow-up reads the new tab's page. Navigating a tab clears only its page marks and link.
- **Quiz.** Answering dispatches `CustomEvent("gr-quiz", { bubbles: true, detail: { id, correct } })`. Each quiz is answered once.
- **Beats (the pointer).** `GhostRender.create(host, { onBeat })` is called as each sentence starts with `{ text, wrap, part, beat, mark, el }`: `wrap` is the element the sentence belongs to (or null for the scene's speech), `part` the part its beat revealed, `mark` a mark with `say` (the host draws it now), and once with `{ done: true }` when the speech is over. `ui/showme.js` uses it for the pointer: a small dot that flies to the part's lower right corner (or the element's right edge) on a curve with a fading comet trail, shows sound bars while the voice talks, and fades out when the narration ends. It lives in the card group, so it works the same in screen mode. Page marks are pointed at by the page's own annotations and the ghost buddy (`electron/ghost-buddy.js`, via `showme.onPoint`). Under reduce motion it jumps, with no trail.
- **Status chip.** With an answer up, the card's header says what Show me is doing: Listening, Thinking, Speaking, or Explaining (muted, building at reading pace); it's gone when it's done (`role="status"`, `aria-live="polite"`). Before an answer is up, the floating pill says Listening… / Thinking….
- **Slides.** Changing slide dispatches `CustomEvent("gr-slide", { bubbles: true, detail: { i, n } })` from the scene root (`i` counts from 0). `r.slides.go(i)`, `r.slides.i` and `r.slides.n` drive it from outside. The arrow keys work while the deck (or nothing) has focus.

## Accessibility and motion
- Text elements are read as they are. Every drawing (charts, diagrams, science and maths components) carries a summary of its data, built by `GhostRenderCore.summary(el)`: on the SVG as `aria-label`, or as a visually hidden line. For example: "Bar chart, Moons per planet: Earth 1, Mars 2, Jupiter 95…".
- Animations are switched off (everything appears in its final state) under `prefers-reduced-motion`, under the app's **Reduce motion** setting (`.gp-rm` on `<body>`, from `ui/fx-motion.js`), or with `GhostRender.create(host, { reduceMotion: true })`.

## Performance
The renderer never loads three.js itself. A 3D element (or `molecule` with `3d: true`) is handed to the host's `make3d`, which builds a sandboxed frame and asks the main process for three.js (`showme:three`); the main process reads the files once, on that first request. A 3D element that isn't on screen yet (on a later slide, or waiting for its sentence) is only a placeholder until it's shown, so a scene without 3D, or one whose 3D slide is never opened, never loads three.js.

## Streaming and timing

`streamSee()` in `src/llm-stream.js` calls `onText(delta)` for every piece of text (on the Claude login too: the Agent SDK's partial messages, measured token by token by `test/showme-timing.js`). `GhostRenderCore.createParser()` tracks brace depth, brackets and strings, so an element is validated and handed on the moment its closing brace arrives.

**Partial lines.** With `onPartial(el, { pk })`, the parser also hands on the line that is still being written, closed up as JSON (`partialOf`): a scene with its `title` and only the `speech` sentences that are complete, and an element whose `beats` have started (its structure is complete; the beats so far, minus the one being written). The complete line follows through `onElement(el, raw, { pk })` with the same `pk`. Elements without beats (and `3d`, `molecule`, `mark`, `say`) wait for their whole line. A whole text at once gives no partials.

`electron/showme.js` passes each line to the overlay (`showme:grs`: `begin`, `el` with `pk` and `partial: true` for a line still being written, `model`, `end`). The card opens with the scene's first complete sentence (not its title alone, since `mode`/`anchor` may follow). The renderer (`GhostRender.create().add`) adds only what's new each time the same `pk` comes: the next sentences, the next beats. A `3d` element naming a real `model` is drawn straight away with `mk` and `modelPending`; the model is found in the background and follows as `{op: "model", mk, model}`, so finding it never holds back the elements after it (the frame waits up to 32 s for it).

Measured with `bash scripts/run-e2e.sh e2e-showme-timing` (a fake model streaming a 4-line answer at 30–80 ms a chunk, a stand-in voice at 55 ms a character): before, the first sentence was spoken at 2.65 s, the first element showed at 8.1 s and the last at 18.4 s (each held until its sentence came up); now the first sentence is spoken at about 1.4–1.9 s (as soon as it has streamed), the graph shows at about 3.4 s (when its beats start) and the last element right after the stream ends (about 7.6 s), while the beats still build each part as its sentence starts.

Every answer logs `[ghost-render] first element N ms (first token M ms) · T tokens · L lines · D dropped · total ms · first sentence S ms`. Turn on **Show visual timings** in settings to see the same line under the card.

## Colours

Diagrams, charts, flows and abstract ideas use the browser's theme (the accent gradient and the series colours), as always: leave `c` out or use a theme name. A real object (a circuit board, an Arduino, a Raspberry Pi, an engine, a planet, an animal, an organ, food, a building, a vehicle…) and its parts use their true colours: `c` as `#hex` or a real-world name (`black`, `silver`, `gold`, `copper`, `pcb`…, stored as hex) on each 3D part or graph node.

`GhostRenderCore.realColours(el, scene)` decides: `real` on the element (or else on the scene), a `3d` with a real `model`, or most of an element's coloured parts/nodes given real colours. Then:
- **2D** (graph and state nodes): a node with a real colour is filled solid with it, with a darker outline and black or white text, whichever reads on it (the same in Day and Night). Theme-coloured nodes keep the tinted look.
- **3D**: the theme's accent rim light and the blue fill become white, the ground light neutral, the floor grid grey, tone mapping `NeutralToneMapping` instead of the filmic look, and parts with no `c` a neutral grey. A real model loaded from the library counts as real.

The gallery has an Arduino Uno in 3D and a PCB's layers as a diagram (real colours) next to an abstract flow (theme colours).

## Model routing

Settings → AI → **Visual model**:
- `auto` (the default): **Opus 5.5 (good visuals, quick)** on a Claude login or key: `claude-opus-5-5` at effort `low`, normal speed; if Opus fails before writing anything, the same request goes to Haiku 5.5 so Show me never breaks. On OpenAI, Gemini or OpenRouter a quick model from the provider; always the local model in private mode.
- `haiku`: **Cheapest and fastest: Haiku 5.5** (thinking off). Elsewhere, like `auto`.
- `fast`: **Best: Opus 5.5 in fast mode**, opt-in, because on a Claude plan fast mode draws on paid usage credits. API key: `speed: "fast"`, and a refusal (429/400) is asked again at normal speed. Claude login: the Agent SDK's `settings: { fastMode: true }`, and an error result is asked again at normal speed, then on Haiku.
- `main`: the agent's own model.
- `local`: the local model whenever one is connected.

**Show me visuals** switches between Ghost Render and Custom code (legacy).

## Fallback

If no line validates, Show me falls back:
1. If the model answered in the legacy JSON format anyway, that answer is drawn as it is, with no second request.
2. Otherwise Show me asks again in the legacy format (custom HTML cards and three.js code in the sandboxed frames). This is still available for unusual requests.

## Safety
- The renderer only builds DOM with `createElement`, `createElementNS` and `textContent`. Model text is never parsed as HTML, and nothing the model writes is executed.
- Expressions go through `compileExpr`, a recursive-descent parser with a fixed list of functions. Anything else (`alert(1)`, `x.constructor`, quotes, brackets) is rejected. Slider params are only the names `validate()` accepted (short lowercase words that aren't functions, constants or prototype keys), looked up in a prototype-free environment.
- Chemistry, genetics, statistics and matrix results are computed by the renderer (`balanceEquation`, `punnett`, `boxStats`, `matDet`… in `ghost-render-core.js`), with capped sizes, never taken from the model.
- Images must be `data:` PNG, JPEG, GIF or WebP. The overlay session blocks the network anyway.
- The 3D builder runs inside the same sandboxed frame as before (no same-origin, no network, strict CSP). Its code is Ghost Render's own `build3d`, and the model's spec is passed as JSON data.
- `validate()` keeps only known keys, clamps numbers and lengths, and drops edges to unknown nodes. The forgiving shapes are rewritten into the documented ones first and then go through the same checks; `repairJson` only escapes line breaks and tabs inside strings and removes trailing commas before `JSON.parse` is tried again.

## Integration points
- **Show me** (Alt+S) and **screen mode** (Ctrl+Shift+Space) use Ghost Render by default.
- **Watch-along** "Wait, what?" and auto-explain call `showme.streamVisual()`.
- **Game sidekick** answers can carry a `visual` array of GRS elements, drawn with `showme.renderGrs()`.
- **The agent's `show_visual` tool** takes `grs` (JSON Lines). `visuals[]` (legacy) still works.
- `showme.renderGrs(textOrArray)` and `showme.renderStats` are there for other features, such as the ghost chat.

## Tests
- `npm run test:ghost-render`: the schema (documented and forgiving shapes), the streaming parser, the layout engine, the maths helpers, the prompt, and then the gallery in a hidden Electron window, Night and Day: every fixture must draw, and the page's own checks (`window.__galleryChecks` in `ui/ghost-render-gallery.js`) measure the real drawings (no edge through a node, frames that hold their content, tilted names, labels inside their frames…). The two full-page screenshots are taken through the DevTools protocol (`Page.captureScreenshot`), because `capturePage()` on a hidden window hangs under Wayland. `GP_SHOTS=<dir>` keeps them.
- `npm run test:render-eval`: recorded model outputs (good and broken) through the parser, offline. `npm run eval:render` asks real models and costs money.
- `node test/showme-timing.js`: the stream routes timed against a fake Anthropic API (API key, and the Agent SDK's own process in a throwaway HOME): every token reaches the parser as it's sent.
- `bash scripts/run-e2e.sh e2e-showme-timing`: the whole app timed in the overlay (see *Streaming and timing*), and Show me staying up across tab switches.
- `npm run e2e:ghost-render`: the real app with a scripted fake model that streams GRS line by line, including a beats scene: the parts appear in spoken order at reading pace (timed in the stage), the pointer visits each part, a mark with `say` lands on the page after the steps, and the status chip goes Thinking → Explaining (and Speaking with a stand-in voice). `GP_SHOTS=<dir>` keeps the frames (`beats-NN.png`).
