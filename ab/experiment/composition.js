import {hash,hashPattern,photoLimit,validateIntent,validatePhoto} from '../../score.js?v=2'
import {openZip} from '../../zip.js'
import {modelIdPattern} from '../../model-field.js?v=2'
import {sceneRelationshipVersion} from './scene-relationship.js'

export const compositionV5 = 'intent-arrangement-v5'
export const compositionRuleVersion = 'intent-arrangement-v6'
export const minimalComparisonVersion = 'intent-arrangement-v7'
export const oneLineComparisonVersion = 'intent-arrangement-v8'
export const fullMixComparisonVersion = 'intent-arrangement-v9'
export const blindFullMixVersion = 'intent-arrangement-v10'
export const namedNoteComparisonVersion = 'intent-arrangement-v11'
export const appInstrumentComparisonVersion = 'intent-arrangement-v12'
export const fourBarInstrumentVersion = 'intent-arrangement-v13'
export const nativeBackingVersion = 'intent-arrangement-v14'
export const freeArrangementVersion = 'intent-arrangement-v15'
export const qualityVersion = 'intent-arrangement-v16'
export const midiModelVersion = 'intent-arrangement-v17'
export const midiGptVersion = 'intent-arrangement-v18'
export const harmonyVersion = 'intent-arrangement-v19'
export const isLocalMidiVersion = version => [midiModelVersion,midiGptVersion].includes(version)
export const hasMotifCheck = version => [compositionRuleVersion,minimalComparisonVersion,oneLineComparisonVersion,
  fullMixComparisonVersion,blindFullMixVersion,namedNoteComparisonVersion,appInstrumentComparisonVersion,fourBarInstrumentVersion].includes(version)
export const usesForegroundTracks = version => version === compositionV5 || hasMotifCheck(version)
export const onlyFullMix = version => isLocalMidiVersion(version) ||
  [blindFullMixVersion,namedNoteComparisonVersion,appInstrumentComparisonVersion,fourBarInstrumentVersion,nativeBackingVersion,freeArrangementVersion,qualityVersion,harmonyVersion,sceneRelationshipVersion].includes(version)
export const hasForegroundPreview = (version,role) => usesForegroundTracks(version) && !onlyFullMix(version) &&
  (version !== fullMixComparisonVersion || role !== 'current')

export const oneLineScorePrompt = '根据 photoIntent 生成 candidateCount 套编配，只返回符合 Schema 的 JSON。'
export const fullMixScorePrompt = '根据 photoIntent 生成 candidateCount 套完整编配，只返回符合 Schema 的 JSON。'

export const harmonyPrompt = `
每套先写出一个能辨认的主乐句，再为它配和弦和低音。主乐句可以由旋律、低音动机或节奏性和弦承担，按画面决定。
1. 给主乐句找支点。重点检查重拍、长音和句尾，让当下的和弦与低音托住这些落点。短经过音可以保留。有意写出的持续张力，要在后续音符里听得到它往哪里走。
2. 让低音参与和弦连接。换和弦时优先考虑保留共同音、级进或转位。如果持续低音更贴合画面，可以保留它，并让上方声部承担变化。
3. 按画面决定和声色彩和换和弦的位置。一个和弦可以延续多个小节。需要色彩时，可用七和弦、挂留或借用和弦，让变化服务于乐句。
4. 出谱前按实际 MIDI 检查旋律、和弦与低音同时发声的地方，尤其检查长音跨过和弦变化时的听感。把处理写进音符事件。direction 用一句话说明一处实际听得见的和声或低音变化，最多 160 字。
`

export const freeArrangementPrompt = `
- 从 photoIntent 里选一个具体的画面特征，把它写进能听见的节奏、乐句、音区或织体。说明这处写法对应画面的什么。环境音可作为点缀。
- 四个音色自由选择。先决定听众最先听见哪一个音乐想法，再让另外三轨各起一种作用。用音区、力度或错开的起音分清前后层次。可以轮流发声，按画面需要留白。
- 给核心想法安排一次可听见的回应或变化。逐段检查长音、重拍与当下的和声和低音，写清有意的张力如何解决。四套里改变核心动机或声部互动，让听众光听谱面也能区分各套。
`

