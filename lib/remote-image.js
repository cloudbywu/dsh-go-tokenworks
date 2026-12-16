// SPDX-License-Identifier: AGPL-3.0-only
// Companion needs pixel dimensions even when the host hands us just bytes.
// Parse the container header without decoding or resizing the user's image.
export function remoteImage(bytes, limit) {
  const b = Buffer.from(bytes)
  if (!b.length || !limit || b.length > limit) throw new Error('图片超过电脑允许的大小')
  let width, height, type
  if (b.length >= 24 && b.toString('hex', 0, 8) === '89504e470d0a1a0a' && b.toString('ascii', 12, 16) === 'IHDR') {
    type = 'png'
    width = b.readUInt32BE(16)
    height = b.readUInt32BE(20)
  } else if (b.length >= 30 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
    type = 'webp'
    const chunk = b.toString('ascii', 12, 16)
    if (chunk === 'VP8X') {
      width = 1 + b.readUIntLE(24, 3)
      height = 1 + b.readUIntLE(27, 3)
    } else if (chunk === 'VP8L' && b[20] === 0x2f) {
      const dims = b.readUInt32LE(21)
      width = (dims & 0x3fff) + 1
      height = ((dims >>> 14) & 0x3fff) + 1
    } else if (chunk === 'VP8 ' && b.toString('hex', 23, 26) === '9d012a') {
      width = b.readUInt16LE(26) & 0x3fff
      height = b.readUInt16LE(28) & 0x3fff
    }
  } else if (b[0] === 255 && b[1] === 216) {
    type = 'jpeg'
    for (let at = 2; at + 9 < b.length && b[at] === 255;) {
      const marker = b[at + 1]
      if (marker === 255) { at++; continue }
      const length = b.readUInt16BE(at + 2)
      if (length < 2 || at + 2 + length > b.length || marker === 218) break
      if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker) && length >= 8) {
        height = b.readUInt16BE(at + 5)
        width = b.readUInt16BE(at + 7)
        break
      }
      at += length + 2
    }
  }
  if (!width || !height) throw new Error('请选择 PNG、JPEG 或 WebP 图片')
  return { name: 'image.' + type, mediaType: 'image/' + type, width, height, data: b.toString('base64') }
}
