import {compactSchema, fetchReply, imageData, normalizeTimbreAliases} from '../../qwen.js?v=11'
import {getAudio, putAudio, renderJob} from '../../renderer.js?v=10'
import {checkCandidate, duration, hash, id, makeListening, normalizeModelScore, now, renderVersion, validateIntent} from '../../score.js?v=3'
import {attachDirectionIds, directionPlanSchema, directionPrompt, guidedScorePrompt, validatePlan} from '../directions.js'
import {compileRules, fingerprint, namedFamilies, ruleVersion, similarDirections, slots, validateConstraints} from './rules.js'

import {rankCandidates} from './weights.js'
import {allowsArrangementSlot,arrangementPalette} from './arrangement-palette.js'
import {phrasePlanFor} from './phrasing.js'
import {addForegroundSchema,appInstrumentComparisonVersion,blindFullMixVersion,checkFreeArrangement,compositionPrompt,compositionRuleVersion,compositionV5,describeBarEvents,describeFreeArrangement,describeScoreFormat,distinctMotifPrompt,expandBarEvents,
  foregroundPrompt,foregroundTracks,fourBarInstrumentVersion,fullMixComparisonVersion,fullMixScorePrompt,harmonyPrompt,harmonyVersion,hasForegroundPreview,hasMotifCheck,
  freeArrangementPrompt,freeArrangementVersion,minimalComparisonVersion,minimalScorePrompt,namedNoteComparisonVersion,nativeBackingVersion,oneLineComparisonVersion,oneLineScorePrompt,
  isLocalMidiVersion,midiGptVersion,midiModelVersion,onlyFullMix,qualityVersion,usesForegroundTracks} from './composition.js?v=17'
import {sceneRelationshipReadPrompt,sceneRelationshipScorePrompt,sceneRelationshipVersion,splitSceneRelationship,
  withSceneRelationship} from './scene-relationship.js'
import {findSimilarMelody, verifyNewLead} from './melody.js?v=2'
import {directionSchemaFor,splitTrainingRead,trainingContext,trainingDirectionSchema,trainingPlanPrompt,trainingScorePrompt,
  trainingVersion,validateTrainingDirections,withTrainingDirections} from '../../training/plans.js?v=2'
import {clipTrainingTails,renderTrainingSlots,slotsFor} from '../../training/playback.js?v=2'
import {appInstrumentPrompt,checkAppInstruments,limitAppInstrumentSchema,lockInstrumentOptions} from './app-instruments.js?v=3'
import {freezeNativeBacking,nativeInstrumentOptions,nativeTimbreNames} from './native-audio.js'
import {addQualitySchema,evidencePrompt,improveArrangement,qualityPassVersion,qualityPrompt} from './arrangement-quality.js'
import {midiCaptionInstruction,midiModelId,requestLocalMidi,splitMidiIntent,withMidiCaption} from './midi-llm.js'
import {midiGptModelId,midiGptPlanPrompt,midiGptPlanSchema,validateMidiGptPlans} from './midi-gpt.js?v=2'

export const experimentVersion = 'ringo-three-way-1'
export const selectionDesign = 'style-and-weights-v1'
export const selectionExperimentId = 'ringo-style-weight-comparison-1'
export const normalizationVersion = 'case-shared-lufs-1'
export const gainCapDb = 20
export const firstRoles = ['current','guided','rules']
export const roleNames = {current:'现版', guided:'画面证据版', rules:'规则第三版', weighted:'加规则 + 权重', similar:'更多类似这套', alternate:'换一批风格'}
const permutations = [
  ['current','guided','rules'], ['current','rules','guided'], ['guided','current','rules'],
  ['guided','rules','current'], ['rules','current','guided'], ['rules','guided','current']
]
const compactPrompt = '\n本次 API 使用紧凑事件格式。events 中的每个音符都是四个整数的数组 [startTick, durationTicks, midi, velocity]，按此顺序输出。timbreId 必须逐字采用 timbreCatalog 中的 ID，例如目录存在 gm-73 时可用它，不要用乐器名称拼出 ID。'
const boundPrompt = '\narrangementInstructions 从 D1 到 D4 决定风格、速度、角色以及节奏、和声、织体变化。每个请求的 directionId 恰好生成一套。保留音乐指令给出的写法和本次要求，具体和声落点、旋律音高和演奏事件由你完成。建议音色缺失时，从目录里选承担同样职责的音色。'

export function displayOrder(index) {
  return [...permutations[index % permutations.length]]
}

export function newCase(photo, photoSha256, stage, sequence, order, source) {
  const roles = source ? ['similar','alternate'] : firstRoles
  const arrangementOrder = roles.map((_,index) => roles[(index+sequence) % roles.length])
  const blindOrder = source ? (crypto.getRandomValues(new Uint8Array(1))[0] % 2 ? [...roles].reverse() : roles) : [...order]
  return {
    id:id(), experimentId:source?.experimentId ?? experimentVersion, version:experimentVersion,
    mode:source ? 'extension' : 'three', stage, sequence, sourceId:source?.id,
    name:photo.name ?? source?.name, mimeType:photo.type, photoSha256, photo, createdAt:now(),
    arrangementOrder, blindOrder, calls:[], errors:[], inputErrors:{}, attempt:0,
    arms:Object.fromEntries(roles.map(role => [role,{role,id:id(),slots:{},issues:{},passes:[],measurements:{}}])),
    status:'queued'
  }
}

