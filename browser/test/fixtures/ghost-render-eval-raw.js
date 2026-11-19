// Raw model outputs for the offline Ghost Render eval (test/ghost-render-eval.js): what real models send
// back for GRS_SYSTEM, clean and messy (code fences, prose, pretty-printed objects, a wrapping array,
// <think> blocks, truncated last lines, unknown types, the legacy answer shape). Each has the counts
// the parser must reach: valid elements and dropped ones.
//   { id, model, q, raw, valid, invalid, first }   first: the type of the first element drawn

export const RAW = [
  {
    id: "clean-photosynthesis", model: "gemini-flash", q: "How does photosynthesis work?", valid: 3, invalid: 0, first: "scene",
    raw: `{"t":"scene","title":"Photosynthesis","speech":"Plants use sunlight to turn carbon dioxide and water into glucose, releasing oxygen."}
{"t":"graph","layout":"lr","flow":true,"n":["sun:Sunlight","in:CO₂ + water","leaf:Chloroplast","glu:Glucose","o2:Oxygen"],"e":["sun>leaf:energy","in>leaf","leaf>glu","leaf>o2:released"]}
{"t":"callout","tone":"key","x":"Oxygen is a **by-product**."}
`,
  },
  {
    id: "code-fence", model: "gpt-mini", q: "What is the derivative of x squared?", valid: 3, invalid: 0, first: "scene",
    raw: "```json\n" + `{"t":"scene","title":"Derivative of x²","speech":"The derivative of x squared is two x: the slope doubles as x grows."}
{"t":"plot","fn":["x^2","2x"],"x":[-3,3],"labels":["x²","2x"]}
{"t":"math","x":"\\\\frac{d}{dx}x^2 = 2x"}
` + "```\n",
  },
  {
    id: "prose-around", model: "llama-local", q: "Explain the water cycle", valid: 2, invalid: 0, first: "scene",
    raw: `Sure! Here is the visual for the water cycle:

{"t":"scene","title":"Water cycle","speech":"Water evaporates, condenses into clouds, falls as rain and flows back to the sea."}
{"t":"graph","layout":"cycle","n":["ev:Evaporation","co:Condensation","pr:Precipitation","ru:Runoff"],"e":["ev>co","co>pr","pr>ru","ru>ev"]}

I hope this helps you understand it!`,
  },
  {
    id: "pretty-printed", model: "deepseek", q: "Compare mitosis and meiosis", valid: 2, invalid: 0, first: "scene",
    raw: `{
  "t": "scene",
  "title": "Mitosis vs meiosis",
  "speech": "Mitosis makes two identical cells for growth; meiosis makes four different sex cells with half the chromosomes."
}
{
  "t": "compare",
  "a": { "h": "Mitosis", "items": ["2 daughter cells", "Identical", "Diploid"] },
  "b": { "h": "Meiosis", "items": ["4 daughter cells", "Varied", "Haploid"] }
}
`,
  },
  {
    id: "wrapping-array", model: "mistral", q: "Population of the largest cities", valid: 3, invalid: 0, first: "scene",
    raw: `[
{"t":"scene","title":"Largest cities","speech":"Tokyo is the largest metro area, with about thirty seven million people."},
{"t":"chart","kind":"hbar","labels":["Tokyo","Delhi","Shanghai","São Paulo"],"data":[37.1,33.8,29.9,22.8],"unit":"M"},
{"t":"callout","tone":"info","x":"Figures are UN metro estimates for 2024."}
]`,
  },
  {
    id: "one-line-many", model: "small-local", q: "What is a binary search?", valid: 3, invalid: 0, first: "scene",
    raw: `{"t":"scene","title":"Binary search","speech":"It halves the sorted list each time, so it finds an item in log n steps."} {"t":"array","items":["1","3","5","7","9","11"],"steps":[{"hl":[2],"x":"5 < 9: go right"},{"hl":[4],"x":"found 9"}]} {"t":"bigo","fns":["O(log n)","O(n)"],"hl":"O(log n)"}`,
  },
  {
    id: "truncated-string", model: "gemini-flash", q: "Why is the sky blue?", valid: 3, invalid: 0, first: "scene",
    raw: `{"t":"scene","title":"Blue sky","speech":"Air scatters short blue wavelengths far more than red ones, so blue light reaches you from every direction."}
{"t":"wave","amp":1,"cycles":6,"lbl":"Blue light, short wavelength"}
{"t":"callout","tone":"key","x":"Rayleigh scattering grows as **1/λ⁴**, so blue scatters about five times more than`,
  },
  {
    id: "truncated-array", model: "gemini-pro-thinking", q: "Causes of the French Revolution", valid: 2, invalid: 1, first: "scene",
    raw: `{"t":"scene","title":"French Revolution","layout":"full","speech":"Debt, hunger and new Enlightenment ideas turned the people against an absolute king in 1789."}
{"t":"graph","layout":"tb","n":["d:Royal debt","f:Bread prices","e:Enlightenment","s:Estates-General","b:Bastille, 1789"],"e":["d>s","f>s","e>s","s>b"]}
{"t":"timeline","items":[["May 1789","Estates-General meets"],["Jul 1789","Bastille stormed"],["Aug 1789","Rights of Man"`,
  },
  {
    id: "unclosed-line", model: "small-local", q: "What does a resistor do?", valid: 3, invalid: 1, first: "scene",
    raw: `{"t":"scene","title":"Resistors","speech":"A resistor limits the current in a circuit, turning some energy into heat."}
{"t":"text","x":"Ohm's law: **V = IR**"
{"t":"circuit","flow":true,"parts":["battery:9 V","resistor:R1","led"]}
{"t":"kv","items":[["V","9 V"],["R","450 Ω"],["I","20 mA"]]}
`,
  },
  {
    id: "unknown-type", model: "gpt-mini", q: "Show the structure of DNA", valid: 2, invalid: 1, first: "scene",
    raw: `{"t":"scene","title":"DNA","speech":"DNA is a double helix: two strands joined by base pairs, A with T and C with G."}
{"t":"svg","x":"<svg><path d='M0 0'/></svg>"}
{"t":"3d","parts":[{"p":"tube","path":[[-1,-2,0],[1,-1,0],[-1,0,0],[1,1,0],[-1,2,0]],"s":0.08,"c":"blue"},{"p":"tube","path":[[1,-2,0],[-1,-1,0],[1,0,0],[-1,1,0],[1,2,0]],"s":0.08,"c":"ember"}],"anim":["rotate"]}
`,
  },
  {
    id: "bad-json", model: "small-local", q: "Name the planets", valid: 2, invalid: 1, first: "scene",
    raw: `{"t":"scene","title":"The planets","speech":"There are eight planets, from Mercury out to Neptune."}
{'t':'bullets','items':['Mercury','Venus']}
{"t":"bullets","ordered":true,"items":["Mercury","Venus","Earth","Mars","Jupiter","Saturn","Uranus","Neptune"]}
`,
  },
  {
    id: "think-block", model: "qwen3-local", q: "What is Pythagoras' theorem?", valid: 3, invalid: 0, first: "scene", think: true,
    raw: `<think>The user wants Pythagoras. A geo element with a right triangle and labels {"t":"geo"} would work, then the formula.</think>
{"t":"scene","title":"Pythagoras","speech":"In a right triangle, the square on the longest side equals the sum of the squares on the other two."}
{"t":"geo","p":{"A":[0,0],"B":[4,0],"C":[4,3]},"poly":["ABC"],"ang":["ABC"],"lbl":{"AB":"4","BC":"3","AC":"5"}}
{"t":"math","x":"a^2 + b^2 = c^2"}
`,
  },
  {
    id: "legacy-shape", model: "old-prompt", q: "How does a heart pump?", valid: 0, invalid: 1, first: null,
    raw: `{"speech":"The heart squeezes in two stages.","mode":"replace","visuals":[{"kind":"card","html":"<b>Atria then ventricles</b>"}]}`,
  },
  {
    id: "full-science", model: "claude-haiku", q: "Explain covalent bonds in water", valid: 4, invalid: 0, first: "scene",
    raw: `{"t":"scene","title":"Water's bonds","layout":"full","speech":"Oxygen shares one pair of electrons with each hydrogen. Those shared pairs are covalent bonds."}
{"t":"molecule","f":"H2O","name":"Water","3d":true,"w":"half"}
{"t":"atom","el":"O","w":"half","say":"Oxygen has six outer electrons and wants eight."}
{"t":"steps","items":["O has 6 outer electrons","Each H brings 1","Two shared pairs fill O's shell"],"say":"Sharing two pairs fills its shell."}
`,
  },
  {
    id: "genetics-fenced-quiz", model: "gemini-flash", q: "Cross two heterozygous tall pea plants", valid: 3, invalid: 1, first: "scene",
    raw: "Here you go:\n```jsonl\n" + `{"t":"scene","title":"Monohybrid cross","speech":"Crossing two Aa plants gives three tall to one short."}
{"t":"punnett","p1":"Aa","p2":"Aa","trait":"Height","key":{"A":"tall","a":"short"}}
{"t":"quiz","q":"What fraction are short?","opts":["1/4","1/2","3/4"],"a":0,"why":"Only aa is short: one square in four."}
{"t":"quiz","q":"Missing options"}
` + "```",
  },
  {
    id: "slides-ptree-split", model: "deepseek", q: "Probability of two reds without replacement", valid: 4, invalid: 0, first: "scene",
    raw: `{"t":"scene","title":"Two reds","slides":true,
 "speech":"Multiply along the branches: three fifths times two quarters is three tenths."}
{"t":"title","x":"The tree"}
{"t":"ptree","branches":[["Red","3/5",[["Red","2/4"],["Blue","2/4"]]],
  ["Blue","2/5",[["Red","3/4"],["Blue","1/4"]]]]}
{"t":"callout","slide":true,"tone":"key","x":"P(two reds) = 3/5 × 2/4 = **3/10**"}`,
  },
  {
    id: "chem-params-truncated", model: "gpt-mini", q: "Balance iron rusting, and show y = a sin(bx)", valid: 3, invalid: 1, first: "scene",
    raw: `{"t":"scene","title":"Rust and waves","speech":"Iron and oxygen make iron oxide; and a and b stretch the sine wave."}
{"t":"equation","x":"Fe + O2 -> Fe2O3","balance":true}
{"t":"plot","fn":["a sin(b x)"],"params":{"a":[0.5,3,1],"b":[0.5,4,1]},"y":[-3.5,3.5]}
{"t":"matrix","rows":[[2,1],[1,3]],"op":"det","hl":[[0,0],[1`,
  },
  {
    id: "mark-and-say", model: "gemini-flash", q: "Where do I change my password?", valid: 4, invalid: 0, first: "scene",
    raw: `{"t":"scene","title":"Password","speech":"It's under Security."}
{"t":"say","x":"Then press Change password."}
{"t":"mark","ref":"s41","l":"Security","st":"arrow"}
{"t":"mark","ref":"s57","l":"Change password","st":"box"}`,
  },
  {
    id: "beats-build", model: "claude-haiku", q: "How does guess and check work?", valid: 4, invalid: 0, first: "scene",
    raw: `{"t":"scene","title":"Guess and check","speech":"Guess, see how far off you are, and adjust."}
{"t":"graph","layout":"lr","n":["g:Guess 18","c:Too low","a:Try 56"],"e":["g>c","c>a"],"beats":["Start with a guess, eighteen.","It's too low.",["a","So try fifty-six."]]}
{"t":"steps","items":["Guess","Compare","Adjust"],"beats":["Guess.","Compare.","Adjust, and repeat."]}
{"t":"mark","ref":"s12","l":"Answer box","st":"box","say":"Type it in here."}`,
  },
  {
    id: "beats-loose", model: "llama-local", q: "Explain the three steps", valid: 2, invalid: 1, first: "scene",
    raw: `{"t":"scene","speech":"Three steps."}
{"t":"steps","items":["Heat","Mix","Cool"],"beats":[{"part":"1","say":"Heat it first."},{"to":"Mix","x":"Then mix."},"Let it cool.",],}
{"t":"steps","items":["x"],"beats":["never closed]}`,
  },
];
