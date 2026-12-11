import {duration,id,now,validateIntent} from '../../score.js?v=3'
import {midiGptModelId} from './midi-gpt.js'

export const midiModelId = 'slseanwu/MIDI-LLM_Llama-3.2-1B'
export const midiCaptionInstruction = '\n在 midiDescription 中用英文忠实转述上述音乐意图，保留风格、质感、速度倾向、节奏和和声，不额外指定乐器、调性或音符。'

export function withMidiCaption(schema) {
  const annotated = structuredClone(schema)
  annotated.required.push('midiDescription')
  annotated.properties.midiDescription = {type:'string',minLength:1,maxLength:1200}
  return annotated
}

export function splitMidiIntent({midiDescription,...intent}) {
  if (typeof midiDescription !== 'string' || !midiDescription.trim() || midiDescription.length > 1200)
    throw new Error('音乐意图缺少供本地出谱使用的英文描述。')
  validateIntent(intent)
  return {intent,midiDescription}
}

export async function requestLocalMidi(record, phase, requestedSlots, persist, changed) {
  const requestedModel = record.configuration.midiModelId
  const useMidiGpt = requestedModel === midiGptModelId
  const provider = useMidiGpt ? 'local-midi-gpt' : 'local-midi-llm'
  const endpoint = useMidiGpt ? '/api/midi-gpt/generate' : '/api/midi-llm/generate'
  const input = useMidiGpt ? {plans:requestedSlots.map(slot=>record.midiGptPlans.find(plan=>plan.slot===slot))}
    : {photoIntent:record.intention,description:record.midiDescription,count:requestedSlots.length}
  const call = {id:id(),provider,endpoint,requestedModel,
    attempt:record.attempt,experimentRole:'rules',phase,requestedSlots,inputSha256:record.intentHash,
    requestSnapshot:input,requestAt:now(),outcome:'pending'}
  record.calls.push(call)
  await persist(record)
  changed(record.phase)
  const start = performance.now()
  call.fetchStartedAt = now()
  try {
    const response = await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
      signal:AbortSignal.timeout(900000),body:JSON.stringify(input),credentials:'omit'})
    call.headersAt = now()
    call.headersMs = duration(start)
    call.httpStatus = response.status
    const raw = await response.text()
    call.rawResponse = raw
    call.responseComplete = true
    call.responseEndedAt = now()
    call.upstreamMs = duration(start)
    const result = JSON.parse(raw)
    if (!response.ok) throw new Error(result.error || '本地出谱服务错误。')
    call.inference = result.diagnostics
    call.returnedModel = result.diagnostics?.model
    return {result,call}
  } catch (error) {
    call.outcome = 'failed'
    call.errorCode = error.name === 'TimeoutError' ? 'timeout' : 'local_midi_generation_failed'
    call.error = error.message
    throw error
  } finally {
    call.requestEndedAt = now()
    call.requestMs = duration(start)
    await persist(record)
  }
}