const firstStyleRulePrompt = '\n风格约束。photoIntent.style 有明确值时，每套的节奏和主要配器都应体现该风格。质感、情绪和场景标签用于调整演奏或音色。找不到该风格的预设时，从常见角色和实际目录选合适音色。风格未指定时按整体意图进行编配。'
const arrangementRuleV2 = `
风格约束。以 photoIntent.style 为编配的风格方向，用实际的节奏与主配器把它写出来。把质感、情绪和场景落实在演奏与音色上。风格未指定时，从整体意图选一个一致的音乐方向。
逐套执行以下编配要求，并落实到 MIDI 事件：
- 乐句与律动。写一个可辨的一至两小节动机，在后半段回归一次，变化句尾或重音。起音密度按意图控制。无鼓编配可由拨弦、低音、呼吸与留白形成脉搏。
- 和声与声部。先想清每小节的和声支点，让低音、铺底和旋律共用同一走向。换和弦时检查上一个长音与新低音的叠置。重拍上跨轨持续的半音摩擦要有可听见的解决，保留短暂经过音和服务于风格的张力。
- 配器层次。选一个主导声部，让伴奏用音区、力度、起音或留白给它让位。环境音和长音层有明确职责。独奏时用不同音区或演奏法区分前景和支撑。
- 候选差异。首选的四套分别突出律动、配器色彩、乐句发展和留白。每套至少在实际音色组合、节奏组织、声部结构中有一处能听见的区别。生成更多时沿着这四个方向继续变奏。补生成时参照已保留候选，覆盖其中较弱的方向。
每套在 direction 里用一句话写清最能听见的区别。检查后仍按原 JSON 结构输出。
`
const arrangementRuleV3 = `
风格约束。以 photoIntent.style 为方向。先选一条听起来贴图的主奏或节奏骨架，再为它安排支撑和点缀。音色的实际听感优先于乐器文字描述。
- 配器。提供 timbrePalette 时，每连续四套里至少三套要有一条 anchors 中的音色轨承担主奏、和声骨架或有辨识度的低音动机，四小节内有效发声至少 timbrePalette.minimumAnchorTicks ticks。可以保留一套符合图片意图的自由配器。support 是可选支撑，其他角色可使用完整音色目录。优先选能融入主声部的支撑音色，尤其留意反拍回应和高频点缀的起音。补生成时，新候选遵守 repairIssues 的配器要求。
- 写完整的乐句。先写清楚一个动机和重拍骨架，根据照片决定回应、发展和留白。低音、旋律与铺底按同一个和声走向；声部在换和弦时互相让位。音区、力度和留白服务于这套配器。
- 四套都应独立成立。在同一风格内，用互补的主配器、律动或声部关系形成可听的区别。先推荐贴合照片且完整的版本。空间或音色实验适合意图本身支持探索时使用。
逐套检查实际音符、音色与声部职责。在 direction 简述这一套听起来最明显的区别，再按原 JSON 结构返回。
`
const paletteRuleVersion = 'intent-arrangement-v3'
export const phrasingRuleVersion = 'intent-arrangement-v4'
export const arrangementRuleVersion = phrasingRuleVersion
const arrangementRuleV4 = arrangementRuleV3 + `
按 phrasePlan 的顺序，为每套落实指定的乐句走向。优先写主旋律。如果这套适合做无主旋律的氛围或律动，改写画面里最容易听见的拨弦、低音动机或其他前景声部。在 role 写清主奏、主旋律或低音动机，便于检查实际谱面。
- 四小节里先让动机站住，再用时值、起音间距、休止或落点变化做出回应。避免整个前景声部只按等间隔重复两拍和四拍的长音。可以用半拍或一拍的短音接一到两拍的长音，让同一个动机有说话般的重轻与停顿。
- 根据照片的疏密和 groove 取舍。意图安静时，用少量短音和明确的长音、休止做出句法；意图活跃时，用短型和变化的重音发展动机。伴奏可以稳住拍点。弱位起音或反拍适合照片支持的律动时使用，轻重与主声部协调。
- 横向核对四套。它们要能靠实际的入句、节奏间距或收尾听出区别，候选间同时保留各自适合的音色。把变化写进前景声部的 events。检查长音结束位置和同音高重叠，并在 direction 简述真实听得到的变化。
`
const rulePrompts = {
  'intent-style-v1':firstStyleRulePrompt,
  'intent-arrangement-v2':arrangementRuleV2,
  [paletteRuleVersion]:arrangementRuleV3,
  [phrasingRuleVersion]:arrangementRuleV4,
  [compositionV5]:compositionPrompt,
  [compositionRuleVersion]:compositionPrompt+distinctMotifPrompt,
  [minimalComparisonVersion]:compositionPrompt+distinctMotifPrompt,
  [oneLineComparisonVersion]:compositionPrompt+distinctMotifPrompt,
  [fullMixComparisonVersion]:compositionPrompt+distinctMotifPrompt,
  [blindFullMixVersion]:compositionPrompt+distinctMotifPrompt,
  [namedNoteComparisonVersion]:compositionPrompt+distinctMotifPrompt,
  [appInstrumentComparisonVersion]:compositionPrompt+distinctMotifPrompt,
  [fourBarInstrumentVersion]:compositionPrompt+distinctMotifPrompt,
  [freeArrangementVersion]:freeArrangementPrompt,
  [qualityVersion]:qualityPrompt,
  [harmonyVersion]:harmonyPrompt,
  [sceneRelationshipVersion]:sceneRelationshipScorePrompt
}

export function selectionRuleLabel(version) {
  return {
    'intent-style-v1':'风格规则 V1',
    'intent-arrangement-v2':'编配规则 V2',
    [paletteRuleVersion]:'配器规则 V3',
    [phrasingRuleVersion]:'乐句规则 V4',
    [compositionV5]:'构思规则 V5',
    [compositionRuleVersion]:'构思规则 V6 · 主旋律查重',
    [minimalComparisonVersion]:'极简直出对照（构思规则 V6）',
    [oneLineComparisonVersion]:'一句话直出对照（构思规则 V6）',
    [fullMixComparisonVersion]:'完整编配直出对照（构思规则 V6）',
    [blindFullMixVersion]:'完整编配盲听（一句话直出与构思规则 V6）',
    [namedNoteComparisonVersion]:'四小节完整编配盲听（一句话直出与构思规则 V6）',
    [appInstrumentComparisonVersion]:'四乐器盲听（一句话直出与构思规则 V6）',
    [fourBarInstrumentVersion]:'四小节四乐器盲听（一句话直出与构思规则 V6）',
    [nativeBackingVersion]:'主 App 音色盲听',
    [freeArrangementVersion]:'自由配器四轨盲听',
    [qualityVersion]:'通用编配优化盲听',
    [midiModelVersion]:'MIDI-LLM 盲听',
    [midiGptVersion]:'MIDI-GPT 盲听',
    [harmonyVersion]:'和声与低音盲听',
    [sceneRelationshipVersion]:'画面关系编配盲听'
  }[version] ?? '加规则'
}

const recommendationPrompt = '\n按整体贴图与音乐完整度排序，最推荐的候选排在前面。'

export function newSelectionCase(photo, photoSha256, sequence, weightsProfile = null) {
  const random = crypto.getRandomValues(new Uint8Array(1))[0]
  const generative = sequence % 2 ? ['rules','current'] : ['current','rules']
  const order = weightsProfile ? displayOrder(random).map(role => role === 'guided' ? 'weighted' : role)
    : random % 2 ? ['rules','current'] : ['current','rules']
  const record = newCase(photo,photoSha256,'single',sequence,order)
  const requestedSlots = Array.from({length:weightsProfile ? 8 : 4},(_,index) => 'D'+(index+1))
  delete record.arms.guided
  for (const role of generative) record.arms[role].requestedSlots = [...requestedSlots]
  if (weightsProfile)
    record.arms.weighted = {role:'weighted',id:id(),slots:{},issues:{},passes:[],measurements:{}}
  return Object.assign(record,{
    design:selectionDesign,
    experimentId:selectionExperimentId,
    mode:weightsProfile ? 'three' : 'two',
    weightsProfile:weightsProfile ? structuredClone(weightsProfile) : null,
    arrangementOrder:generative
  })
}

export function displayedRoleName(record, role) {
  if (record.design === selectionDesign) {
    if (record.configuration?.styleRuleVersion === midiModelVersion)
      return role === 'current' ? '千问直出' : 'MIDI-LLM'
    if (record.configuration?.styleRuleVersion === midiGptVersion)
      return role === 'current' ? '千问直出' : 'MIDI-GPT'
    if (record.configuration?.styleRuleVersion === qualityVersion)
      return role === 'current' ? '一句话直出' : '通用编配优化'
    if (record.configuration?.styleRuleVersion === harmonyVersion)
      return role === 'current' ? '一句话直出' : '和声与低音约束'
    if (record.configuration?.styleRuleVersion === sceneRelationshipVersion)
      return role === 'current' ? '一句话直出' : '画面关系编配'
    if (record.configuration?.styleRuleVersion === nativeBackingVersion)
      return role === 'current' ? '千问直写四轨' : 'App 伴奏 + 千问旋律'
    if (role === 'current') {
      if ([oneLineComparisonVersion,fullMixComparisonVersion].includes(record.configuration?.styleRuleVersion) ||
          onlyFullMix(record.configuration?.styleRuleVersion))
        return '一句话直出'
      return record.configuration?.directScorePrompt ? '极简直出' : '千问直出'
    }
    if (role === 'rules') return '加规则'
  }
  return roleNames[role]
}

