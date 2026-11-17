// A realistic Ghost Render answer (what a fast model streams for "how does an Arduino blink an LED?"),
// and a chunker that splits it into model-sized pieces. Used by test/showme-timing.js (the stream routes)
// and test/e2e-showme-timing.js (the whole app, measured in the overlay).
export const ANSWER_LINES = [
  { t: "scene", title: "Blinking an LED", layout: "card", speech: "The Arduino switches pin thirteen on and off in a loop. Each time it's on, current flows through the resistor and lights the LED." },
  { t: "graph", layout: "lr", flow: true, n: ["code:Your sketch", "chip:ATmega328P", "pin:Pin 13", "res:220 Ω resistor", "led:LED"], e: ["code>chip:upload", "chip>pin", "pin>res", "res>led"],
    beats: [["code", "Your sketch runs on the board's chip."], ["chip", "The chip sets pin thirteen high."], ["pin", "Five volts appear on the pin."], ["res", "The resistor limits the current."], ["led", "And the LED lights up."]] },
  { t: "code", lang: "cpp", x: "void loop() {\n  digitalWrite(13, HIGH);\n  delay(1000);\n  digitalWrite(13, LOW);\n  delay(1000);\n}", say: "In code, that's just four lines in the loop." },
  { t: "callout", tone: "key", x: "One second on, one second off: **delay(1000)** is a thousand milliseconds." },
];
export const ANSWER = ANSWER_LINES.map((l) => JSON.stringify(l)).join("\n") + "\n";

/** The answer cut like model tokens: 3–14 characters, with a deterministic pseudo-random size. */
export function chunks(text = ANSWER, seed = 7) {
  const out = [];
  let x = seed;
  for (let i = 0; i < text.length;) { x = (x * 1103515245 + 12345) & 0x7fffffff; const n = 3 + (x % 12); out.push(text.slice(i, i + n)); i += n; }
  return out;
}
/** A delay per chunk, 30–80 ms (deterministic). */
export const delayOf = (i) => 30 + ((i * 37) % 51);
