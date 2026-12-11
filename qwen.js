import {attachDirectionIds, directionPlanSchema, directionPrompt, guidedScorePrompt, splitDirectionIds, validatePlan} from './ab/directions.js'
import {duration, hash, id, loadSpecs, makeListening, normalizeModelScore, noteFields, now,
  scoreIssues, validateIntent} from './score.js'
import {put} from './storage.js?v=2'
import {diagnosticsAppVersion, redactResponse, redactText, sanitize} from './diagnostics.js?v=2'

export const defaultEndpoint = 'https://dashscope.aliyuncs.com/compatible-mode/v1'
export const defaultModel = 'qwen3.8-flash'

export function endpointFrom(value) {
  const url = new URL(value.trim())
  const official = /^(?:(?:dashscope(?:-intl|-us)?|token-plan)\.(?:[a-z0-9-]+\.maas\.)?|[a-z0-9-]+\.[a-z0-9-]+\.maas\.)aliyuncs\.com$/
  const hostAllowed = official.test(url.hostname) || url.hostname === 'maas.qianwenaiapi.com'
  if (url.protocol !== 'https:' || !hostAllowed || url.port || url.username || url.password ||
    url.search || url.hash || !/^\/compatible-mode\/v1(?:\/chat\/completions)?\/?$/.test(url.pathname))
    throw new Error('请填写百炼官方的 HTTPS 兼容 Base URL。')
  return url.origin + '/compatible-mode/v1'
}