export async function lockConfiguration(record, config, constraints, specs) {
  validateConstraints(constraints, specs.catalog)
  const styleRuleVersion = record.configuration?.styleRuleVersion ??
    (record.stage === 'scene-relationship' ? sceneRelationshipVersion :
      record.stage === 'harmony' ? harmonyVersion :
      record.stage === 'midi-gpt' ? midiGptVersion :
      record.stage === 'midi-model' ? midiModelVersion :
      record.stage === 'quality' ? qualityVersion :
      record.stage === 'free-arrangement' ? freeArrangementVersion :
      record.stage === 'native-backing' ? nativeBackingVersion :
      record.stage === 'composition' ? fourBarInstrumentVersion : arrangementRuleVersion)
  const nativeBacking = styleRuleVersion === nativeBackingVersion
    ? record.configuration?.nativeBacking ?? await freezeNativeBacking(record.intention)
    : null
  const directScorePrompt = {
    [minimalComparisonVersion]:minimalScorePrompt,[oneLineComparisonVersion]:oneLineScorePrompt,
    [fullMixComparisonVersion]:fullMixScorePrompt,[blindFullMixVersion]:fullMixScorePrompt,
    [namedNoteComparisonVersion]:fullMixScorePrompt,[appInstrumentComparisonVersion]:fullMixScorePrompt,
    [fourBarInstrumentVersion]:fullMixScorePrompt,[nativeBackingVersion]:fullMixScorePrompt,
    [freeArrangementVersion]:fullMixScorePrompt,[qualityVersion]:fullMixScorePrompt,[midiModelVersion]:fullMixScorePrompt,
    [midiGptVersion]:fullMixScorePrompt,[harmonyVersion]:fullMixScorePrompt,[sceneRelationshipVersion]:fullMixScorePrompt
  }[styleRuleVersion]
  const frozen = {
    endpoint:config.endpoint, model:config.model, constraints, count:4, barCount:4, refillBudget:1,
    catalogVersion:specs.catalog.catalogVersion, soundfontSha256:nativeBacking ? null : specs.catalog.soundfontSha256,
    ruleVersion, renderVersion, gainCapDb, normalizationVersion, intentPrompt:specs.intentPrompt,
    scorePrompt:specs.scorePrompt, directionPrompt, guidedPrompt:guidedScorePrompt(specs.scorePrompt),
    boundPrompt, compactPrompt, intentSchema:specs.intentSchema, scoreSchema:specs.scoreSchema,
    ...(record.design === selectionDesign ? {
      styleRuleVersion,styleRulePrompt:rulePrompts[styleRuleVersion],
      recommendationPrompt,
      poolSize:record.weightsProfile ? 8 : 4,weightHash:record.weightsProfile?.sha256 ?? null,
      ...(usesForegroundTracks(styleRuleVersion) && {foregroundPrompt}),
      ...(directScorePrompt && {directScorePrompt}),
      ...(styleRuleVersion === midiModelVersion && {midiModelId,midiCaptionInstruction}),
      ...(styleRuleVersion === midiGptVersion && {midiModelId:midiGptModelId,midiGptPlanPrompt}),
      ...(styleRuleVersion === qualityVersion && {qualityPassVersion,evidencePrompt,evidenceSchema:directionPlanSchema(2)}),
      ...(styleRuleVersion === sceneRelationshipVersion && {
        sceneRelationshipReadPrompt,sceneRelationshipSchema:withSceneRelationship(specs.intentSchema)
      }),
      ...(record.training && {
        trainingVersion,trainingScorePrompt,
        ...(slotsFor(record).length === 2 ? {
          trainingPlanPrompt:trainingPlanPrompt.replace('四个实际可写谱的方向','两个实际可写谱的方向').replace('D1 到 D4','D1 到 D2'),
          trainingDirectionSchema:directionSchemaFor(slotsFor(record))
        } : {trainingPlanPrompt,trainingDirectionSchema})
      }),
      ...(nativeBacking && {nativeBacking,appInstrumentOptions:nativeInstrumentOptions,
        nativeMelodyPrompt:'根据 photoIntent 和 backing 为现有伴奏写 candidateCount 条四小节主旋律，只返回符合 Schema 的 JSON。'}),
      ...([appInstrumentComparisonVersion,fourBarInstrumentVersion].includes(styleRuleVersion) && {
        appInstrumentOptions:lockInstrumentOptions(specs.catalog), appInstrumentPrompt
      })
    } : {})
  }
  if (record.configuration) {
    const previous = record.configuration
    const canCorrectEndpoint = !record.intention && record.calls.length > 0 &&
      record.calls.every(call => call.httpStatus === 403)
    const expected = canCorrectEndpoint ? {...previous,endpoint:frozen.endpoint} : previous
    if (JSON.stringify(expected) !== JSON.stringify(frozen))
      throw new Error('这个案例已锁定模型、入口、约束及资源版本。请恢复原配置再继续。')
  }
  record.configuration = frozen
}

export async function prepareExtension(record, source, specs) {
  if (source.status !== 'ready' || !source.intention || !source.arms.rules.slots.D2)
    throw new Error('参照图需要有完整的正式三版结果。')
  const arm = source.arms.rules
  const index = arm.job.listening.findIndex(item => item.arrangementIndex === 1)
  const audio = await getAudio(arm.job, gainCapDb, source.targetLufs)
  if (!audio?.[index]) throw new Error('参照音频不在当前浏览器缓存中。')
  const {audio:clip, audioSha256} = audio[index]
  const reference = {candidate:arm.slots.D2, instruction:arm.instructions[1], audio:clip, audioSha256,
    candidateId:audio[index].id, targetLufs:source.targetLufs}
  const shown = Object.values(source.arms).flatMap(group => Object.values(group.slots).flatMap(candidate =>
    [...namedFamilies(candidate.title), ...namedFamilies(candidate.direction)]))
  const families = new Set([...arm.instructions.map(item => item.family), ...shown])
  record.intention = source.intention
  record.intentHash = source.intentHash
  record.reference = reference
  record.arms.similar.instructions = similarDirections(reference, specs.catalog)
  record.arms.alternate.instructions = compileRules(record.intention, specs.catalog, source.configuration.constraints, {
    families:[...families], grooves:arm.instructions.map(item => item.family + '/' + (
      {匀速:'持续拍点',切分:'单声部切分',摇摆:'轻摆脉搏',留白:'疏起音'}[item.tags.motion?.tag] ?? ''))
  })
  record.previousFingerprints = Object.values(source.arms).flatMap(group => Object.values(group.slots).map(fingerprint))
}

const services = {fetchReply, renderJob, putAudio,requestLocalMidi}
const makeScore = (catalogVersion, candidates) => ({schemaVersion:1,catalogVersion,candidates})
const ended = error => typeof error === 'string' ? error : error?.message ?? '未知错误'

