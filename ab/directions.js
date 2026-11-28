const cues = ['V1','V2','V3','V4','V5','V6','V7','V8']
const shortText = maxLength => ({type:'string', minLength:1, maxLength})
const object = properties => ({type:'object', additionalProperties:false, required:Object.keys(properties), properties})
export const directionIds = count => Array.from({length:count}, (_, index) => 'D' + (index + 1))

export function directionPlanSchema(count) {
  return object({
    observations:{
      type:'array', minItems:2, maxItems:cues.length,
      items:object({id:{type:'string', enum:cues}, detail:shortText(100)})
    },
    directions:{
      type:'array', minItems:count, maxItems:count,
      items:object({
        id:{type:'string', enum:directionIds(count)}, name:shortText(32),
        evidenceIds:{type:'array', minItems:1, maxItems:3, items:{type:'string', enum:cues}},
        timbre:shortText(110), rhythm:shortText(110), harmony:shortText(110), space:shortText(110)
      })
    }
  })
}

function matches(schema, value) {
  if (schema.type === 'string') return typeof value === 'string' &&
    value.trim().length >= (schema.minLength ?? 1) && value.length <= (schema.maxLength ?? Infinity) &&
    (!schema.enum || schema.enum.includes(value))
  if (schema.type === 'array') return Array.isArray(value) && value.length >= schema.minItems &&
    value.length <= schema.maxItems && value.every(item => matches(schema.items, item))
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === schema.required.length &&
    schema.required.every(key => Object.hasOwn(value,key) && matches(schema.properties[key],value[key]))
}

export function validatePlan(plan, count) {
  if (!matches(directionPlanSchema(count), plan)) throw new Error('音乐方向 JSON 格式或数量不符合要求。')
  const evidenceIds = new Set(plan.observations.map(item => item.id))
  if (evidenceIds.size !== plan.observations.length ||
    new Set(plan.directions.map(item => item.id)).size !== count ||
    plan.directions.some(item => new Set(item.evidenceIds).size !== item.evidenceIds.length ||
      item.evidenceIds.some(id => !evidenceIds.has(id))))
    throw new Error('音乐方向缺少有效的画面证据，或出现重复编号。')
}

export function attachDirectionIds(schema, ids) {
  const candidate = schema.$defs.candidate
  candidate.required.push('directionId')
  candidate.properties.directionId = {type:'string', enum:ids}
  return schema
}

export function splitDirectionIds(score, ids) {
  if (!Array.isArray(score?.candidates)) throw new Error('缺少编配候选。')
  const ordered = score.candidates.map(candidate => candidate?.directionId)
  if (ordered.length !== ids.length || !ids.every(id => ordered.includes(id)))
    throw new Error('编配必须为每个音乐方向提供恰好一套候选。')
  for (const candidate of score.candidates) delete candidate.directionId
  return ordered
}

export const directionPrompt = `你是 Ringo 的图像与音乐方向设计者。按照提供的 JSON Schema，仅输出 JSON。
observations 记录当前照片里最值得区分的可见线索，例如主体、空间关系、构图、留白、色彩或质感。用简洁的可核对事实。没有明确视觉线索时，避免推断地点、身份、时代和文化。
directions 按要求给出固定数量的可听辨音乐方向，每个引用一至三个 observations 的 ID。允许同一线索有不同解读。每个方向写清声音的角色和音区、起音和留白、旋律或和声色彩、空间和前后层次。不同方向在其中至少两项给出实际差异，避免只改情绪标题。交代编配目标，具体音符留给下一步。`

export function guidedScorePrompt(base) {
  const common = base.slice(base.indexOf('自由选择 1–6 条轨道'))
  return `你是 Ringo 的作曲与编曲者。用 directionPlan.observations、directionPlan.directions、timbreCatalog 和 candidateCount 生成编配 JSON。
每个 directionId 恰好一套，保留方向 ID；每套照着该方向的 timbre、rhythm、harmony 和 space 实际写进轨道及音符。由画面证据解释标题和 direction，保持不同方向在听感上明显可辨。把 timbreCatalog.catalogVersion 原样写入输出，所有音色从目录选择。

` + common
}