export function imageData(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

const saveRun = job => put('runs', job.id, job)

export async function fetchReply(config, phase, prompt, schema, content, job, changed, extra, {schemaName, persist}) {
  const payload = {
    model: config.model,
    messages: [{role:'system', content:prompt}, {role:'user', content}],
    enable_thinking:false,
    stream:false,
    response_format:{type:'json_schema', json_schema:{name:schemaName ?? (phase === 'intent'
      ? 'photo_music_intent' : 'photo_arrangements_compact'), strict:true, schema}}
  }
  const body = JSON.stringify(payload)
  const {messages, ...configuration} = payload
  const safeMessages = messages.map(message => ({
    ...message,
    content:Array.isArray(message.content) ? message.content.map(part => part.type === 'image_url'
      ? {...part, image_url:{path:'photos/' + job.id + '/photo', mimeType:job.mimeType}} : part)
      : message.content
  }))
  const call = {
    id:id(), appVersion:diagnosticsAppVersion, requestSnapshot:sanitize({...configuration, messages:safeMessages}, config.key),
    phase, attempt: job.attempt, provider:'dashscope', endpoint:config.endpoint, requestedModel:config.model,
    promptSha256:await hash(prompt), schemaSha256:await hash(JSON.stringify(schema)),
    requestBytes:new Blob([body]).size, timeoutMs:240000, stream:false, thinking:false, outcome:'pending', ...extra
  }
  job.calls.push(call)
  const save = async () => { await persist(job); changed(job) }
  call.requestAt = now()
  await save()
  const begin = performance.now()
  call.fetchStartedAt = now()
  const decoder = new TextDecoder()
  let raw = ''
  let responseBytes = 0
  let checkpoint = Promise.resolve()
  let lastPreview = 0
  const saveProgress = () => {
    const snapshot = structuredClone(job)
    checkpoint = checkpoint.then(() => persist(snapshot)).catch(() => {})
    changed(job)
  }
  try {
    const response = await fetch(config.endpoint + '/chat/completions', {
      method:'POST', credentials:'omit', redirect:'error', signal:AbortSignal.timeout(call.timeoutMs),
      headers:{Authorization:'Bearer ' + config.key, 'Content-Type':'application/json'}, body
    })
    call.headersAt = now()
    call.headersMs = duration(begin)
    call.httpStatus = response.status
    call.exposedHeaders = Object.fromEntries(
      ['x-request-id', 'x-dashscope-request-id', 'retry-after', 'req-cost-time', 'x-envoy-upstream-service-time']
        .map(name => [name, response.headers.get(name)]).filter(([, value]) => value !== null))
    call.responseContentType = response.headers.get('content-type')
    call.providerRequestId = call.exposedHeaders['x-request-id'] ?? call.exposedHeaders['x-dashscope-request-id']
    saveProgress()
    if (response.body) {
      const reader = response.body.getReader()
      try {
        while (true) {
          const {value, done} = await reader.read()
          if (done) break
          const first = call.firstByteMs === undefined && value.byteLength
          if (first) {
            call.firstByteAt = now()
            call.firstByteMs = duration(begin)
          }
          const available = Math.max(0, 8 * 1024 * 1024 - responseBytes)
          responseBytes += value.byteLength
          raw += decoder.decode(value.subarray(0, available), {stream:true})
          if (responseBytes > 8 * 1024 * 1024) {
            call.responseTruncated = true
            call.errorCode = 'response_size_limit'
            await reader.cancel()
            throw new Error('千问回包超出 8 MB。')
          }
          if (first || performance.now() - lastPreview > 2000) {
            call.responseBytes = responseBytes
            if (raw) call.rawResponse = redactResponse(raw, config.key)
            lastPreview = performance.now()
            saveProgress()
          }
        }
        raw += decoder.decode()
      } finally { reader.releaseLock() }
    }
    call.responseComplete = true
    call.responseEndedAt = now()
    call.upstreamMs = duration(begin)
    const parsedAt = performance.now()
    let envelope
    try { envelope = sanitize(JSON.parse(raw), config.key) }
    catch (error) { if (response.ok) throw error }
    call.parseMs = duration(parsedAt)
    call.providerRequestId = call.exposedHeaders['x-request-id'] ?? call.exposedHeaders['x-dashscope-request-id'] ?? envelope?.request_id
    if (!response.ok) {
      call.errorCode = 'http_error'
      call.failureStage = 'http_status'
      call.providerErrorCode = envelope?.code ?? envelope?.error?.code ?? null
      throw new Error('百炼返回 HTTP ' + response.status + (call.providerErrorCode ? ' · ' + call.providerErrorCode : ''))
    }
    call.returnedModel = envelope.model
    call.completionId = envelope.id
    call.usage = envelope.usage ?? null
    call.providerCreatedAt = envelope.created
    const choice = envelope.choices?.[0]
    call.finishReason = choice?.finish_reason ?? null
    if (call.finishReason !== 'stop') throw new Error('千问未完整返回结果' + (call.finishReason ? ' · ' + call.finishReason : '。'))
    const contentParsedAt = performance.now()
    const result = sanitize(JSON.parse(choice.message.content), config.key)
    call.parseMs += duration(contentParsedAt)
    call.outcome = 'received'
    return {result, call}
  } catch (error) {
    call.outcome = 'failed'
    call.errorType = error.name
    call.error = redactText(error.message, config.key)
    if (error.name === 'TimeoutError') {
      call.errorCode = 'request_timeout'
      call.failureStage = call.headersAt ? 'response_body' : 'response_headers'
      call.error = '千问请求超过 240 秒，可从当前阶段重试。'
    } else if (error instanceof TypeError && !call.responseComplete) {
      call.errorCode = 'network_error'
      call.browserError = call.error
      call.failureStage = call.headersAt ? 'response_body' : 'response_headers'
      call.error = call.headersAt
        ? '已收到 HTTP ' + call.httpStatus + '，但读取回包时连接断开。'
        : '等待约 ' + Math.round(duration(begin) / 1000) + ' 秒，浏览器未收到可读的百炼 HTTP 回包。请检查接入地址的网络和系统代理。'
    }
    call.errorCode ??= 'invalid_response'
    call.failureStage ??= call.responseComplete ? 'response_decode' : 'response_body'
    throw new Error(call.error)
  } finally {
    call.responseBytes = responseBytes
    call.requestEndedAt = now()
    call.upstreamMs ??= duration(begin)
    if (raw) call.rawResponse = redactResponse(raw, config.key)
    await checkpoint
    await save()
  }
}

export function compactSchema(scoreSchema, count) {
  const schema = structuredClone(scoreSchema)
  schema.properties.candidates.minItems = count
  schema.properties.candidates.maxItems = count
  const properties = schema.$defs.event.properties
  schema.$defs.event = {
    type:'array', minItems:noteFields.length, maxItems:noteFields.length,
    prefixItems:noteFields.map(field => properties[field])
  }
  return schema
}

export function normalizeTimbreAliases(score, catalog) {
  const corrections = []
  for (const [index,candidate] of score.candidates.entries()) for (const track of candidate.tracks) {
    const alias = track.timbreId
    if (!alias.startsWith('gm-') || catalog.byId.has(alias)) continue
    const program = alias.match(/^gm-(\d{1,3})$/)?.[1]
    // GM shorthand names bank 0. Never substitute a variation bank.
    const matches = catalog.timbres.filter(timbre => timbre.kind === 'pitched' && timbre.midiBank === 0 &&
      timbre.id.startsWith('gm-') && (program === undefined ? timbre.name.split('/').some(name =>
        'gm-' + name.trim().toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'') === alias) :
        timbre.midiProgram === Number(program)))
    if (matches.length !== 1) continue
    track.timbreId = matches[0].id
    corrections.push({candidateIndex:index,from:alias,to:track.timbreId})
  }
  return corrections
}