function catalogInput(catalog, options, names) {
  const ids = options && new Set(Object.values(options).flatMap(Object.keys))
  const timbres = ids ? catalog.timbres.filter(timbre => ids.has(timbre.id)) : catalog.timbres
  return {
    catalogVersion:catalog.catalogVersion,
    pitched:timbres.filter(item => item.kind === 'pitched').map(({id,name}) => [id,names?.[id] ?? name]),
    percussion:timbres.filter(item => item.kind === 'percussion')
      .map(({id,name,drumMidiRanges}) => [id,names?.[id] ?? name,drumMidiRanges])
  }
}

function acceptCandidates(raw, arm, requested, catalog, constraints, excluded, palette, {checkMelodies,namedNotes,appInstrumentOptions,fourBars,nativeBacking,freeArrangement,barEvents,training}) {
  if (!Array.isArray(raw?.candidates) || raw.schemaVersion !== 1 || raw.catalogVersion !== catalog.catalogVersion)
    throw new Error('编配 JSON 或音色目录版本无效。')
  const candidates = raw.candidates.map((candidate,index) => ({
    slot:!arm.instructions ? requested[index] : candidate?.directionId, candidate
  }))
  const existing = new Set([...excluded,...Object.values(arm.slots).map(fingerprint)])
  const accepted = []
  const aliases = []
  const shortenedDirections = []
  const clippedNotes = []
  for (const slot of requested) {
    try {
      const matches = candidates.filter(entry => entry.slot === slot)
      if (matches.length !== 1) throw new Error('缺少唯一的槽位回包。')
      if (matches[0].candidate === null && raw.diagnostics?.model === midiGptModelId) {
        const failure = raw.diagnostics.attempts?.findLast(attempt => attempt.slot === slot && attempt.error)
        throw new Error('MIDI-GPT '+slot+' 未交出有效谱面。'+(failure?.error ?? ''))
      }
      const candidate = {...matches[0].candidate}
      if (barEvents && Array.isArray(candidate.tracks)) {
        candidate.tracks = expandBarEvents(candidate.tracks)
        if (typeof candidate.direction === 'string') {
          const characters = Array.from(candidate.direction)
          if (characters.length > 160) {
            candidate.direction = characters.slice(0,159).join('')+'…'
            shortenedDirections.push({slot,originalLength:characters.length})
          }
        }
      }
      const leadIndex = candidate.leadTrackIndex
      if (arm.leadTracks) {
        if (leadIndex !== null && (!Number.isInteger(leadIndex) || leadIndex < 0 || leadIndex >= 4))
          throw new Error('需提供有效的主声部索引，或明确填 null。')
        delete candidate.leadTrackIndex
      }
      if (nativeBacking) {
        if (candidate.bpm !== nativeBacking.bpm) throw new Error('编配须使用两组共享的 BPM。')
        if (arm.role === 'rules') {
          if (candidate.tracks?.length !== 1 || candidate.tracks[0]?.role !== 'melody')
            throw new Error('只需要回传一条 melody 旋律轨。')
          candidate.tracks = [...structuredClone(nativeBacking.tracks),...candidate.tracks]
        }
      }
      const focus = candidate.foregroundTracks
      delete candidate.directionId
      if (arm.foregrounds) delete candidate.foregroundTracks
      const score = makeScore(raw.catalogVersion,[candidate])
      if (training) clippedNotes.push(...clipTrainingTails(candidate,slot))
      normalizeModelScore(score,1,{trim:false,allowCompact:!namedNotes})
      aliases.push(...normalizeTimbreAliases(score,catalog).map(item => ({slot,from:item.from,to:item.to})))
      checkCandidate(candidate,catalog)
      if (freeArrangement) checkFreeArrangement(candidate)
      if (appInstrumentOptions) checkAppInstruments(candidate,appInstrumentOptions,fourBars)
      if (namedNotes && !candidate.tracks.some(track => track.events.some(note =>
        note.startTick + note.durationTicks > 4*candidate.ticksPerBeat)))
        throw new Error('所有音符都在第一小节内结束。请在后续小节写入发声事件或延音，起音与时长以 tick 表示，每拍 480 ticks。')
      if (arm.foregrounds) foregroundTracks(candidate,focus)
      if (!allowsArrangementSlot(candidate,palette,arm,slot))
        throw new Error('请将 '+palette.anchors.join('、')+' 中的一种作为主奏、和声骨架或低音动机，累计发声至少两拍。该组四套的自由配器名额已用。')
      if (constraints.bpm != null && candidate.bpm !== constraints.bpm) throw new Error('编配没有使用指定 BPM。')
      if (constraints.timbreId && !candidate.tracks.some(track => track.timbreId === constraints.timbreId))
        throw new Error('编配缺少必用音色。')
      if (arm.instructions && arm.role !== 'guided' && arm.instructions.find(item => item.id === slot)?.bpm != null &&
        candidate.bpm !== arm.instructions.find(item => item.id === slot).bpm)
        throw new Error('编配没有使用规则槽位指定的 BPM。')
      const key = fingerprint(candidate)
      if (existing.has(key)) throw new Error('节奏、音长及音高事件与已有编配重复。')
      if (checkMelodies) {
        const repeat = findSimilarMelody(candidate,focus,arm,catalog)
        if (repeat) throw new Error(`主旋律动机与已保留的 ${repeat.slot} 过于相似。该动机的相对音程（半音）为 ${repeat.intervals.join('、')}。请写独立的新动机。`)
      }
      if (training?.action === 'similar') verifyNewLead(candidate,focus[0],[
        training.reference,...Object.entries(arm.slots).map(([slot,candidate])=>({
          candidate,leadIndex:arm.foregrounds[slot][0]
        }))
      ],catalog)
      existing.add(key)
      arm.slots[slot] = candidate
      if (arm.leadTracks) arm.leadTracks[slot] = leadIndex
      if (arm.foregrounds) arm.foregrounds[slot] = focus
      delete arm.issues[slot]
      accepted.push(slot)
    } catch (error) { arm.issues[slot] = ended(error) }
  }
  return {accepted, aliases, shortenedDirections, clippedNotes}
}

export function acceptArchivedDirect(record,score,catalog) {
  const arm = record.arms.current
  const raw = structuredClone(score)
  const received = acceptCandidates(raw,arm,arm.requestedSlots,catalog,record.configuration.constraints,[],null,{
    namedNotes:true,freeArrangement:true
  })
  if (received.accepted.length !== 4) throw new Error('历史直出谱未通过四轨四小节检查。')
  arm.archivedDirectCount = received.accepted.length
}

export function savedGmAliasCalls(record) {
  if (record.configuration?.styleRuleVersion !== midiGptVersion) return []
  const arm = record.arms.current
  return record.calls.toReversed().flatMap(call => {
    if (call.experimentRole !== 'current' || !call.rawResponse || !call.responseComplete || !call.requestedSlots) return []
    const pending = call.requestedSlots.filter(slot => !arm.slots[slot] && !call.gmAliasRecovery?.slots.includes(slot) &&
      /^gm-\d{1,3} 不在音色目录中。$/.test(arm.issues[slot]) && call.validationIssues?.[slot] === arm.issues[slot])
    return pending.length ? [{call,pending}] : []
  })
}

export function savedMidiGptPlanCall(record) {
  return record.calls.findLast(call => call.phase === 'plan' && call.input === 'midiGptPlans' &&
    call.responseComplete && call.validationError === '每套须有四个不同的演奏乐器。' &&
    call.rawResponse && !call.planRecovery)
}

