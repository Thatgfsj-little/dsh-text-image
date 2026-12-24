import childProcess from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { admitEncodedImages } from '@deepseek-ai/dsh-attachment'
import { defineTool } from '@deepseek-ai/dsh-tools'

import { install } from './compact.js'
export const inject = ['tools', 'attachments', 'llm']
const suffix = process.platform === 'win32' ? '.exe' : ''
const binary = fileURLToPath(new URL(`./bin/dsh-text-image${suffix}`, import.meta.url))

function renderText(text, signal, side = 800) {
  return new Promise((resolve, reject) => {
    const child = childProcess.execFile(binary, [], {
      env: { ...process.env, DSH_TEXT_IMAGE_SIDE: String(side) },
      signal, windowsHide: true, timeout: 60000, maxBuffer: 64 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout)
      if (error.code === 'ENOENT') return reject(new Error('未找到渲染程序，请先运行 npm run build'))
      reject(signal?.reason ?? new Error(stderr.trim() || `文字渲染失败：${error.message}`))
    })
    // When the renderer exits early, prefer its stderr over a broken pipe.
    child.stdin.on('error', error => {
      if (error.code !== 'EPIPE') reject(error)
    })
    child.stdin.end(text, 'utf8')
  })
}

async function toBlocks(stdout, attachments) {
  const parts = JSON.parse(stdout)
  if (!Array.isArray(parts) || !parts.length) throw new Error('渲染程序未返回内容')
  const images = []
  let tail
  for (const [i, part] of parts.entries()) {
    if (part && Object.keys(part).length === 1) {
      if (typeof part.png === 'string') {
        if (images.length >= 32) throw new Error('图片不能超过 32 页')
        images.push({ data: part.png, mediaType: 'image/png', name: `page-${i + 1}.png` })
        continue
      }
      if (typeof part.text === 'string' && i === parts.length - 1) {
        tail = part.text
        continue
      }
    }
    throw new Error('渲染程序返回的内容格式错误')
  }
  const refs = images.length ? await admitEncodedImages(attachments, images) : []
  const blocks = refs.map(attachment => ({ type: 'image', attachment }))
  if (tail !== undefined) blocks.push({ type: 'text', text: tail })
  return blocks
}

const requiredString = { type: 'string', required: true }
const requiredInteger = { type: 'integer', required: true }
const attachment = {
  type: 'object', required: true, additionalProperties: true,
  properties: {
    attachmentId: requiredString, mediaType: requiredString,
    bytes: requiredInteger, width: requiredInteger, height: requiredInteger,
  },
}

function block(type, properties) {
  return {
    type: 'object', additionalProperties: false,
    properties: { type: { ...requiredString, const: type }, ...properties },
  }
}

export function apply(ctx) {
  install(ctx, async (text, signal, side) => {
    if (Buffer.byteLength(text) > 256 * 1024) throw new Error('摘要过长')
    return JSON.parse(await renderText(text, signal, side))
  })
  ctx.tools.register(defineTool({
    name: 'text_to_image',
    description: '将给定文字分页渲染为 PNG 附件，短尾文以文本返回。最多 256 KiB、32 张图片。',
    host: 'independent',
    parameters: { text: requiredString },
    output: {
      schema: { type: 'array', items: { oneOf: [
        block('image', { attachment }), block('text', { text: requiredString }),
      ] } },
      render: (_, blocks) => blocks,
    },
    async execute({ text }, { signal }) {
      if (Buffer.byteLength(text) > 256 * 1024) throw new Error('输入不能超过 256 KiB')
      signal?.throwIfAborted()
      const stdout = await renderText(text, signal)
      signal?.throwIfAborted()
      return toBlocks(stdout, ctx.attachments)
    },
  }))
}