export async function recoverTimbreAliases(job, persist) {
  if (job.score || !job.partial?.score) return false
  const call = job.calls.findLast(call => call.outcome === 'rejected' && call.validationIssues?.length)
  if (!call) return false
  const {catalog} = await loadSpecs()
  const score = structuredClone(job.partial.score)
  const corrections = normalizeTimbreAliases(score,catalog)
  if (!corrections.length || scoreIssues(score,catalog,job.count).length) return false
  if (job.guided) {
    let directionIds = job.partial.directionIds
    if (!directionIds) {
      try {
        const raw = JSON.parse(JSON.parse(call.rawResponse).choices[0].message.content)
        directionIds = splitDirectionIds(raw,job.directionPlan.directions.map(direction => direction.id))
        normalizeModelScore(raw,job.count)
        if (JSON.stringify(raw) !== JSON.stringify(job.partial.score)) return false
      } catch { return false }
    }
    job.candidateDirectionIds = directionIds
  }
  job.score = score
  job.listening = await makeListening(job.id,score)
  job.partial = undefined
  job.error = undefined
  call.recoveredFrom = {outcome:call.outcome,errorCode:call.errorCode}
  call.outcome = 'accepted'
  call.localTimbreAliases = [...(call.localTimbreAliases ?? []),...corrections]
  delete call.errorCode
  await persist(job)
  return true
}