function recoverMidiGptPlans(record,catalog) {
  const call = savedMidiGptPlanCall(record)
  if (!call) return
  call.planRecovery = {attempt:record.attempt}
  try {
    const {choices} = JSON.parse(call.rawResponse)
    const result = JSON.parse(choices[0].message.content)
    record.midiGptPlans = validateMidiGptPlans(result,record.arms.rules.requestedSlots,catalog)
    call.planRecovery.recoveredSlots = record.midiGptPlans.map(plan=>plan.slot)
    delete record.inputErrors.midiGptPlans
  } catch (error) {
    call.planRecovery.error = ended(error)
    record.inputErrors.midiGptPlans = call.planRecovery.error
  }
}

function recoverSavedGmAliases(record,arm,catalog,excluded) {
  for (const {call,pending} of savedGmAliasCalls(record)) {
    const missing = pending.filter(slot => !arm.slots[slot])
    if (!missing.length) continue
    const recovery = {attempt:record.attempt,slots:missing}
    call.gmAliasRecovery = recovery
    try {
      const {choices} = JSON.parse(call.rawResponse)
      const raw = JSON.parse(choices[0].message.content)
      const candidates = missing.map(slot=>raw.candidates[call.requestedSlots.indexOf(slot)])
      const received = acceptCandidates({...raw,candidates},arm,missing,catalog,record.configuration.constraints,excluded,null,
        {namedNotes:true,freeArrangement:true,barEvents:true})
      Object.assign(recovery,received,{issues:Object.fromEntries(missing.filter(slot=>arm.issues[slot]).map(slot=>[slot,arm.issues[slot]]))})
    } catch (error) { recovery.error = ended(error) }
  }
}

async function makeJob(arm, record, candidates) {
  const score = makeScore(record.configuration.catalogVersion,candidates)
  return {id:arm.id,score,listening:await makeListening(arm.id,score),attempt:record.attempt,renderVersion,
    ...(record.configuration.nativeBacking && {nativeBanks:record.configuration.appInstrumentOptions})}
}

function makeForegroundJob(arm,record,slots) {
  const candidates = slots.map(slot => ({...arm.slots[slot],
    tracks:arm.foregrounds[slot].map(index => arm.slots[slot].tracks[index])}))
  return makeJob({id:arm.id+'-foreground'},record,candidates)
}

const validMeasurement = result => result && !result.error && Number.isFinite(result.loudness) && Number.isFinite(result.peak)

async function measureAccepted(arm, record, render, update, wanted, catalog) {
  if (!wanted.length) return
  const measure = job => render(job,update,record.id,{measureOnly:true,maxGainDb:gainCapDb})
  if (arm.leadTracks) {
    for (const slot of wanted) {
      arm.quality ??= {}
      if (arm.quality[slot]) continue
      try {
        const revised = await improveArrangement(arm.slots[slot],arm.leadTracks[slot],catalog,async candidates => {
          const job = await makeJob(arm,record,candidates)
          const readings = await measure(job)
          return candidates.map((_,index) => readings.find(reading =>
            reading.id === job.listening.find(entry => entry.arrangementIndex === index).id))
        })
        const duplicate = Object.entries(arm.slots).some(([other,score]) =>
          other !== slot && fingerprint(score) === fingerprint(revised.candidate))
        arm.quality[slot] = {...revised.diagnostic,applied:!duplicate && revised.candidate !== arm.slots[slot],
          ...(duplicate && {discarded:'duplicate'})}
        if (!duplicate) arm.slots[slot] = revised.candidate
      } catch (error) { arm.quality[slot] = {error:ended(error),applied:false} }
    }
  }
  const job = await makeJob(arm,record,wanted.map(slot => arm.slots[slot]))
  const measurements = await measure(job)
  const focusJob = hasForegroundPreview(record.configuration.styleRuleVersion,arm.role) && await makeForegroundJob(arm,record,wanted)
  const focusMeasurements = focusJob ? await measure(focusJob) : []
  for (const entry of job.listening) {
    const slot = wanted[entry.arrangementIndex]
    const result = measurements.find(item => item.id === entry.id)
    const focusId = focusJob && focusJob.listening.find(item => item.arrangementIndex === entry.arrangementIndex).id
    const focus = focusMeasurements.find(item => item.id === focusId)
    if (validMeasurement(result) && (!focusJob || validMeasurement(focus))) {
      arm.measurements[slot] = result
      if (focusJob) (arm.foregroundMeasurements ??= {})[slot] = focus
    } else {
      arm.issues[slot] = result?.error ?? focus?.error ?? '缺少可用的响度测量。'
      delete arm.slots[slot]
      if (arm.quality) delete arm.quality[slot]
    }
  }
}

function chooseTarget(measurements) {
  return Math.min(-18,...measurements.map(measurement => measurement.loudness - 2 - measurement.peak))
}

const renderMetadata = ({id,audioSha256,render,sourceCandidateId}) =>
  ({id,audioSha256,render,...(sourceCandidateId ? {sourceCandidateId} : {})})

async function cacheSelection(record, arm, indices, sourceEntries, sourceAudio, saveAudio) {
  const selected = indices.map(index => sourceEntries[index])
  arm.job ??= await makeJob(arm,record,selected.map(entry => entry.candidate))
  const byId = new Map(sourceAudio.map(clip => [clip.id,clip]))
  const clips = arm.job.listening.map(item => {
    const sourceCandidateId = selected[item.arrangementIndex].id
    const clip = byId.get(sourceCandidateId)
    if (!clip) throw new Error('候选池音频缺失。')
    return {...clip,id:item.id,sourceCandidateId}
  })
  await saveAudio(arm.job,gainCapDb,clips,record.targetLufs)
  arm.audio = clips.map(renderMetadata)
}

async function renderWeightedComparison(record, catalog, render, saveAudio, report, update) {
  const {current,rules,weighted} = record.arms
  if (!current.poolJob || !rules.poolJob) return false
  record.targetLufs = chooseTarget([current,rules].flatMap(arm => Object.values(arm.measurements)))
  for (const arm of [current,rules]) {
    record.phase = displayedRoleName(record,arm.role) + ' · 共同响度 MP3'
    await report()
    const audio = await render(arm.poolJob,update,record.id,{targetLufs:record.targetLufs,maxGainDb:gainCapDb})
    if (audio.length !== arm.requestedSlots.length) throw new Error('候选池 MP3 数量不完整。')
    arm.poolAudio = audio.map(renderMetadata)
    const source = arm.poolJob.score.candidates.map((candidate,index) => ({
      candidate,id:arm.poolJob.listening.find(item => item.arrangementIndex === index).id
    }))
    const recommended = source.slice(0,record.configuration.count).map((_,index) => index)
    await cacheSelection(record,arm,recommended,source,audio,saveAudio)
    if (arm === rules) {
      const ranked = rankCandidates(arm.poolJob.score.candidates,record.intention,catalog,record.weightsProfile)
      const selected = ranked.slice(0,record.configuration.count).map(item => item.index)
      const sourceSlots = selected.map(index => arm.requestedSlots[index])
      record.selection = {
        ranked:ranked.map(item => ({...item,sourceSlot:arm.requestedSlots[item.index],sourceCandidateId:source[item.index].id})),
        sourceSlots,
        identical:selected.every(index => recommended.includes(index))
      }
      weighted.intentHash = arm.intentHash
      weighted.slots = Object.fromEntries(sourceSlots.map(slot => [slot,arm.slots[slot]]))
      weighted.measurements = Object.fromEntries(sourceSlots.map(slot => [slot,arm.measurements[slot]]))
      await cacheSelection(record,weighted,selected,source,audio,saveAudio)
    }
    await report()
  }
  return true
}

