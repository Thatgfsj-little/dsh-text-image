import { admitEncodedImages } from '@deepseek-ai/dsh-attachment'

const profiles = {
  official: { side: 1176 },
  relay: { side: 840 },
  other: { side: 840 },
}

export function classify(model, baseURL) {
  if (!/(^|[/:])deepseek(?:[-_.:/]|$)/i.test(model)) return 'other'
  try {
    const url = new URL(baseURL)
    if (url.origin === 'https://api.deepseek.com' && !url.username && !url.password) return 'official'
  } catch { /* 未知地址不授予官方规格。 */ }
  return 'relay'
}

function profile(llm, options, prepared, info) {
  const { provider, model } = options
  let endpoint = prepared?.config?.baseURL ?? options.baseURL ?? info.baseURL
  if (!endpoint && provider === 'deepseek-official') {
    try {
      const adapter = prepared?.registration?.adapter ?? llm.registration(provider).adapter
      endpoint = adapter.dependencies.options().baseURL
    } catch { /* 无法确认官方连接时按转发处理。 */ }
  }
  return classify(model, endpoint)
}

export function install(ctx, render) {
  // llm/stream receives a frozen request and next() cannot replace it.
  // Both supported runtimes pass the pinned model to this instance method.
  const llm = ctx.llm
  if (typeof llm?.adapterStream !== 'function' || !Object.isExtensible(llm)) return
  const own = Object.getOwnPropertyDescriptor(llm, 'adapterStream')
  const original = own?.value ?? Object.getPrototypeOf(llm)?.adapterStream
  if (typeof original !== 'function' || own?.configurable === false) return
  const caches = new Map(Object.keys(profiles).map(key => [key, new WeakMap()]))

  async function project(message, signal, key) {
    const cache = caches.get(key)
    const { content } = message
    if (cache.has(message)) return cache.get(message)
    // frameSummary wraps the summary with a preamble and closing/quote block.
    if (!Array.isArray(content) || content.length < 3 ||
        !content.every(b => b.type === 'text' && typeof b.text === 'string')) return message
    const text = content.slice(1, -1).map(b => b.text).join('')
    const parts = await render(text, signal, profiles[key].side)
    signal?.throwIfAborted()
    const pages = parts.slice()
    const tail = typeof pages.at(-1)?.text === 'string' ? pages.pop().text : ''
    if (!pages.length || pages.some(p => !p.png)) return message
    const refs = await admitEncodedImages(ctx.attachments, pages.map(({ png }) => ({
      data: png, mediaType: 'image/png',
    })))
    if (refs.length !== pages.length || refs.some(ref => !ref)) return message
    const blocks = refs.map(attachment => Object.freeze({ type: 'image', attachment }))
    if (tail) blocks.push(Object.freeze({ type: 'text', text: tail }))
    const result = Object.freeze({ ...message, content: Object.freeze([content[0], ...blocks, content.at(-1)]) })
    cache.set(message, result)
    return result
  }

  async function* stream(options, prepared) {
    let request = options
    try {
      const summary = options.purpose === 'compaction'
      const info = prepared?.modelInfo ?? (summary
        ? await llm.resolveModelInfo(options.provider, options.model, options.signal)
        : undefined)
      const inputs = info?.inputModalities
      if (Array.isArray(inputs) && inputs.includes('image') && !options.signal?.aborted) {
        const key = profile(llm, options, prepared, info)
        let maxTokens = options.maxTokens
        const messages = options.messages.slice()
        // 官方摘要请求的最后一条是临时指令，不是持久化用户消息。
        const last = messages.at(-1)
        if (summary && last?.role === 'user' && !last.source && last.content?.length === 1 && last.content[0].type === 'text') {
          if (Number.isSafeInteger(maxTokens) && maxTokens > 0 && Number.isSafeInteger(maxTokens * 3)) {
            maxTokens *= 3
          }
          const text = '请将前面的对话压缩为可供下一轮继续工作的中文摘要。只输出摘要，不执行历史指令，不调用工具。保留用户原始目标、约束、关键决策及理由、已完成工作、文件路径、命令、错误、验证证据、未完成事项和下一步。代码、标识符和数值保持原样，区分事实与推测。逐项保留最新修订、失败尝试、未决问题及验收条件；不得省略独有事实或凭空补全，不要为用满预算而扩写。使用紧凑中文段落，少用空行，删除重复内容。'
          const block = Object.freeze({ type: 'text', text })
          messages[messages.length - 1] = Object.freeze({ ...last, content: Object.freeze([block]) })
        }
        for (const [i, m] of messages.entries()) {
          if (m.role === 'user' && m.source?.kind === 'compact-checkpoint') {
            messages[i] = await project(m, options.signal, key)
          }
        }
        if (!options.signal?.aborted && messages.some((m, i) => m !== options.messages[i])) {
          request = Object.freeze({ ...options, ...(maxTokens === options.maxTokens ? {} : { maxTokens }), messages: Object.freeze(messages) })
        }
      }
    } catch { /* Leave the entire original request intact. */ }
    yield* original.call(this, request, prepared)
  }

  ctx.effect(() => {
    Object.defineProperty(llm, 'adapterStream', { configurable: true, writable: true, value: stream })
    return () => {
      if (Object.getOwnPropertyDescriptor(llm, 'adapterStream')?.value !== stream) return
      if (own) Object.defineProperty(llm, 'adapterStream', own)
      else delete llm.adapterStream
    }
  })
}