export async function generate(job, config, changed, {guided = false, repair = true, persist = saveRun} = {}) {
  const specs = await loadSpecs()
  job.attempt++
  job.error = undefined
  job.soundfontSha256 = specs.catalog.soundfontSha256
  job.model = config.model
  job.endpoint = config.endpoint
  const stage = async phase => {
    job.phase = phase
    await persist(job)
    changed(job)
  }
  if (!(guided ? job.directionPlan : job.intent)) {
    await stage('intent')
    const image = {type:'image_url', image_url:{url:await imageData(job.photo)}}
    if (/^qwen(?:3\.[5-8]|3-vl)/.test(config.model)) image.max_pixels = 960 * 960
    const {result, call} = await fetchReply(config, 'intent',
      guided ? directionPrompt : specs.intentPrompt, guided ? directionPlanSchema(job.count) : specs.intentSchema,
      [image, {type:'text', text:guided ? '请为这张照片给出 ' + job.count + ' 个有证据的音乐方向。'
        : '请把这张照片转换成音乐意图 JSON。'}], job, changed,
      {imageBytes:job.photo.size, imageMaxPixels:image.max_pixels},
      {schemaName:guided ? 'photo_direction_plan' : undefined, persist})
    const validationStarted = performance.now()
    try {
      if (guided) {
        validatePlan(result, job.count)
        job.directionPlan = result
      } else {
        validateIntent(result)
        job.intent = result
      }
      call.outcome = 'accepted'
    } catch (error) {
      call.outcome = 'rejected'
      call.errorCode = 'validation_rejected'
      call.validationError = error.message
      throw error
    } finally {
      call.validationMs = duration(validationStarted)
      await persist(job)
    }
  }

  if (!job.score) {
    const {catalog} = specs
    const timbreCatalog = {
      catalogVersion:catalog.catalogVersion,
      pitched:catalog.timbres.filter(timbre => timbre.kind === 'pitched').map(({id, name}) => [id, name]),
      percussion:catalog.timbres.filter(timbre => timbre.kind === 'percussion')
        .map(({id, name, drumMidiRanges}) => [id, name, drumMidiRanges])
    }
    const prompt = (guided ? guidedScorePrompt(specs.scorePrompt) : specs.scorePrompt) +
      '\n本次 API 使用紧凑事件格式。events 中的每个音符都是四个整数的数组 [startTick, durationTicks, midi, velocity]，按此顺序输出。timbreId 必须逐字采用 timbreCatalog 中的 ID，例如目录存在 gm-73 时可用它，不要用乐器名称拼出 ID。' +
      (job.previousDirections?.length
        ? '\n这是同一张照片的追加轮次。previousDirections 列出近期方案和音色。贴合原音乐意图，探索新的配器组合、织体和节奏，避免重复这些搭配。'
        : '')
    const passes = repair && !guided ? 2 : 1
    for (let pass = 0; pass < passes && !job.score; pass++) {
      const partial = passes === 2 ? job.partial : undefined
      const repair = partial?.issues ?? []
      const kept = [...Array(job.count).keys()].filter(index => !repair.some(issue => issue.index === index))
      const replacing = repair.length > 0 && repair.length < job.count
      const count = replacing ? repair.length : job.count
      const context = {...(guided ? {directionPlan:job.directionPlan} : {photoIntent:job.intent}),
        timbreCatalog, candidateCount:count}
      if (job.previousDirections?.length) context.previousDirections = job.previousDirections
      if (replacing) {
        context.repairIssues = repair.map(({index, message}) => ({
          position:index + 1, message, candidate:partial.score.candidates[index]
        }))
        context.retainedDirections = kept.map(index => partial.score.candidates[index].direction)
      }
      await stage(replacing ? 'repair' : 'arrange')
      const schema = compactSchema(specs.scoreSchema, count)
      const ids = job.directionPlan?.directions.map(direction => direction.id)
      if (guided) attachDirectionIds(schema, ids)
      const {result, call} = await fetchReply(config, replacing ? 'repair' : 'arrange',
        prompt, schema, JSON.stringify(context), job, changed,
        {requestedCandidates:count, repairPositions:replacing ? repair.map(({index}) => index + 1) : []},
        {schemaName:guided ? 'photo_direction_arrangements' : undefined, persist})
      const validationStarted = performance.now()
      try {
        const directionIds = guided ? splitDirectionIds(result, ids) : undefined
        call.trimmedNotes = normalizeModelScore(result, count)
        if (result.catalogVersion !== catalog.catalogVersion) throw new Error('千问返回的音色目录版本不匹配。')
        const full = replacing ? structuredClone(partial.score) : result
        if (replacing) repair.forEach(({index}, position) => { full.candidates[index] = result.candidates[position] })
        const corrections = normalizeTimbreAliases(full,catalog)
        if (corrections.length) call.localTimbreAliases = corrections
        const issues = scoreIssues(full, catalog, job.count, replacing ? kept : [])
        if (issues.length) {
          job.partial = {score:full, issues, directionIds}
          call.outcome = 'rejected'
          call.errorCode = 'validation_rejected'
          call.validationIssues = issues
          if (pass === passes - 1 || issues.length === job.count)
            throw new Error(issues.map(({index, message}) => '第 ' + (index + 1) + ' 套 · ' + message).join('\n'))
        } else {
          job.score = full
          if (guided) job.candidateDirectionIds = directionIds
          job.listening = await makeListening(job.id, full)
          job.partial = undefined
          call.outcome = 'accepted'
        }
      } catch (error) {
        call.outcome = 'rejected'
        call.errorCode = 'validation_rejected'
        call.validationError = error.message
        throw error
      } finally {
        call.validationMs = duration(validationStarted)
        await persist(job)
      }
    }
  }
}
