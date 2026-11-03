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

### The scene line (first)
`{"t":"scene", "title", "speech", "layout", "theme", "mode", "anchor", "slides"}`
- `speech` is 1–3 spoken sentences. Speaking starts with the first sentence as soon as this line arrives.
- `layout` is `card` (the default, 400 px), `side` (docked at the right), `overlay` (520 px) or `full` (780 px, two columns; elements with `"w":"half"` share a row).
- `mode: "add"` keeps what's on screen. `anchor` is `s12` (a page ref), a CSS selector, `cursor` or `side`.
- `slides: true` turns the answer into a short deck: a new slide starts at every `title` and at every element with `"slide": true`. The user steps through with ◀ ▶ (or the arrow keys), and n/N shows where they are. Elements with `say` bring their slide up as their sentence is spoken. Use it for lessons of 3–6 steps, each a title plus one or two elements.
- `{"t":"say","x":"…"}` adds a sentence to the speech at any point.

### Fields every element takes
`id` · `say` (a sentence spoken when the element appears; elements with `say` appear one at a time, in step with the voice) · `step` (wait for that sentence) · `c` (a colour: `accent ember blue green amber violet pink teal gray red` or `#hex`) · `in` (`rise fade pop none`) · `w` (`half`) · `slide` (`true` starts a new slide in a `slides` scene)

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
| `table` | `head`, `rows` |
| `quote` | `x`, `by` |
| `code` | `x`, `lang`, `hl: [line numbers]`, `cap` (with syntax highlighting) |
| `math` | `x` (LaTeX-ish, rendered locally as MathML: `\frac \sqrt ^ _ \sum \int`, Greek letters, `\pm \le \ne \to \vec`…), `cap` |
| `image` | `src` (`data:image/png|jpeg|gif|webp` only), `alt`, `cap` |
| `quiz` | `q` (the question), `opts` (2–6 options), `a` (the index of the right one, from 0), `why` (one sentence shown after answering). The user taps an option and gets instant right/wrong feedback. Use it to check understanding at the end of an explanation |

**Diagrams.** The layout engine places every node, and boxes never overlap.

| t | fields |
|---|---|
| `graph` | `n`: `["id:Label"]`, `[id, label]` or `{id, l, c, s: box\|round\|pill\|circle\|diamond\|db, sub}`. `e`: `"a>b"`, `"a>b:label"`, `"a<>b"`, `"a-b"` (no arrow), `"a~>b"` (dashed). `layout`: `lr`, `tb`, `layered`, `tree`, `cycle`, `radial` or `mind`. `flow: true` animates the edges. Aliases: `flow`, `tree`, `hierarchy`, `mindmap`, `cycle` |
| `venn` | `sets` (2–3), `items: {A, B, C, AB, AC, BC, ABC}` |
| `seq` | `actors`, `m: ["A>B:msg", "B-->A:reply"]` |
| `state` | `n`, `e`, `start`, `end: [ids]` |

**Charts.** All are SVG and animate in.

| t | fields |
|---|---|
| `chart` | `kind`: bar, hbar, line, area, pie, donut, scatter or hist. Data as `labels` plus `data`, or `series: [{name, data, c}]`. `pts: [[x, y, label]]` for scatter. `x` and `y` axis labels, `unit`, `bins` |
| `bigo` | `fns: ["O(1)", "O(log n)", "O(n)", "O(n log n)", "O(n^2)", "O(2^n)", "O(n!)"]`, `hl` |
| `boxplot` | `data: [numbers]` (the renderer works out the minimum, quartiles, median, maximum and the 1.5 × IQR outliers) or `five: [min, q1, median, q3, max]`; `label`, `unit` |

**Maths and science**

