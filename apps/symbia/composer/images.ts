import {Image, OffscreenCanvas, Picker, platform} from 'nsh'
import type {Photo} from './document'

export const fileLimit=144*1024*1024
const pixels=8192*4320
const uploadLimit=6*1024*1024

export function animated(type:string, bytes:Uint8Array) {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  const tag=(i:number)=>String.fromCharCode(...bytes.subarray(i,i+4))
  if (type==='image/webp') return bytes.length>20 && tag(12)==='VP8X' && !!(bytes[20]&2)
  if (type==='image/png') {
    for (let i=8;i+12<=bytes.length;i+=view.getUint32(i)+12) {
      if (['acTL','fcTL','fdAT'].includes(tag(i+4))) return true
    }
  }
  return false
}

export function checkSize(size:number,w:number,h:number) {
  if (!size || size>fileLimit) throw Error('图片为空或超过 144 MiB。')
  if (w<=0 || h<=0 || !Number.isFinite(w*h) || w*h>pixels) throw Error('图片总像素不能超过 8192 × 4320。')
}

// The picker resizes large photos on native platforms. Clipboard and dropped
// images still need the same upload budget, including lossless screenshots.
async function reduce(src:string,width:number,height:number) {
  const web=platform.os==='web' && (globalThis as any).document
  const image=web?.createElement('img')
  if (image) {
    image.src=src
    await image.decode()
  } else await Image.prefetch(src)
  for (const side of [3840,2560,1920,1280,1024]) {
    const scale=Math.min(1,side/Math.max(width,height))
    const w=Math.max(1,Math.round(width*scale)),h=Math.max(1,Math.round(height*scale))
    let blob:Blob|null
    if (image) {
      const canvas=web.createElement('canvas')
      canvas.width=w
      canvas.height=h
      canvas.getContext('2d').drawImage(image,0,0,w,h)
      blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/webp',.89))
      canvas.width=canvas.height=0
    } else {
      const canvas=new OffscreenCanvas(w,h)
      canvas.getContext('2d').drawImage(src,0,0,w,h)
      blob=await canvas.convertToBlob({type:'image/png',scale:1})
    }
    if (blob && blob.size>0 && blob.size<=uploadLimit) return blob
  }
  throw Error('图片无法压缩到上传大小，请换一张图片。')
}

export async function readPhoto(file:Blob,size?:{width:number,height:number}):Promise<Photo> {
  if (!['image/jpeg','image/png','image/webp','image/bmp'].includes(file.type)) throw Error('请选择 JPG、PNG、WebP 或 BMP 图片。')
  checkSize(file.size,1,1)
  const src=URL.createObjectURL(file)
  try {
    const {width,height}=size || await Image.getSize(src)
    checkSize(file.size,width,height)
    if ((file.type==='image/png' || file.type==='image/webp') &&
        animated(file.type,new Uint8Array(await file.slice(0,file.type==='image/webp'?24:file.size).arrayBuffer()))) {
      throw Error('请选择静态图片。')
    }
    const result=file.type==='image/bmp' || file.size>uploadLimit ? await reduce(src,width,height) : file
    const data=Buffer.from(await result.arrayBuffer()).toString('base64')
    return {id:null,url:'data:'+result.type+';base64,'+data,caption:''}
  } finally {URL.revokeObjectURL(src)}
}

// A native file manager supplies local URLs instead of blobs. Only ask the
// platform image loader to decode those files. Never fetch dropped web links.
export async function readDroppedPhoto(uri:string):Promise<Photo> {
  const url=new URL(uri)
  if(platform.os==='web' || url.protocol!=='file:' || url.host || !/\.(png|jpe?g|bmp|webp)$/i.test(url.pathname))
    throw Error('请从图片按钮选择本机的 JPG、PNG、WebP 或 BMP 图片。')
  try {
    const size=await Image.getSize(uri)
    if(size.width*size.height>pixels)throw Error()
    const file=await reduce(uri,size.width,size.height)
    return await readPhoto(file)
  } catch {throw Error('无法读取拖入或粘贴的图片，请用工具栏的图片按钮选择原文件。')}
}

export async function pickPhotos(limit:number) {
  if (limit<1) throw Error('正文最多插入 4 张图片。')
  const files=await Picker.pickImages({multiple:limit>1,limit,format:'compatible',
    ...(platform.os==='web'?{}:{maxDimension:3840,quality:.9})})
  if (files.length>limit) throw Error('正文最多插入 4 张图片。')
  const photos:Photo[]=[]
  for (const file of files) photos.push(await readPhoto(file.file,file.size))
  return photos
}
