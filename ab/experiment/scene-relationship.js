import {validateIntent} from '../../score.js?v=3'

export const sceneRelationshipVersion = 'intent-arrangement-v20'

const actionFields = {
  visibleDetail:'照片里能指出的细节，限一处。',
  musicalAction:'由这处细节及主次关系推出来的一项可写谱动作。'
}
const relationshipPart = {type:'object',additionalProperties:false,required:Object.keys(actionFields),
  properties:Object.fromEntries(Object.entries(actionFields).map(([key,description]) => [key,{
    type:'string',minLength:1,maxLength:100,description
  }]))}
const briefFields = {
  subject:relationshipPart,
  support:relationshipPart,
  phraseArc:{type:'string',minLength:1,maxLength:120,description:'四小节如何起句、延续或发展、收尾。'},
  timbreBehavior:{type:'string',minLength:1,maxLength:100,description:'主声部和支撑需要怎样的起音、衰减或持续特性。'}
}

export const sceneRelationshipReadPrompt = `
保留上述音乐意图字段。额外填写 sceneRelationship，作为写谱用的简报。
subject 选画面里最值得先听见的一处，support 选与它形成主次、远近、动静或明暗关系的另一处。两处都要能在图上指出；画面只有一个物体时，可以用它与周围留白、阴影或纹理的关系。分别写一项可执行的 musicalAction，例如改变相对音区、旋律走向、配音、起音或何时留空间。
phraseArc 说明这段关系如何在四小节里出现、发展并落脚。timbreBehavior 用起音、衰减和持续特性说明怎样的声音能表现这种关系。这里不用指定音色 ID、调式、和弦或音符。
`

export const sceneRelationshipScorePrompt = `
在同一份 photoIntent 下，用 sceneRelationship 把照片写进谱面。
- subject.musicalAction 落到一条可辨认的核心乐句或动机。先写清它的音高或重音走向、发展和落点，再安排其他声部。
- support.musicalAction 落到支撑声部的音区、配音、起音或留白。四个音色自由选择，每轨都承担听得见的作用。让低音、和声和其他声部给主句让出音区、重音或句尾空间。
- 用 phraseArc 写完整四小节。让长音和重音与当下的低音与和声相容。按 timbreBehavior 挑实际音色和写法；持续声部需要有起落或分句时，用音长、力度和间隙体现。
- 四套各自成立，并改变实际的动机、配音或声部互动。direction 用一句话写出一处画面依据和谱面里对应的动作。
`

export function withSceneRelationship(schema) {
  const extended = structuredClone(schema)
  extended.required.push('sceneRelationship')
  extended.properties.sceneRelationship = {
    type:'object',additionalProperties:false,required:Object.keys(briefFields),properties:structuredClone(briefFields)
  }
  return extended
}

export function splitSceneRelationship({sceneRelationship,...intent}) {
  validateIntent(intent)
  const matches = (value, schema) => schema.type === 'string'
    ? typeof value === 'string' && value.trim().length > 0 && Array.from(value).length <= schema.maxLength
    : value && typeof value === 'object' && !Array.isArray(value) &&
      Object.keys(value).length === Object.keys(schema.properties).length &&
      Object.entries(schema.properties).every(([key,field]) => matches(value[key],field))
  if (!matches(sceneRelationship,{properties:briefFields}))
    throw new Error('音乐意图缺少有效的主次画面依据和写谱动作。')
  return {intent,sceneRelationship}
}
