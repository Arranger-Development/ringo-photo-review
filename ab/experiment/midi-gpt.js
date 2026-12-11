export const midiGptModelId = 'Metacreation/MIDI-GPT/expressive_medium'
const keys = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B']
const signatures = ['major','minor'].flatMap(mode => keys.map(key => key+' '+mode))
const density = ['sparse','medium','dense']
const object = properties => ({type:'object',additionalProperties:false,required:Object.keys(properties),properties})

export const midiGptPlanPrompt = `为 photoIntent 拟定四份给 MIDI-GPT 的编配参数。音符和节奏事件由 MIDI-GPT 写。每份选目录中四个实际乐器，可四个有音高的声部，也可含一套鼓。根据画面听感选择组合，不预设固定轨道角色。为每个声部标出稀疏、中等或密集，决定整体 BPM 和可选的大调或小调倾向。没有清楚依据时，调性填 null。四套的配器与织体应有可听辨的差异。按 slots 顺序返回，只输出符合 Schema 的 JSON。`

export function midiGptPlanSchema(slots,catalog) {
  return object({plans:{type:'array',minItems:slots.length,maxItems:slots.length,items:object({
    slot:{type:'string',enum:slots},bpm:{type:'integer',minimum:40,maximum:240},
    keySignature:{type:['string','null'],enum:[...signatures,null]},
    tracks:{type:'array',minItems:4,maxItems:4,items:object({
      timbreId:{type:'string',enum:catalog.timbres.map(tone=>tone.id)},
      rhythmicDensity:{type:'string',enum:density}
    })}
  })}})
}

export function validateMidiGptPlans(result,slots,catalog) {
  const plans = result?.plans
  if (!Array.isArray(plans) || plans.length !== slots.length) throw new Error('应返回四套 MIDI-GPT 编配参数。')
  for (const [index, plan] of plans.entries()) {
    const tracks = plan?.tracks
    if (plan?.slot !== slots[index] || !Number.isInteger(plan.bpm) || plan.bpm < 40 || plan.bpm > 240 ||
        (plan.keySignature !== null && !signatures.includes(plan.keySignature)) ||
        !Array.isArray(tracks) || tracks.length !== 4) throw new Error('MIDI-GPT 编配参数格式不完整。')
    let drums = 0
    const presets = new Set()
    for (const track of tracks) {
      const tone = catalog.byId.get(track?.timbreId)
      if (!tone || !density.includes(track.rhythmicDensity)) throw new Error('请从音色目录选择实际音色和疏密。')
      if (tone.kind === 'percussion' && ++drums > 1) throw new Error('一套最多包含一个鼓组。')
      presets.add(tone.id)
    }
    if (presets.size !== 4) throw new Error(plan.slot+' 必须使用四个不同的音色 ID。')
  }
  return plans
}
