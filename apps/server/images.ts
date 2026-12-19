import sharp from 'sharp'
import { check, Problem } from '../../packages/domain/index.ts'
import type { Contribution } from '../../packages/protocol/index.ts'

// Decode and re-encode before opening a write transaction. Never serve original
// bytes or trust the client's extension, MIME type or embedded metadata.
export async function prepareImages(images: Contribution['images']) {
  for (const image of images) {
    const bytes = Buffer.from(image.data, 'base64')
    check(bytes.length > 0 && bytes.length <= 1_572_864, 413, 'Image too large')
    try {
      const picture = sharp(bytes, { limitInputPixels: 16_000_000, failOn: 'error' })
      const { format, pages } = await picture.metadata()
      if (!['jpeg', 'png', 'webp'].includes(format) || (pages && pages > 1)) throw new Error()
      const content = await picture
        .rotate()
        .resize({ width: 1920, height: 1920, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 86 })
        .toBuffer()
      image.data = content.toString('base64')
    } catch {
      throw new Problem(422, 'Choose a valid still JPEG, PNG or WebP image')
    }
  }
}
