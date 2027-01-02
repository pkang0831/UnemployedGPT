// Draws the 1080-px-wide PNG card used when sharing an exchange.

import { INK_COLOR } from './art.js'

const CARD_WIDTH = 1080
const CARD_MIN_HEIGHT = 860
const TEXT_LEFT = 78
const TEXT_MAX_WIDTH = 900
const PROMPT_FONT = '40px Arial'
const PROMPT_LINE_HEIGHT = 54
const REPLY_FONT = 'bold 58px Arial'
const REPLY_LINE_HEIGHT = 76
export const WATERMARK = 'unemployedgpt.com'

export function drawShareCard({
  document,
  mascotCanvas,
  prompt,
  reply,
  moodName,
  personaName,
  footerText,
  dark
}) {
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  canvas.width = CARD_WIDTH

  const promptLines = wrapText(context, prompt, PROMPT_FONT)
  const replyLines = wrapText(context, reply, REPLY_FONT)
  // Setting the height clears the canvas state, so it happens before drawing.
  const promptHeight = promptLines.length * PROMPT_LINE_HEIGHT
  const replyHeight = replyLines.length * REPLY_LINE_HEIGHT
  canvas.height = Math.max(CARD_MIN_HEIGHT, 400 + promptHeight + replyHeight)

  const textColor = dark ? '#f5f5f5' : INK_COLOR
  context.fillStyle = dark ? '#212121' : '#faf8f1'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.imageSmoothingEnabled = false
  context.drawImage(mascotCanvas, 796, 30, 210, 140)

  context.fillStyle = textColor
  context.font = 'bold 38px Arial'
  context.fillText(moodName, TEXT_LEFT, 108)

  let lineTop = 230
  context.font = PROMPT_FONT
  for (const line of promptLines) {
    context.fillText(line, TEXT_LEFT, lineTop)
    lineTop += PROMPT_LINE_HEIGHT
  }

  context.fillStyle = dark ? '#ff976c' : '#d34310'
  context.font = 'bold 34px Arial'
  context.fillText(personaName, TEXT_LEFT, lineTop + 40)
  lineTop += 123

  context.fillStyle = textColor
  context.font = REPLY_FONT
  for (const line of replyLines) {
    context.fillText(line, TEXT_LEFT, lineTop)
    lineTop += REPLY_LINE_HEIGHT
  }

  context.font = '30px Arial'
  context.fillText(footerText, TEXT_LEFT, canvas.height - 60)

  // A quiet watermark, so a saved image still says where it came from.
  context.fillStyle = dark ? '#8f8f8f' : '#948d7c'
  context.font = '24px Arial'
  context.textAlign = 'right'
  context.fillText(WATERMARK, CARD_WIDTH - TEXT_LEFT, canvas.height - 24)
  return canvas
}

// Splits text into lines no wider than TEXT_MAX_WIDTH. Spaces and the start of
// every Hangul syllable are break points; a too-long word breaks by character.
function wrapText(context, text, font) {
  context.font = font
  const lines = ['']
  const overflows = candidateLine =>
    context.measureText(candidateLine).width > TEXT_MAX_WIDTH
  for (const segment of text.split(/(\s+|(?=[가-힣]))/u)) {
    if (overflows(lines.at(-1) + segment)) lines.push('')
    for (const character of segment) {
      if (overflows(lines.at(-1) + character)) lines.push('')
      lines[lines.length - 1] += character
    }
  }
  return lines
}
