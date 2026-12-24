import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { Writable } from 'node:stream'
import test from 'node:test'
import { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { apply, inject } from './index.js'

function setup() {
  let tool
  const saved = []
  assert.deepEqual(inject, ['tools', 'attachments', 'llm'])
  apply({
    tools: { register(definition) { tool = definition } },
    attachments: {
      async saveImages(inputs) {
        return inputs.map(({ data, mediaType, name }) => {
          assert.equal(mediaType, 'image/png')
          const png = Buffer.from(data)
          assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a')
          saved.push(png)
          return {
            attachmentId: `id-${saved.length}`, mediaType, name, bytes: png.length,
            width: png.readUInt32BE(16), height: png.readUInt32BE(20),
          }
        })
      },
    },
  })
  assert.equal(tool.name, 'text_to_image')
  assert.deepEqual(tool.parameters.required, ['text'])
  async function run(text) {
    const args = { text }
    const result = await tool.execute(args, { signal: new AbortController().signal })
    assert.deepEqual(validateJsonSchemaValue(tool.output.schema, result), [])
    return tool.output.render(args, result)
  }
  return { run, saved }
}

const page = { png: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' }
function stub(t, respond) {
  return t.mock.method(childProcess, 'execFile', (file, args, options, done) => {
    assert.match(file, /dsh-text-image(?:\.exe)?$/)
    assert.deepEqual(args, [])
    return { stdin: new Writable({
      write(chunk, encoding, callback) {
        const result = respond(chunk.toString('utf8'))
        if (result instanceof Error) done(result, '', '渲染出错\n')
        else done(null, JSON.stringify(result), '')
        callback()
      },
    }) }
  })
}

test('stub: UTF-8 stdin, ordered attachments and verbatim tail', async t => {
  const text = '中文 🌐\n$HOME'
  stub(t, input => {
    assert.equal(input, text)
    return [page, page, { text: ' 尾文\n' }]
  })
  const { run } = setup()
  const blocks = await run(text)
  assert.deepEqual(blocks.map(b => b.type), ['image', 'image', 'text'])
  assert.deepEqual(blocks.slice(0, 2).map(b => b.attachment.attachmentId), ['id-1', 'id-2'])
  assert.equal(blocks[2].text, ' 尾文\n')
})

test('stub: byte and page limits, stderr and invalid base64', async t => {
  const replies = [[{ text: '短' }], Array(33).fill(page), new Error(), [{ png: '!' }], Array(32).fill(page)]
  const exec = stub(t, () => replies.shift())
  const { run, saved } = setup()
  const limit = '🌐'.repeat(65536)
  await assert.rejects(run(limit + 'x'), /256 KiB/)
  await assert.rejects(run(1))
  assert.equal(exec.mock.callCount(), 0)
  assert.deepEqual(await run(limit), [{ type: 'text', text: '短' }])
  await assert.rejects(run('x'), /32/)
  await assert.rejects(run('x'), /渲染出错/)
  await assert.rejects(run('x'))
  assert.equal(saved.length, 0)
  assert.equal((await run('x')).length, 32)
})

test('Rust: real binary produces PNG pages through the DSH tool', async () => {
  const { run, saved } = setup()
  const blocks = await run('中文测试 Text to image.\n'.repeat(120))
  assert.ok(saved.length >= 1 && saved.length <= 32)
  for (const [i, png] of saved.entries()) {
    assert.equal(blocks[i].type, 'image')
    assert.ok(blocks[i].attachment.width > 0 && blocks[i].attachment.height > 0)
    assert.equal(png.toString('ascii', png.length - 8, png.length - 4), 'IEND')
  }
})
