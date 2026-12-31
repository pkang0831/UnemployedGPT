// Pixel-art mascot drawn on the hidden #art canvas and reused on share cards.

export const INK_COLOR = '#241f1b'

const PALETTE = {
  x: INK_COLOR,
  o: '#ff672c',
  y: '#ffa25b',
  s: '#c04420',
  w: '#fff6cf',
  g: '#aea698',
  d: '#dfd7c7'
}
const CANVAS_WIDTH = 84
const CANVAS_HEIGHT = 56

// Draws a sprite given as rows of palette keys. "." and unknown keys are transparent.
function drawSprite(context, rows, left, top) {
  rows.forEach((row, rowIndex) => {
    [...row].forEach((paletteKey, columnIndex) => {
      const color = PALETTE[paletteKey]
      if (!color) return
      context.fillStyle = color
      context.fillRect(left + columnIndex, top + rowIndex, 1, 1)
    })
  })
}

export function drawMascot(canvas) {
  const context = canvas.getContext('2d')
  function fill(x, y, width, height, paletteKey = 'x') {
    context.fillStyle = PALETTE[paletteKey]
    context.fillRect(x, y, width, height)
  }
  // An outlined rectangle with pixel-rounded corners.
  function roundedBlock(x, y, width, height, paletteKey) {
    fill(x + 2, y, width - 4, height)
    fill(x, y + 2, width, height - 4)
    fill(x + 1, y + 1, width - 2, height - 2)
    fill(x + 2, y + 2, width - 4, height - 4, paletteKey)
  }

  context.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT)
  fill(10, 50, 67, 2, 'd')
  fill(20, 52, 50, 2, 'd')

  roundedBlock(15, 10, 47, 32, 's')
  fill(18, 12, 40, 28, 'o')
  fill(18, 12, 39, 2, 'y')
  fill(17, 14, 2, 24, 'y')
  fill(56, 12, 2, 28)
  fill(59, 15, 1, 19, 'o')

  roundedBlock(21, 16, 32, 20, 'w')
  fill(23, 18, 28, 16)
  fill(23, 18, 28, 1, 's')

  for (const eyeX of [27, 41]) {
    fill(eyeX, 26, 7, 2, 'w')
    fill(eyeX, 25, 1, 1, 'w')
    fill(eyeX + 6, 25, 1, 1, 'w')
    fill(eyeX, 29, 3, 1, 'o')
  }
  fill(35, 30, 4, 1, 'w')
  fill(48, 38, 4, 1)
  fill(20, 38, 2, 1, 'w')

  roundedBlock(22, 41, 33, 6, 's')
  fill(25, 43, 24, 2, 'o')

  roundedBlock(12, 45, 43, 8, 'g')
  fill(14, 47, 38, 3, 'w')
  for (let keyX = 16; keyX < 52; keyX += 4) fill(keyX, 47, 1, 2)
  fill(15, 49, 37, 1, 'g')
  fill(15, 51, 37, 1)

  drawSprite(context, [
    'xxxxxxxxxxxxx...',
    'xwwwwwwwwwwwx...',
    'xwooooooooowxxxx',
    'xwwwwwwwwwdgx..x',
    'xwwwwwwwwwdgx..x',
    'xwwwoowwwwdgx..x',
    'xwwoooowwwdgxxxx',
    'xwwwoowwwwdgx...',
    'xddddddddddgx...',
    '.xxxxxxxxxxx....'
  ], 62, 41)
  drawSprite(context, ['.x..x', 'x..x.', 'x..x.', '.x..x', '.x..x'], 66, 34)
  drawSprite(context, ['xxxxx', '...x.', '..x..', '.x...', 'xxxxx'], 61, 6)
  drawSprite(context, [
    'xxxxxxx',
    '.....xx',
    '....xx.',
    '...xx..',
    '..xx...',
    '.xx....',
    'xxxxxxx'
  ], 70, 0)
  drawSprite(context, ['..x..', '..x..', 'xxxxx', '..x..', '..x..'], 6, 28)
  drawSprite(context, ['.x.', 'xxx', '.x.'], 10, 19)
}
