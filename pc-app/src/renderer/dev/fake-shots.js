// Fake browser screenshots for the design mock (npm run design). Canvas drawings, nothing real.
function canvas(w, h) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return [c, c.getContext('2d')]
}
function wrap(x, text, left, top, width, lh) {
  let line = ''
  let y = top
  for (const w of text.split(' ')) {
    const next = line ? `${line} ${w}` : w
    if (x.measureText(next).width > width && line) {
      x.fillText(line, left, y)
      line = w
      y += lh
    } else line = next
  }
  if (line) x.fillText(line, left, y)
  return y + lh
}
export function wikiShot() {
  const [c, x] = canvas(800, 450)
  x.fillStyle = '#ffffff'
  x.fillRect(0, 0, 800, 450)
  x.fillStyle = '#f8f9fa'
  x.fillRect(0, 0, 800, 56)
  x.fillStyle = '#a2a9b1'
  x.fillRect(0, 56, 800, 1)
  x.strokeStyle = '#202122'
  x.lineWidth = 1.5
  x.beginPath()
  x.arc(38, 28, 17, 0, Math.PI * 2)
  x.stroke()
  x.fillStyle = '#202122'
  x.font = 'bold 18px Georgia, serif'
  x.fillText('W', 29, 35)
  x.font = '15px Georgia, serif'
  x.fillText('WIKIPEDIA', 64, 27)
  x.font = '10px Georgia, serif'
  x.fillText('The Free Encyclopedia', 64, 42)
  x.strokeStyle = '#a2a9b1'
  x.strokeRect(250, 14, 330, 28)
  x.fillStyle = '#72777d'
  x.font = '13px sans-serif'
  x.fillText('Search Wikipedia', 262, 33)
  x.fillStyle = '#202122'
  x.font = '30px Georgia, serif'
  x.fillText('Photosynthesis', 30, 102)
  x.fillStyle = '#a2a9b1'
  x.fillRect(30, 114, 740, 1)
  x.fillStyle = '#54595d'
  x.font = '12px sans-serif'
  x.fillText('From Wikipedia, the free encyclopedia', 30, 136)
  x.fillStyle = '#202122'
  x.font = '14px sans-serif'
  let y = wrap(
    x,
    'Photosynthesis is a system of biological processes by which photosynthetic organisms, such as most plants, algae and cyanobacteria, convert light energy, typically from sunlight, into the chemical energy necessary to fuel their metabolism.',
    30,
    168,
    470,
    21
  )
  wrap(
    x,
    'Most plants, algae and cyanobacteria take in carbon dioxide and water and release oxygen as a waste product. Photosynthesis is largely responsible for producing and maintaining the oxygen content of the Earth\u2019s atmosphere.',
    30,
    y + 10,
    470,
    21
  )
  // Infobox with a simple diagram.
  x.fillStyle = '#f8f9fa'
  x.fillRect(530, 140, 240, 280)
  x.strokeStyle = '#a2a9b1'
  x.strokeRect(530, 140, 240, 280)
  x.fillStyle = '#ffd54a'
  x.beginPath()
  x.arc(585, 190, 22, 0, Math.PI * 2)
  x.fill()
  x.save()
  x.translate(680, 270)
  x.rotate(-0.6)
  x.fillStyle = '#3f9b3f'
  x.beginPath()
  x.ellipse(0, 0, 62, 28, 0, 0, Math.PI * 2)
  x.fill()
  x.strokeStyle = '#2c6e2c'
  x.lineWidth = 2
  x.beginPath()
  x.moveTo(-60, 0)
  x.lineTo(60, 0)
  x.stroke()
  x.restore()
  x.fillStyle = '#202122'
  x.font = '12px sans-serif'
  x.fillText('CO\u2082 + H\u2082O + light', 560, 355)
  x.fillText('\u2192 glucose + O\u2082', 560, 375)
  x.fillStyle = '#54595d'
  x.font = '11px sans-serif'
  x.fillText('Overview of photosynthesis', 560, 405)
  return c.toDataURL('image/png')
}