export function describeFreeArrangement(schema) {
  const tracks = schema.$defs.candidate.properties.tracks
  tracks.minItems = tracks.maxItems = 4
  tracks.description = '四条都必须有实际演奏，每轨使用不同的目录音色，至少两个不同的起音。角色和配器组合自由。四小节分别有演奏或延音，允许间歇。'
  schema.$defs.track.properties.events.minItems = 2
}

export function checkFreeArrangement(candidate) {
  if (candidate.tracks.length !== 4) throw new Error('每套须包含四条演奏轨。')
  if (new Set(candidate.tracks.map(track => track.timbreId)).size !== 4)
    throw new Error('每条轨须使用不同音色，合计四个乐器。')
  for (const track of candidate.tracks) {
    if (new Set(track.events.map(note => note.startTick)).size < 2)
      throw new Error(track.timbreId + ' 需要至少两次不同时间的起音。')
  }
  const notes = candidate.tracks.flatMap(track => track.events)
  const barTicks = 4*candidate.ticksPerBeat
  const empty = [1,2,3,4].filter(bar => !notes.some(note =>
    Math.min(note.startTick+note.durationTicks,bar*barTicks) -
    Math.max(note.startTick,(bar-1)*barTicks) >= candidate.ticksPerBeat/16))
  if (empty.length) throw new Error('第 '+empty.join('、')+' 小节缺少演奏或延音。允许留白。')
}

const barNames = ['bar1','bar2','bar3','bar4']
const barTicks = 1920

export function describeBarEvents(schema) {
  const {track,event,candidate} = schema.$defs
  const events = {...track.properties.events,minItems:0}
  track.required = track.required.map(field => field === 'events' ? 'bars' : field)
  delete track.properties.events
  track.properties.bars = {type:'object',additionalProperties:false,required:barNames,
    description:'按四个小节分别写本轨音符。该轨在某小节休止时填空数组，延音可以跨小节。',
    properties:Object.fromEntries(barNames.map(name=>[name,events]))}
  event.properties.startTick.maximum = barTicks-1
  event.properties.startTick.description = '相对于当前小节开头的 tick，范围 0–1919，每拍 480 ticks。'
  candidate.properties.barCount.description = '四小节共同组成完整的编配，各小节至少有一轨演奏或延音。'
  candidate.properties.direction.description = '用一句话简述编配，不超过 160 字。'
}

export function expandBarEvents(tracks) {
  return tracks.map(({bars,...track}) => {
    if (!bars || Object.keys(bars).length !== barNames.length || !barNames.every(name=>Array.isArray(bars[name])))
      throw new Error(track.timbreId+' 必须分别回传四小节的音符数组。')
    const events = barNames.flatMap((name,bar)=>bars[name].map(note=>{
      if (!Number.isInteger(note?.startTick) || note.startTick < 0 || note.startTick >= barTicks)
        throw new Error(track.timbreId+' 第 '+(bar+1)+' 小节的起音须在 0–1919 ticks 内。')
      return {...note,startTick:note.startTick+bar*barTicks}
    }))
    return {...track,events}
  })
}

export const minimalScorePrompt = `根据 photoIntent 生成 candidateCount 套编配。只输出符合所给 JSON Schema 的 JSON。

timbreId 从 timbreCatalog 选择，catalogVersion 原样返回。鼓音符使用所选鼓组允许的 MIDI 音高。

每个音符写成 [startTick, durationTicks, midi, velocity]。音符须在 tick 7680 以内结束，同轨同音高不得重叠。

foregroundTracks 填入 1–2 条用于单独试听的主轨索引，从 0 开始。`

export const foregroundPrompt = '\n为主角试听，在每套的 foregroundTracks 填入承载主要音乐想法的 1–2 条轨道索引（从 0 开始）。试听会保留这些轨道的原始音符、力度和时间位置。'

