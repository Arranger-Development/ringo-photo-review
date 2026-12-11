import {directionIds} from '../ab/directions.js'
import {splitSceneRelationship} from '../ab/experiment/scene-relationship.js'

export const trainingVersion = 'scene-preference-training-v1'
export const trainingSlots = directionIds(4)
export const requestedTrainingSlots = action => action === 'similar' ? trainingSlots.slice(0,2) : [...trainingSlots]
export const actionNames = {initial:'首轮',similar:'类似风格',alternate:'换风格'}

const shortText = maxLength => ({type:'string',minLength:1,maxLength})
const grooveOptions = ['steady','elastic','syncopated','floating']
const properties = {
  id:{type:'string',enum:trainingSlots},
  style:shortText(48),
  approach:shortText(140),
  groove:{type:'string',enum:grooveOptions},
  plannedBpm:{type:'integer',minimum:40,maximum:240},
  plannedOnsetsPerBar:{type:'integer',minimum:1,maximum:64},
  timbreIds:{type:'array',minItems:1,maxItems:4,items:shortText(64)}
}
export const trainingDirectionSchema = {
  type:'object',additionalProperties:false,required:['directions'],
  properties:{directions:{type:'array',minItems:4,maxItems:4,
    items:{type:'object',additionalProperties:false,required:Object.keys(properties),properties}}}
}

export const trainingPlanPrompt = `
填写 directions，为这张图给出四个实际可写谱的方向，每个 ID 从 D1 到 D4 恰好出现一次。
每个方向给出 style、approach、groove、plannedBpm、plannedOnsetsPerBar 和从 timbreCatalog 选出的 1–4 个 timbreIds。
approach 写清主句、支撑和它们如何对应画面。groove 可取 steady 稳定、elastic 松紧变化、syncopated 切分、floating 自由舒展。
plannedOnsetsPerBar 估计每小节的独立起音时点数，同一时点的多轨或和弦起音只算一次。速度、密度和音色是计划，具体音符在出谱时决定。
首轮允许四种不同解读。similar 保留 reference 的主要听感和声部关系，在同一风格附近给出不同起句、旋律轮廓或句尾。alternate 优先选 heardDirections 中没出现过的风格或律动与主配器组合，保留照片意图。避免只换描述或乐器名字。
`

export const trainingScorePrompt = `
arrangementInstructions 是本轮要写成 MIDI 的方向，每个请求的 directionId 恰好一套，编号原样返回。计划的速度、疏密和音色可按实际音乐调整。foregroundTracks 的第一项标出承载核心旋律或动机的轨道索引，从 0 开始。
similar 以 reference 的风格与听感为参照，给每套写一条不同的主旋律。改变音程走向和落点。alternate 需要能听见相对于 heardDirections 的变化。所有候选写出四条有实际职责的演奏轨。
`

export function directionSchemaFor(ids) {
  const schema = structuredClone(trainingDirectionSchema)
  const directions = schema.properties.directions
  directions.minItems = directions.maxItems = ids.length
  directions.items.properties.id.enum = ids
  return schema
}

export function withTrainingDirections(schema,ids = trainingSlots) {
  const extended = structuredClone(schema)
  extended.required.push('directions')
  extended.properties.directions = directionSchemaFor(ids).properties.directions
  return extended
}

const directionStyle = direction => direction.style.normalize('NFKC').trim().toLowerCase()
const timbreKey = ids => [...ids].sort().join(',')

export function validateTrainingDirections(result,catalog,training,ids = trainingSlots) {
  const directions = result?.directions
  if (!Array.isArray(directions) || directions.length !== ids.length)
    throw new Error('需要 '+ids.length+' 个音乐方向。')
  const ordered = ids.map(id => {
    const matches = directions.filter(direction => direction?.id === id)
    const direction = matches[0]
    if (matches.length !== 1 || Object.keys(direction).length !== Object.keys(properties).length ||
      !['style','approach'].every(key => typeof direction[key] === 'string' && direction[key].trim() &&
        Array.from(direction[key]).length <= properties[key].maxLength) ||
      !grooveOptions.includes(direction.groove) ||
      !['plannedBpm','plannedOnsetsPerBar'].every(key => Number.isInteger(direction[key]) &&
        direction[key] >= properties[key].minimum && direction[key] <= properties[key].maximum) ||
      !Array.isArray(direction.timbreIds) || direction.timbreIds.length < 1 || direction.timbreIds.length > 4 ||
      new Set(direction.timbreIds).size !== direction.timbreIds.length ||
      !direction.timbreIds.every(id => typeof id === 'string' && catalog.byId.has(id)))
      throw new Error(id+' 的音乐方向或计划音色无效。')
    if (training?.action === 'alternate' && training.heardDirections.some(heard =>
      directionStyle(heard) === directionStyle(direction) && heard.groove === direction.groove &&
      [heard.timbreIds,heard.heardTimbreIds].some(ids=>ids && timbreKey(ids) === timbreKey(direction.timbreIds))))
      throw new Error(id+' 与已听过的方向使用了相同的风格、律动和音色组合。')
    return direction
  })
  const profiles = ordered.map(item => JSON.stringify([
    item.style.trim(),item.approach.trim(),item.groove,[...item.timbreIds].sort()
  ]))
  if (new Set(profiles).size !== ordered.length) throw new Error('音乐方向中有重复的写法。')
  return ordered
}

export function splitTrainingRead({directions,...intention},catalog,ids) {
  return {...splitSceneRelationship(intention),directions:validateTrainingDirections({directions},catalog,null,ids)}
}

export function trainingContext(training) {
  const reference = training.reference
  return {
    action:training.action,
    ...(reference && {reference:{
      direction:reference.direction, bpm:reference.candidate.bpm,
      roles:reference.candidate.tracks.map(({role,writing,timbreId})=>({role,writing,timbreId}))
    }}),
    ...(training.heardDirections.length && {heardDirections:training.heardDirections})
  }
}
