// What of a page goes into a picture for the AI, in the terms of Chromium's Page.captureScreenshot. That measures in points
// of the screen, and on a page zoomed with Ctrl + those aren't the page's own pixels: taken for the same, what is right and
// below is missing, at 150 % more than half. One pixel of the picture is one of the page, so that a place in it is the place
// to click, also on a scaled screen.

// Claude takes no picture with a longer side. And that of a very long page needs so much memory that the whole browser can go
// down with it (66,000 pixels did it).
const LONGEST = 8000;

/**
 * What to photograph before a whole page. On a page that has only just come up the first such picture can be the first screenful
 * over and over (measured: 5 of 10 after the start), the second never is.
 */
export const FIRST = { x: 0, y: 0, width: 8, height: 8, scale: 1 };

/**
 * @param {object} m what Page.getLayoutMetrics says
 * @param {{ width: number, height: number }} [view] the size of the window, for what is on the screen; without it all of the page
 * @returns {{ clip: object, note?: string }} note: what the AI has to know about the picture
 */
export function pictureOf(m, view) {
  const { zoom = 1, scale: pinched = 1, pageX, pageY } = m.cssVisualViewport, page = m.cssContentSize;
  const part = view
    ? { x: pageX, y: pageY, width: view.width / pinched, height: view.height / pinched }
    : { x: 0, y: 0, width: Math.min(page.width, LONGEST), height: Math.min(page.height, LONGEST) };
  const side = page.width > page.height ? "width" : "height"; // both are rounded: the longer one says it more exactly
  const clip = { scale: (page[side] / m.contentSize[side]) * (view ? pinched : 1) };
  for (const k in part) clip[k] = part[k] * zoom;
  if (view || page.height <= LONGEST) return { clip };
  return { clip, note: `The page is ${Math.round(page.height)} pixels long, too much for one picture: this is the first ${LONGEST}. For the rest scroll down and take a picture of what is on the screen, or read the page's text.` };
}