export const compositionPrompt = `
按下面的顺序构思并写出每套谱面：
- 先选一个听过后能辨认的音乐想法。可以是一条旋律动机、一种低音或节奏型，或者前景声音的交替。先想清它从哪里出现，在哪里回应、变化或留下余韵，再写四小节。需要重复时，保留能让人认出来的部分，在一个有意义的位置发展它。让收尾能接回开头。
- 先落实承载这个想法的主角轨道，再加入有明确作用的支撑。决定由谁给落点、维持脉搏或接过答句。其他角色用音区、轻重和时间位置给主角让位。低音、旋律和和声共用支点；长音经过新的低音时检查两者的关系。场景需要时可以用独奏、持续音或短型。
- 候选之间改变主要构思或伴奏的写法。相近的音色可以服务不同的音乐想法。避免用同样的低音与铺底组合托住整组。以实际预设的音区、力度、音符长短和起音表现远近与层次。
逐套复核事件与构思对应。在 direction 里简述主角的想法、支撑的作用和能在谱面中指出的变化位置。
`

export const distinctMotifPrompt = `
横向单独听各套的主角。旋律型方案各自写可辨认的核心动机，改变相对音程的走向与应答落点。同样的音程序列即使移调、改起音、换音色或插入少量经过音，仍视为同一动机。补生成时看 repairIssues，写一条独立的核心动机。同一套内部可以重复和发展原有动机。适合氛围或律动的方案可以用有辨识度的低音、节奏或前景音色互动作为主角。`

export function addForegroundSchema(schema) {
  const candidate = schema.$defs.candidate
  candidate.properties.foregroundTracks = {type:'array', minItems:1, maxItems:2, items:{type:'integer',minimum:0,maximum:5}}
  candidate.required.push('foregroundTracks')
}

export function describeScoreFormat(schema) {
  schema.properties.catalogVersion.description = '沿用 timbreCatalog.catalogVersion。'
  const {foregroundTracks} = schema.$defs.candidate.properties
  if (foregroundTracks) foregroundTracks.description = '主角轨道的索引，从 0 开始。'
  schema.$defs.track.properties.timbreId.description = '从 timbreCatalog 中选择实际 ID。'
  const event = schema.$defs.event
  event.description = '每个音符须在 tick 7680 以内结束。同轨同音高的音符不得重叠。'
  const fields = ['绝对起音 tick','时长 ticks','MIDI 音高，鼓音符须在所选鼓组的允许区间','力度']
  if (event.prefixItems) {
    event.prefixItems.forEach((field,index) => { field.description = fields[index] })
  } else {
    const {startTick,durationTicks,midi,velocity} = event.properties
    startTick.description = '从第一小节开头算的绝对 tick。每拍 480 ticks，四个小节起点分别为 0、1920、3840、5760。'
    durationTicks.description = '持续时长，单位是 tick。480 表示一拍。'
    midi.description = fields[2]
    velocity.description = 'MIDI 力度，范围 1–127。'
    schema.$defs.candidate.properties.barCount.description = '写完四小节，至少一个音符在第一小节结束之后仍发声。可以留白。'
  }
}

export function foregroundTracks(candidate,indices) {
  if (!Array.isArray(indices) || indices.length < 1 || indices.length > 2 ||
    new Set(indices).size !== indices.length ||
    indices.some(index => !Number.isInteger(index) || index < 0 || index >= candidate.tracks.length))
    throw new Error('主角必须指向一至两条不同的实际轨道。')
  return indices
}

export async function readCompositionSetup(file) {
  const zip = await openZip(file)
  const input = JSON.parse(await (await zip.read('study.json',32*1024)).text())
  const mimeType = {'photo.jpg':'image/jpeg','photo.png':'image/png'}[input.photo?.path]
  if (input.format !== 'ringo-composition-pilot' || input.schemaVersion !== 1 || !mimeType ||
    !hashPattern.test(input.photo.sha256)) throw new Error('请选择构思测试配置 ZIP。')
  validateIntent(input.intention)
  const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim().slice(0,100) : '秋日园林'
  const model = typeof input.model === 'string' && modelIdPattern.test(input.model) ? input.model : undefined
  const photo = new File([await zip.read(input.photo.path,photoLimit)],name+(mimeType === 'image/png' ? '.png' : '.jpg'),{type:mimeType})
  await validatePhoto(photo)
  if (await hash(photo) !== input.photo.sha256) throw new Error('测试配置原图的校验值有误。')
  return {photo,name,model,intention:input.intention,sourceCaseId:input.sourceCaseId}
}
