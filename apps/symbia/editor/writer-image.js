// 8192 × 4320 × 4 bytes plus container overhead. The JSON service receives
// a display copy, never several hundred megabytes of base64 per request.
export const inputBytes = 144 * 1024 * 1024
export const inputPixels = 8192 * 4320
export const uploadBytes = 6 * 1024 * 1024
export const mimeTypes = ['image/jpeg','image/png','image/webp','image/bmp']

// Browsers can decode animated files, but the image endpoint accepts only
// static frames. Check the same PNG chunk names and WebP flag before preview.
export function isAnimated(type, buffer) {
  const bytes = new DataView(buffer)
  const chunk = offset => String.fromCharCode(...new Uint8Array(buffer, offset, 4))
  if (type === 'image/webp') {
    return bytes.byteLength > 20 && chunk(12) === 'VP8X' && (bytes.getUint8(20) & 2) !== 0
  }
  if (type === 'image/png') {
    for (let i = 8; i + 12 <= bytes.byteLength; i += bytes.getUint32(i) + 12) {
      if (['acTL', 'fcTL', 'fdAT'].includes(chunk(i+4))) return true
    }
  }
  return false
}

export function validateImage(file) {
  if (!mimeTypes.includes(file.type)) throw new Error('请选择 JPG、PNG、WebP 或 BMP 图片')
  if (file.size > inputBytes) throw new Error('每张图片最多 144 MiB')
}

function dataURL(file) {
  return new Promise((resolve,reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('读取图片失败，请重新选择'))
    reader.onload = () => resolve(reader.result)
    reader.readAsDataURL(file)
  })
}

async function reduce(bitmap) {
  const canvas = document.createElement('canvas')
  try {
    for (const [side,quality] of [[8192,.93],[6144,.89],[3840,.86],[2560,.8],[1920,.75]]) {
      const scale = Math.min(1,side / Math.max(bitmap.width,bitmap.height))
      canvas.width = Math.max(1,Math.round(bitmap.width * scale))
      canvas.height = Math.max(1,Math.round(bitmap.height * scale))
      canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height)
      const blob = await new Promise(resolve => canvas.toBlob(resolve,'image/webp',quality))
      if (blob && blob.size <= uploadBytes) return blob
    }
    throw new Error('图片无法压缩到上传大小，请换一张图片')
  } finally { canvas.width = canvas.height = 0 }
}

export async function readImage(file) {
  validateImage(file)
  if (file.type === 'image/png' || file.type === 'image/webp') {
    const source = file.type === 'image/webp' ? file.slice(0,24) : file
    if (isAnimated(file.type,await source.arrayBuffer())) throw new Error('请选择静态图片')
  }
  let bitmap
  try { bitmap = await createImageBitmap(file) }
  catch { throw new Error('无法打开这张图片，请检查文件') }
  try {
    if (bitmap.width * bitmap.height > inputPixels) throw new Error('图片总像素不能超过 8192 × 4320')
    const convert = file.type === 'image/bmp' || file.size > uploadBytes
    return {url:await dataURL(convert ? await reduce(bitmap) : file),caption:''}
  } finally { bitmap.close() }
}
