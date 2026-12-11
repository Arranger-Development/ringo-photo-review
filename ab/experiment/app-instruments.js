const instrumentOptions = {
  drums:{'gm-standard-kit':'deep-autumn-drums'},
  chord:{'gm-2':'deep-autumn-chord','gm-electric-piano':'deep-autumn-chord'},
  bass:{'gm-upright-bass':'deep-autumn-bass','gm-fretless-bass':'deep-autumn-bass'},
  melody:{'gm-piano':'piano','gm-15':'yangqin','gm-107':'yangqin','gm-26':'blues'}
}
const drumNotes = [36,38,42]
const roleDescriptions = {
  drums:'鼓组。底鼓 36、军鼓 38、踩镲 42。可以轻打和留白。',
  chord:'和弦乐器，提供明确的和声支撑。',
  bass:'贝斯，提供低音和节拍支撑。',
  melody:'旋律乐器。写至少三个不同起音、两个不同音高，第一小节之后仍有发声。'
}
const fourBarDescriptions = {
  drums:'前两小节和后两小节都至少有一次敲击。可以轻打、隔拍或留白。',
  chord:'前后两段各有至少两个不同音高提供和声。可同时演奏、分解或延音。',
  bass:'前两小节和后两小节都至少有一个新的低音起音。',
  melody:'前两小节和后两小节都要有旋律起音。可以用短句、回应、重复变化或休止。'
}

export const appInstrumentPrompt = '\n本轮输出以 Schema 的四个乐器位置为准，鼓组、和弦、贝斯、旋律每个都要有实际音符。独奏式构思可以让旋律突出，其他乐器用轻奏或留白支撑。音符使用带字段名的对象。'

export function lockInstrumentOptions(catalog) {
  return Object.fromEntries(Object.entries(instrumentOptions).map(([role,options]) => {
    const available = Object.entries(options).filter(([timbreId]) => catalog.byId.has(timbreId))
    if (!available.length) throw new Error('音色目录缺少主 App 可映射的音色 · '+role)
    return [role,Object.fromEntries(available)]
  }))
}

export function limitAppInstrumentSchema(schema,options,fourBars = false) {
  const candidate = schema.$defs.candidate.properties
  const template = schema.$defs.track
  const kitEvent = structuredClone(schema.$defs.event)
  kitEvent.properties.midi.enum = drumNotes
  schema.$defs.kitEvent = kitEvent
  const order = Object.keys(options)
  candidate.tracks = {type:'array',minItems:order.length,maxItems:order.length,
    description:(order.length === 1 ? '只输出旋律轨，伴奏由程序合并。' : '四个位置都要有实际音符，且使用该位置允许的音色。')+(fourBars && order.length > 1
      ? '每个小节至少有一段持续 30 ticks 或以上的有音高内容。跨小节延音可算，可以留出休止。' : ''),
    prefixItems:order.map(role => {
      const part = structuredClone(template)
      part.properties.role = {const:role,description:roleDescriptions[role]+(fourBars ? fourBarDescriptions[role] : '')}
      part.properties.timbreId.enum = Object.keys(options[role])
      if (role === 'drums') part.properties.events.items = {$ref:'#/$defs/kitEvent'}
      return part
    })}
  if (candidate.foregroundTracks) candidate.foregroundTracks.items.maximum = order.length-1
}

function checkFourBarCoverage(candidate) {
  const {ticksPerBeat,tracks} = candidate
  const ticksPerBar = 4*ticksPerBeat
  const half = 2*ticksPerBar
  const minimumOverlap = ticksPerBeat/16
  const overlaps = (note,start,end) => Math.min(end,note.startTick+note.durationTicks)-Math.max(start,note.startTick) >= minimumOverlap
  const pitched = tracks.filter(track => track.role !== 'drums').flatMap(track => track.events)
  const emptyBars = [0,1,2,3].filter(index => !pitched.some(note => overlaps(note,index*ticksPerBar,(index+1)*ticksPerBar)))
  const issues = []
  if (emptyBars.length) issues.push('第 '+emptyBars.map(index => index+1).join('、')+' 小节缺少有音高的演奏或延音')
  const labels = {drums:'鼓组',bass:'贝斯',melody:'旋律'}
  for (const {role,events} of tracks) {
    if (role === 'chord') {
      for (const [start,end,label] of [[0,half,'前两小节'],[half,2*half,'后两小节']]) {
        if (new Set(events.filter(note => overlaps(note,start,end)).map(note => note.midi)).size < 2)
          issues.push('和弦在'+label+'缺少至少两个发声音高，可用分解或延音')
      }
    } else {
      if (!events.some(note => note.startTick < half)) issues.push(labels[role]+'在前两小节缺少起音')
      if (!events.some(note => note.startTick >= half)) issues.push(labels[role]+'在后两小节缺少起音')
    }
  }
  if (issues.length) throw new Error(issues.join('。')+'。允许留白，无需每拍写音。')
}

export function checkAppInstruments(candidate,options,fourBars = false) {
  const order = Object.keys(options)
  if (candidate.tracks.length !== order.length) throw new Error('需要四个发声乐器：鼓组、和弦、贝斯、旋律。')
  for (const [index,role] of order.entries()) {
    const track = candidate.tracks[index]
    if (track.role !== role) throw new Error('轨道 '+(index+1)+' 须为 '+role+'。')
    if (!Object.hasOwn(options[role],track.timbreId)) throw new Error(track.timbreId+' 无法映射到主 App 的 '+role+'。')
    if (role === 'drums' && track.events.some(note => !drumNotes.includes(note.midi)))
      throw new Error('鼓组只支持底鼓 36、军鼓 38 和踩镲 42。')
    if (role === 'melody' && (new Set(track.events.map(note => note.startTick)).size < 3 ||
        new Set(track.events.map(note => note.midi)).size < 2 ||
        !track.events.some(note => note.startTick+note.durationTicks > 4*candidate.ticksPerBeat)))
      throw new Error('旋律须有至少三个起音、两个不同音高，且第一小节之后仍有发声。')
  }
  if (fourBars) checkFourBarCoverage(candidate)
}

export function appInstrumentTargets(candidate,options) {
  return Object.fromEntries(candidate.tracks.map(({role,timbreId}) => [role,{timbreId,appTimbreId:options[role][timbreId]}]))
}