| t | fields |
|---|---|
| `plot` | `fn: ["x^2-2", "2sin(x)"]` (the safe parser: numbers, x/t/n, `+ - * / ^ ( ) | |`, sin cos tan asin acos atan sinh cosh tanh sqrt abs ln log log2 exp floor ceil round sign min max pow sec csc cot, pi, e, tau, implicit multiplication). `x: [min, max]`, `y`, `pts`, `labels`, `xl`, `yl`. `params: {"a": [min, max, default]}` (up to 4) gives each named parameter a labelled slider, and the curves follow it live: `{"t":"plot","fn":["a sin(b x)"],"params":{"a":[0.5,3,1],"b":[0.5,4,1]},"y":[-3.5,3.5]}`. Param names are 1–6 lowercase letters that aren't a function, a constant or x/t/n; put spaces or `*` between them (`a x`, `a*sin(x)`). Give `y` so the axes don't need to change while sliding |
| `transform` | `fn: "x^2"` (one expression), `ops`: applied in order, any of `["shift", h, k]` (right h, up k), `["stretch", sx, sy]` (horizontal ×sx, vertical ×sy), `["reflect", "x"]` (in the x-axis) or `["reflect", "y"]`. Draws the original (dashed) and the result, and writes the result as `y = A·f(px + q) + B`. `x`, `y` |
| `fraction` | `parts: [[n, d, label?]]` (up to 6, d ≤ 24): fraction bars, with the simplified form, mixed number and decimal worked out. `h` |
| `matrix` | `rows: [[…]]` (up to 6 × 6 numbers), `name` (default A), `hl: [[row, col]]` (from 0), `op`: `det` (the determinant, with the working for 2 × 2) or `T` (the transpose) |
| `numline` | `r: [a, b]`, `marks: [[v, label]]`, `iv: [[a, b, "open"\|"closed"]]`, `step` |
| `geo` | `p: {A: [x, y]}`, `s: ["AB"]`, `poly: ["ABC"]`, `circ: [["O", r]]`, `ang: ["ABC"]` (marks and measures the angle at B), `lbl: {AB: "5 cm"}` |
| `forces` | `body`, `f: [[angle° (0 = right, 90 = up), size, label]]`, `ground` |
| `vec` | `v: [[x, y, label]]`, `sum` (the resultant, dashed) |
| `circuit` | `parts: ["battery:9 V", "switch:open", "resistor:R1", "bulb", "led", "diode", "capacitor", "ammeter", "voltmeter", "motor"]` (a series loop), `flow` (animated current) |
| `atom` | `el` or `z`, or `shells`; `p`, `n` (Bohr model with orbiting electrons) |
| `molecule` | `f` (a formula: H2O, CO2, CH4, NH3, C2H5OH, C6H6… or any formula, with bonds guessed from valence) or `atoms` with `b: ["0-1", "0=2", "1#2"]`; `name`; `3d: true` gives a ball-and-stick model in three.js |
| `cell` | `kind`: animal, plant or bacteria; `hl: [organelles]` (labelled and highlighted) |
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
- `m` is the material: `metal`, `matte`, `glass`, `glow`, `plastic` or `chrome`. `l` pins a label to the part.
- `anim` presets: `rotate` (orbit camera auto-rotation), `explode` (parts move apart and back), `spin:id`, `glow:id`, `pulse:id`, `reveal` (parts appear in order) and `flow:id` (glowing particles along a tube's path).
- `model: "F-35"` loads a real model through `electron/model-library.js` when one is found. The parts are then optional.

**Pointing (`mark`)**

`{"t":"mark", "ref": "s12" | "sel": "css" | "text": "visible text", "l": "label", "st": "box|arrow|highlight|number"}` draws on the real page, using Show me's annotation layer. In screen mode it takes `box: [x, y, w, h]` or `pt: [x, y]` in screenshot pixels, and `st` can also be `point`.

## Interaction (for hosts)

The renderer dispatches DOM events; the host (`ui/showme.js`) decides what to do with them. All bubble.
- **Click to ask.** A plain click (no modifier key) on any element, or on one of its parts, dispatches `new CustomEvent("gr-ask", { bubbles: true, detail: { id, t, part, label } })` from the clicked node. `id` is the element's `id` or a generated `grN`; `t` its type; `part` the clicked part's id or label (a graph node's id, a bar's or slice's label, a cell organelle, a table row's first cell, a list item, a Punnett cell, a tree path…) or `null` for the element as a whole; `label` is readable text for it. Clicks on the renderer's own controls (quiz options, sliders, slide buttons) and text selections don't ask. The hover hint (a dashed outline and a help cursor) only shows when an ancestor of the scene has `data-askable="1"`.
- **Quiz.** Answering dispatches `CustomEvent("gr-quiz", { bubbles: true, detail: { id, correct } })`. Each quiz is answered once.
- **Slides.** Changing slide dispatches `CustomEvent("gr-slide", { bubbles: true, detail: { i, n } })` from the scene root (`i` counts from 0). `r.slides.go(i)`, `r.slides.i` and `r.slides.n` drive it from outside. The arrow keys work while the deck (or nothing) has focus.

## Accessibility and motion
- Text elements are read as they are. Every drawing (charts, diagrams, science and maths components) carries a summary of its data, built by `GhostRenderCore.summary(el)`: on the SVG as `aria-label`, or as a visually hidden line. For example: "Bar chart, Moons per planet: Earth 1, Mars 2, Jupiter 95…".
- Animations are switched off (everything appears in its final state) under `prefers-reduced-motion`, under the app's **Reduce motion** setting (`.gp-rm` on `<body>`, from `ui/fx-motion.js`), or with `GhostRender.create(host, { reduceMotion: true })`.

## Performance
The renderer never loads three.js itself. A 3D element (or `molecule` with `3d: true`) is handed to the host's `make3d`, which builds a sandboxed frame and asks the main process for three.js (`showme:three`); the main process reads the files once, on that first request. A 3D element that isn't on screen yet (on a later slide, or waiting for its sentence) is only a placeholder until it's shown, so a scene without 3D, or one whose 3D slide is never opened, never loads three.js.

## Streaming and timing

`streamSee()` in `src/llm-stream.js` calls `onText(delta)` for every piece of text. `GhostRenderCore.createParser()` tracks brace depth and strings, so an element is validated and handed on the moment its closing brace arrives. `electron/showme.js` passes each element to the overlay (`showme:grs`: `begin`, `el`, `end`), draws marks on the page, and fetches real models before forwarding a `3d` element.

Every answer logs `[ghost-render] first element N ms (first token M ms) · T tokens · L lines · D dropped`. Turn on **Show visual timings** in settings to see the same line under the card.

## Model routing

Settings → AI → **Visual model**:
- `auto`: the fastest choice. That's Claude Haiku on a Claude login or key, the configured model on OpenAI, Gemini or OpenRouter, and always the local model in private mode.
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
- `validate()` keeps only known keys, clamps numbers and lengths, and drops edges to unknown nodes.

## Integration points
- **Show me** (Alt+S) and **screen mode** (Ctrl+Shift+Space) use Ghost Render by default.
- **Watch-along** "Wait, what?" and auto-explain call `showme.streamVisual()`.
- **Game sidekick** answers can carry a `visual` array of GRS elements, drawn with `showme.renderGrs()`.
- **The agent's `show_visual` tool** takes `grs` (JSON Lines). `visuals[]` (legacy) still works.
- `showme.renderGrs(textOrArray)` and `showme.renderStats` are there for other features, such as the ghost chat.