export function interruptIncompleteCalls(record) {
  for (const call of record.calls.filter(call => ['pending','received'].includes(call.outcome))) {
    call.outcome = 'interrupted'
    call.errorCode = 'page_interrupted'
    call.interruptedAt = now()
  }
}

function disconnectedBeforeHeaders(call) {
  return call?.failureStage === 'response_headers' &&
    ['network_error','request_timeout'].includes(call.errorCode)
}

export function trainingConfigurationError(call) {
  return call && ([401,402,403].includes(call.httpStatus) ||
    /arrearage|invalidapikey|accessdenied|unauthorized/i.test(call.providerErrorCode ?? ''))
}

export async function runCase(record, config, specs, persist, update, overrides = {}) {
  const {fetchReply:request, renderJob:render, putAudio:saveAudio,requestLocalMidi:localMidi} = {...services,...overrides}
  const {catalog} = specs
  const frozen = record.configuration
  const {appInstrumentOptions,nativeBacking} = frozen
  const training = record.training
  const qualityStudy = frozen.styleRuleVersion === qualityVersion
  const harmonyStudy = frozen.styleRuleVersion === harmonyVersion
  const sceneRelationshipStudy = frozen.styleRuleVersion === sceneRelationshipVersion
  const midiStudy = frozen.styleRuleVersion === midiModelVersion
  const midiGptStudy = frozen.styleRuleVersion === midiGptVersion
  const localMidiStudy = isLocalMidiVersion(frozen.styleRuleVersion)
  const freeArrangement = harmonyStudy || sceneRelationshipStudy || qualityStudy ||
    localMidiStudy || frozen.styleRuleVersion === freeArrangementVersion
  const fourBars = frozen.styleRuleVersion === fourBarInstrumentVersion || Boolean(nativeBacking)
  const needsForeground = role => hasForegroundPreview(frozen.styleRuleVersion,role)
  const start = performance.now()
  const report = async () => { await persist(record); update(record.phase) }
  const call = (phase,prompt,schema,content,extra,schemaName) =>
    request(config,phase,prompt,schema,content,record,() => update(record.phase),
      training ? {...extra,packId:record.id,trainingPhotoId:training.photoId} : extra,{persist,schemaName})
  interruptIncompleteCalls(record)
  record.attempt++
  record.status = 'running'
  await report()
  try {
    const hasGuidedArm = Boolean(record.arms.guided)
    if (record.mode !== 'extension' && (!record.intention || (hasGuidedArm && !record.directionPlan) ||
        (qualityStudy && !record.sceneEvidence) || (sceneRelationshipStudy && !record.sceneRelationship))) {
      const image = {type:'image_url',image_url:{url:await imageData(record.photo)}}
      if (/^qwen(?:3\.[5-8]|3-vl)/.test(config.model)) image.max_pixels = 960 * 960
      const intentPrompt = frozen.intentPrompt+(frozen.sceneRelationshipReadPrompt ?? (midiStudy ? frozen.midiCaptionInstruction : ''))
      const intentSchema = frozen.sceneRelationshipSchema ?? (midiStudy ? withMidiCaption(frozen.intentSchema) : frozen.intentSchema)
      for (const [key,prompt,schema,text,validate,name] of [
        ['intention',training ? intentPrompt+frozen.trainingPlanPrompt : intentPrompt,
          training ? withTrainingDirections(intentSchema,slotsFor(record)) : intentSchema,
          training ? JSON.stringify({...trainingContext(training),timbreCatalog:catalogInput(catalog)}) : '请把这张照片转换成音乐意图 JSON。',
          training ? value=>splitTrainingRead(value,catalog,slotsFor(record)) : sceneRelationshipStudy ? splitSceneRelationship :
            midiStudy ? splitMidiIntent : validateIntent,training ? 'training_photo_intent' : 'photo_music_intent'],
        ...(qualityStudy ? [['sceneEvidence',frozen.evidencePrompt,frozen.evidenceSchema,'请从照片里找出能写进编配的可见特征。',value => validatePlan(value,2),'photo_arrangement_evidence']] : []),
        ...(hasGuidedArm ? [['directionPlan',frozen.directionPrompt,directionPlanSchema(4),'请为这张照片给出 4 个有证据的音乐方向。',value => validatePlan(value,4),'photo_direction_plan']] : [])
      ]) {
        if (record[key] && (key !== 'intention' || !sceneRelationshipStudy || record.sceneRelationship)) continue
        record.phase = key === 'intention' ? '读图 · 共用音乐意图' : '读图 · 画面证据'
        await report()
        try {
          const {result,call:reply} = await call('intent',prompt,schema,[image,{type:'text',text}],
            {input:key,imageBytes:record.photo.size,imageMaxPixels:image.max_pixels,
              ...(key === 'sceneEvidence' && {experimentRole:'rules'})},name)
          const validationStarted = performance.now()
          try {
            const validated = validate(result)
            record[key] = (midiStudy || sceneRelationshipStudy) && key === 'intention' ? validated.intent : result
            if (key === 'intention') {
              if (midiStudy) record.midiDescription = validated.midiDescription
              if (sceneRelationshipStudy) {
                record.sceneRelationship = validated.sceneRelationship
                record.sceneRelationshipHash = await hash(JSON.stringify(record.sceneRelationship))
              }
              if (training) record.arms.rules.instructions = validated.directions
              record.intentHash = await hash(JSON.stringify(record.intention))
            }
            reply.outcome = 'accepted'
            delete record.inputErrors[key]
          } catch (error) {
            reply.outcome = 'rejected'
            reply.errorCode = 'validation_rejected'
            reply.validationError = ended(error)
            throw error
          } finally {
            reply.validationMs = duration(validationStarted)
          }
        } catch (error) {
          record.inputErrors[key] = ended(error)
          record.errors.push({at:now(),phase:key,message:ended(error)})
        }
        await report()
      }
    }

    if (training && record.intention && !record.arms.rules.instructions && config.key) {
      record.phase = '正在选择音乐方向'
      await report()
      try {
        const input = {photoIntent:record.intention,sceneRelationship:record.sceneRelationship,
          ...trainingContext(training),timbreCatalog:catalogInput(catalog)}
        const {result,call:reply} = await call('plan',frozen.trainingPlanPrompt,frozen.trainingDirectionSchema,
          JSON.stringify(input),{experimentRole:'rules',input:'trainingDirections',inputSha256:record.intentHash},'training_directions')
        try {
          record.arms.rules.instructions = validateTrainingDirections(result,catalog,training,slotsFor(record))
          reply.outcome = 'accepted'
          delete record.inputErrors.trainingDirections
        } catch (error) {
          reply.outcome = 'rejected'
          reply.validationError = ended(error)
          throw error
        }
      } catch (error) { record.inputErrors.trainingDirections = ended(error) }
      await report()
    }

    if (hasGuidedArm && record.intention)
      record.arms.rules.instructions ??= compileRules(record.intention,catalog,frozen.constraints)
    if (hasGuidedArm && record.directionPlan) record.arms.guided.instructions ??= record.directionPlan.directions

    if (record.design === selectionDesign && record.intention && [paletteRuleVersion,phrasingRuleVersion].includes(frozen.styleRuleVersion))
      record.timbrePalette ??= arrangementPalette(record.intention,catalog)
    if (midiGptStudy && record.intention && !record.midiGptPlans) recoverMidiGptPlans(record,catalog)
    if (midiGptStudy && record.intention && !record.midiGptPlans && config.key) {
      const {requestedSlots} = record.arms.rules
      const input = {photoIntent:record.intention,slots:requestedSlots,timbreCatalog:catalogInput(catalog)}
      record.phase = '正在准备编配参数'
      await report()
      try {
        const {result,call:reply} = await call('plan',frozen.midiGptPlanPrompt,midiGptPlanSchema(requestedSlots,catalog),
          JSON.stringify(input),{experimentRole:'rules',input:'midiGptPlans',inputSha256:record.intentHash},'midi_gpt_arrangement_plans')
        try {
          record.midiGptPlans = validateMidiGptPlans(result,requestedSlots,catalog)
          reply.outcome = 'accepted'
          delete record.inputErrors.midiGptPlans
        } catch (error) {
          reply.outcome = 'rejected'
          reply.errorCode = 'validation_rejected'
          reply.validationError = ended(error)
          throw error
        }
      } catch (error) { record.inputErrors.midiGptPlans = ended(error) }
      await report()
    }
    const excluded = new Set(record.previousFingerprints ?? [])
    for (const role of record.arrangementOrder) {
      const arm = record.arms[role]
      const usesLocalMidi = localMidiStudy && role === 'rules'
      const barEvents = sceneRelationshipStudy || harmonyStudy || (midiGptStudy && role === 'current')
      if (usesLocalMidi && !(midiGptStudy ? record.midiGptPlans : record.midiDescription)) continue
      const usesQualityPass = qualityStudy && role === 'rules'
      const usesSceneRelationship = sceneRelationshipStudy && role === 'rules'
      if (training && !arm.instructions) continue
      if (usesQualityPass && !record.sceneEvidence) continue
      if (usesSceneRelationship && !record.sceneRelationship) continue
      if (usesQualityPass) arm.leadTracks ??= {}
      const melodyOnly = Boolean(nativeBacking && role === 'rules')
      const providerOptions = melodyOnly ? {melody:appInstrumentOptions.melody} : appInstrumentOptions
      const directScorePrompt = role === 'current' && frozen.directScorePrompt
      const fullMixOnly = freeArrangement || (directScorePrompt && (frozen.styleRuleVersion === fullMixComparisonVersion || onlyFullMix(frozen.styleRuleVersion)))
      const namedNotes = Boolean(freeArrangement || appInstrumentOptions || (directScorePrompt && frozen.styleRuleVersion === namedNoteComparisonVersion))
      const checkMelodies = role === 'rules' && hasMotifCheck(frozen.styleRuleVersion)
      const withForegroundTracks = needsForeground(role) || checkMelodies || Boolean(training)
      if (withForegroundTracks) arm.foregrounds ??= {}
      const requestedSlots = arm.requestedSlots ?? slots
      const renderAccepted = wanted => training ? renderTrainingSlots(record,wanted,render,report,update) :
        measureAccepted(arm,record,render,update,wanted.filter(slot=>arm.slots[slot]&&!arm.measurements[slot]),catalog)
      const palette = role === 'rules' ? record.timbrePalette : null
      if (!(role === 'guided' ? record.directionPlan : record.intention)) continue
      arm.intentHash = role === 'guided' ? await hash(JSON.stringify(record.directionPlan)) : record.intentHash
      if (midiGptStudy && role === 'current') recoverSavedGmAliases(record,arm,catalog,excluded)
      await renderAccepted(requestedSlots)
      const interrupted = arm.passes.at(-1)
      if (interrupted && !interrupted.endedAt) {
        const sent = record.calls.some(item => item.experimentRole === role &&
          item.attempt === interrupted.attempt && item.phase === (arm.passes.length === 1 ? 'arrange' : 'repair'))
        if (sent) {
          interrupted.issues = {...arm.issues}
          interrupted.validCount = Object.keys(arm.measurements).length
          interrupted.interruptedAt = now()
          interrupted.endedAt = interrupted.interruptedAt
        } else arm.passes.pop()
      }
      const manualRefill = (sceneRelationshipStudy || harmonyStudy || midiGptStudy) && record.attempt > 1
      const recoverInPairs = !training && sceneRelationshipStudy && manualRefill && record.calls.some(call =>
        call.experimentRole === role && disconnectedBeforeHeaders(call))
      const recoverySlots = recoverInPairs ? requestedSlots.filter(slot => !arm.slots[slot]) : []
      let recoveryIndex = 0
      const blockedAttempts = training ? arm.passes.filter(pass=>trainingConfigurationError(
        record.calls.find(call=>call.id===pass.callId))).length : 0
      const maxPasses = training ? 3+blockedAttempts : recoverInPairs ? arm.passes.length + Math.ceil(recoverySlots.length / 2) :
        Math.max(frozen.refillBudget+1, manualRefill ? arm.passes.length+1 : 0)
      while (arm.passes.length < maxPasses) {
        const missing = recoverInPairs ? recoverySlots.slice(recoveryIndex,recoveryIndex+2) :
          requestedSlots.filter(slot => !arm.slots[slot])
        if (!missing.length || (barEvents && !config.key)) break
        recoveryIndex += missing.length
        const passStarted = performance.now()
        const pass = {requested:[...missing], startedAt:now(), issues:{}, attempt:record.attempt}
        const refill = arm.passes.length > 0
        const instructions = arm.instructions?.filter(item => missing.includes(item.id))
        let prompt = (melodyOnly && frozen.nativeMelodyPrompt) || directScorePrompt || (freeArrangement && frozen.directScorePrompt) ||
          ((role === 'guided' ? frozen.guidedPrompt : frozen.scorePrompt) + (namedNotes ? '' : frozen.compactPrompt))
        const embedded = role === 'guided'
          ? {directionPlan:{observations:record.directionPlan.observations,directions:instructions}}
          : {photoIntent:record.intention}
        const input = {...embedded,timbreCatalog:catalogInput(catalog,providerOptions,nativeBacking && nativeTimbreNames),candidateCount:missing.length}
        if (usesQualityPass) input.sceneEvidence = record.sceneEvidence
        if (usesSceneRelationship) input.sceneRelationship = record.sceneRelationship
        if (melodyOnly) input.backing = nativeBacking
        if (record.design === selectionDesign && role === 'rules' && !nativeBacking && !usesLocalMidi) prompt += frozen.styleRulePrompt
        if (withForegroundTracks && !directScorePrompt) prompt += frozen.foregroundPrompt
        if (appInstrumentOptions && !directScorePrompt && !melodyOnly) prompt += frozen.appInstrumentPrompt
        if (role === 'rules' && frozen.styleRuleVersion === phrasingRuleVersion) input.phrasePlan = phrasePlanFor(missing)
        if (palette) input.timbrePalette = palette
        if (record.weightsProfile) prompt += frozen.recommendationPrompt
        if (instructions && role !== 'guided') {
          input.arrangementInstructions = instructions
          if (training) {
            Object.assign(input,trainingContext(training))
            prompt += frozen.trainingScorePrompt
          } else prompt += frozen.boundPrompt
        }
        if (role === 'similar') input.referenceScore = record.reference.candidate
        if (Object.values(frozen.constraints).some(value => value != null)) {
          input.required = frozen.constraints
          prompt += '\nrequired.bpm 和 required.timbreId 存在时是硬约束，每个候选都要符合，优先于其他速度与音色建议。'
        }
        if (refill) {
          input.repairIssues = missing.map(slot => ({slot,message:arm.issues[slot] ?? '未通过验证'}))
          input.retainedDirections = Object.values(arm.slots).map(candidate => candidate.direction)
          if (!fullMixOnly) prompt += '\n只填补 repairIssues 对应的槽位，按请求顺序输出，避免重复已保留的编配。'
        }
        const schema = compactSchema(frozen.scoreSchema,missing.length)
        if (namedNotes) schema.$defs.event = structuredClone(frozen.scoreSchema.$defs.event)
        if (arm.instructions) attachDirectionIds(schema,missing)
        if (withForegroundTracks) addForegroundSchema(schema)
        if (namedNotes || fullMixOnly || (directScorePrompt && frozen.styleRuleVersion === oneLineComparisonVersion)) describeScoreFormat(schema)
        if (providerOptions) limitAppInstrumentSchema(schema,providerOptions,fourBars)
        if (freeArrangement) describeFreeArrangement(schema)
        if (barEvents) describeBarEvents(schema)
        if (usesQualityPass) addQualitySchema(schema)
        if (nativeBacking) schema.$defs.candidate.properties.bpm = {const:nativeBacking.bpm}
        arm.passes.push(pass)
        record.phase = displayedRoleName(record,role) + (refill ? ' · 补生成' : ' · 编配')
        await report()
        const previousCalls = record.calls.length
        try {
          const phase = refill ? 'repair' : 'arrange'
          const {result,call:reply} = usesLocalMidi ? await localMidi(record,phase,missing,persist,update) :
            await call(phase,prompt,schema,JSON.stringify(input),
            {experimentRole:role, inputSha256:arm.intentHash, requestedSlots:missing,
              ...(usesSceneRelationship && {sceneRelationshipSha256:record.sceneRelationshipHash})},'photo_experiment_arrangements')
          pass.callId = reply.id
          const validationStarted = performance.now()
          if (training) {
            record.phase = '校验编配与四小节边界'
            await report()
          }
          try {
            const received = acceptCandidates(result,arm,missing,catalog,frozen.constraints,excluded,palette,{
              checkMelodies:checkMelodies || Boolean(training),namedNotes,appInstrumentOptions,fourBars,
              nativeBacking,freeArrangement,barEvents,training})
            reply.localTimbreAliases = received.aliases
            if (received.shortenedDirections.length) reply.shortenedDirections = received.shortenedDirections
            if (received.clippedNotes.length) reply.clippedNotes = received.clippedNotes
            reply.outcome = received.accepted.length === missing.length ? 'accepted' : 'rejected'
            if (reply.outcome === 'rejected') reply.validationIssues = {...arm.issues}
            await report()
          } catch (error) {
            reply.outcome = 'rejected'
            reply.validationError = ended(error)
            throw error
          } finally {
            reply.validationMs = duration(validationStarted)
          }
        } catch (error) {
          if (record.calls.length > previousCalls) pass.callId ??= record.calls.at(-1).id
          pass.error = ended(error)
          for (const slot of missing) if (!arm.slots[slot]) arm.issues[slot] = pass.error
        }
        await renderAccepted(missing)
        pass.validCount = Object.keys(arm.measurements).length
        pass.issues = {...arm.issues}
        pass.endedAt = now()
        pass.durationMs = duration(passStarted)
        await report()
        if (record.calls.length > previousCalls && (training ? trainingConfigurationError(record.calls.at(-1)) :
          sceneRelationshipStudy && disconnectedBeforeHeaders(record.calls.at(-1))))
          break
      }
      if (record.mode === 'extension') for (const candidate of Object.values(arm.slots)) excluded.add(fingerprint(candidate))
      if (!training && Object.keys(arm.slots).length === requestedSlots.length) {
        const candidates = requestedSlots.map(slot => arm.slots[slot])
        if (record.weightsProfile && !arm.poolJob)
          arm.poolJob = {...await makeJob(arm,record,candidates),anonymous:true}
        if (!record.weightsProfile && !arm.job) arm.job = await makeJob(arm,record,candidates)
      }
      await report()
    }
    if (training) {
      record.status = slotsFor(record).every(slot=>training.playable?.[slot]) ? 'ready' : 'incomplete'
      if (record.status === 'ready') record.completedAt = now()
      return record
    }
    const arms = Object.values(record.arms)
    const qualified = arms.filter(arm => Object.keys(arm.measurements).length)
    if (record.weightsProfile) {
      await renderWeightedComparison(record,catalog,render,saveAudio,report,update)
    } else if (qualified.length) {
      const measurements = qualified.flatMap(arm => [...Object.values(arm.measurements),...Object.values(arm.foregroundMeasurements ?? {})])
      record.targetLufs = chooseTarget(measurements)
      if (usesForegroundTracks(frozen.styleRuleVersion)) {
        // Detection gain can recover nearly silent tracks for analysis. They still get capped playback gain.
        const audible = measurements.filter(item => item.loudness-(item.preGainDb ?? 0) > -65)
        const shared = audible.length ? audible : measurements
        record.targetLufs = Math.min(chooseTarget(shared),...shared.map(item => item.loudness-(item.preGainDb ?? 0)+gainCapDb))
      }
      for (const arm of qualified) {
        const withForeground = needsForeground(arm.role)
        record.phase = roleNames[arm.role] + ' · 共同响度 MP3'
        const valid = slots.filter(slot => arm.measurements[slot])
        arm.audio = undefined
        if (withForeground) arm.foregroundAudio = undefined
        await report()
        try {
          const job = arm.job ?? await makeJob(arm,record,valid.map(slot => arm.slots[slot]))
          const audio = await render(job,update,record.id,{targetLufs:record.targetLufs,maxGainDb:gainCapDb})
          if (audio.length !== valid.length) throw new Error('MP3 数量与有效谱面不一致。')
          arm.audio = audio.map(renderMetadata)
          if (withForeground) {
            const focusJob = arm.foregroundJob ?? await makeForegroundJob(arm,record,valid)
            const focus = await render(focusJob,update,record.id,{targetLufs:record.targetLufs,maxGainDb:gainCapDb})
            if (focus.length !== valid.length) throw new Error('主角 MP3 数量与有效谱面不一致。')
            if (arm.job) arm.foregroundJob = focusJob
            arm.foregroundAudio = focus.map(renderMetadata)
          }
          delete arm.encodingError
        } catch (error) {
          arm.encodingError = ended(error)
          record.errors.push({at:now(),phase:record.phase,message:arm.encodingError})
        }
      }
    }
    if (arms.every(arm => arm.job && arm.audio?.length === 4 && (!needsForeground(arm.role) || arm.foregroundAudio?.length === 4))) {
      record.status = 'ready'
      record.completedAt = now()
    } else record.status = 'incomplete'
  } catch (error) {
    record.errors.push({at:now(),phase:record.phase,message:ended(error)})
    record.status = 'incomplete'
  } finally {
    record.durationMs = (record.durationMs ?? 0) + duration(start)
    record.phase = record.status === 'ready' ? '音频已齐，可开始盲听' : '案例未凑齐，已保留结果和错误'
    await report()
  }
  return record
}
