export const ruleVersion = 'ringo-arrangement-rules-1'
export const slots = ['D1', 'D2', 'D3', 'D4']

const vocabulary = {
  energy:[
    ['安静', ['平静', '轻柔'], {velocity:[42,62], offset:-8, instruction:'少用突强'}],
    ['克制', ['平稳', '收敛'], {velocity:[52,72], offset:-3, instruction:'主声部突出，伴奏避开主声部的重音'}],
    ['推进', ['活跃', '有动感'], {velocity:[62,88], offset:4, instruction:'突出持续脉搏'}],
    ['强烈', ['高能', '爆发'], {velocity:[72,105], offset:8, instruction:'高力度优先给重拍和句尾'}]
  ],
  motion:[
    ['留白', ['稀疏', '舒展'], '主旋律每小节约 1–3 个起音，至少两小节各留一拍'],
    ['匀速', ['稳定脉搏', '直拍'], '主脉搏在拍点上，弱拍补充'],
    ['摇摆', ['轻摆', '摇曳'], '弱位八分音符延后约 30 ticks，强拍和段落边界稳定'],
    ['切分', ['反拍', '错拍'], '每小节 1–2 个弱位重音，切分集中在一个声部']
  ],
  space:[
    ['近场', ['贴近', '亲密'], '主声部在中音区，伴奏力度更轻，减少背景长音'],
    ['远景', ['辽阔', '空旷'], '低、高声部拉开音区，中音区留白，背景可持续'],
    ['分层', ['远近', '纵深'], '一个清晰前景，另一个更轻、更疏的背景，可交替回应'],
    ['清透', ['通透', '干净'], '优先 2–3 个角色，少用同时起音和长时间叠层']
  ],
  texture:[
    ['木质', ['原声', '拨弦'], {presets:['gm-nylon-guitar','gm-piano','gm-clarinet'], instruction:'突出拨弦和触键'}],
    ['温暖', ['圆润', '柔厚'], {presets:['gm-electric-piano','gm-49','gm-warm-pad'], instruction:'中低音区，多用连奏'}],
    ['颗粒', ['粗粝', '织物感'], {presets:['gm-nylon-guitar','gm-piano','gs-kit-40'], instruction:'短促拨弦、键击或少量轻打击，保留间隙'}],
    ['冷亮', ['清冷', '冰感'], {presets:['gm-vibraphone','gm-73','gm-92'], instruction:'中高音短句、低频支撑和较疏的起音'}]
  ]
}

const families = [
  {name:'钢琴抒情', aliases:['钢琴独奏','抒情钢琴','piano ballad'], bpm:[55,82,68],
    lead:['gm-piano'], backing:[], roles:'钢琴主奏，分解和弦或稀疏柱式，可独奏', harmony:'开放配音，可用 add9 或 sus4'},
  {name:'原声流行', aliases:['民谣','acoustic pop','folk pop'], bpm:[72,110,92],
    lead:['gm-nylon-guitar','gm-25'], backing:['gm-upright-bass','gs-kit-40'], roles:'指弹或扫弦、原声贝斯低音落点，轻打击可选', harmony:'开放三和弦与共同音'},
  {name:'经典流行', aliases:['流行','pop','classic pop'], bpm:[90,126,108],
    lead:['gm-piano','gm-27'], backing:['gm-33','gm-standard-kit'], roles:'钢琴或清音吉他、指弹贝斯、标准鼓，拍点清楚，旋律重复和回应', harmony:'清晰的功能和声与句尾变化'},
  {name:'Soul/R&B', aliases:['soul','r&b','rnb','灵魂乐','节奏布鲁斯'], bpm:[66,102,84],
    lead:['gm-electric-piano'], backing:['gm-33','gm-standard-kit'], roles:'电钢琴、指弹贝斯，松动的鼓点和短切分', harmony:'优先七和弦、九和弦'},
  {name:'Dance Pop/House', aliases:['dance pop','house','舞曲','浩室'], bpm:[108,130,120],
    lead:[], backing:['gm-synth-bass','gs-kit-26'], roles:'四拍底鼓、反拍镲、短合成贝斯，起音与休止提供呼吸感', harmony:'短循环支撑律动，换和弦时避免加重织体'},
  {name:'Lo-fi', aliases:['lofi','lo fi','低保真'], bpm:[62,92,76],
    lead:['gm-electric-piano','gm-vibraphone'], backing:['gm-upright-bass','gs-kit-40'], roles:'电钢琴或颤音琴、柔和低音、稀疏鼓点与轻微错位', harmony:'慢和声变化，柔和延伸音'}
]

const variations = [
  {name:'主奏与留白', offset:0, rhythm:'主奏落在清晰拍点，句尾留空',
    harmony:'拉长和声支撑，同一配音跨拍持续', lead:'短旋律居前', backing:'长配音支撑，减少起音'},
  {name:'低音与律动', offset:-6, rhythm:'低音先构成两小节可辨短型，主奏用短句错开回应',
    harmony:'保留可回到起点的低音落点，和声简洁', lead:'短句回应低音', backing:'低声部先领奏，轻打击只标关键拍'},
  {name:'和声推进', offset:6, rhythm:'第二或第四小节改变和声节奏',
    harmony:'用内声或低音连线体现换和弦', lead:'保留短动机', backing:'让内声或低音的级进清楚可听'},
  {name:'声部对话', offset:3, rhythm:'错开问答起音，避免问答同拍堆叠',
    harmony:'简化伴奏和声，让出换句位置', lead:'两个音区或音色交替问答', backing:'在问答间隙用少量和声承托'}
]

const registers = {
  近场:{leadMidi:[55,74], backingMidi:[40,59]},
  远景:{leadMidi:[72,91], backingMidi:[36,52]},
  分层:{leadMidi:[60,81], backingMidi:[42,64]},
  清透:{leadMidi:[62,84], backingMidi:[43,60]}
}

const normalize = value => value.normalize('NFKC').toLowerCase()
const negated = /(?:没有|并非|不是|不要|避免|缺乏|不太|不够|不带|不|无)[\p{L}\s]{0,8}$/u
const boundary = /[，、。；！？,.!?:;：]|但是|而是|不过|却|以及/u

function hits(value, entries) {
  const matches = []
  const normalized = normalize(value)
  for (const [tag, aliases] of entries) {
    for (const phrase of [tag, ...aliases]) {
      const term = normalize(phrase)
      for (let pos = normalized.indexOf(term); pos >= 0; pos = normalized.indexOf(term, pos + term.length)) {
        if (/^[a-z]/.test(term) && /[a-z]/.test(normalized[pos-1] ?? '')) continue
        if (/[a-z]$/.test(term) && /[a-z]/.test(normalized[pos+term.length] ?? '')) continue
        if (negated.test(normalized.slice(0,pos).split(boundary).at(-1))) continue
        matches.push({tag, term:term.length, pos, phrase:normalized.length === value.length ? value.slice(pos,pos+term.length) : phrase})
      }
    }
  }
  return matches.sort((a,b) => b.term - a.term || a.pos - b.pos).reduce((accepted, match) => {
    if (!accepted.some(item => match.pos < item.pos + item.term && item.pos < match.pos + match.term))
      accepted.push(match)
    return accepted
  }, [])
}

export function matchTags(intent = {}) {
  const priorities = {motion:'groove', space:'moodTags', texture:'timbreTags'}
  const fields = ['moodTags','timbreTags','groove']
  return Object.fromEntries(Object.entries(vocabulary).map(([dimension, entries]) => {
    if (dimension === 'energy' && [1,2,3,4,5].includes(intent.energy))
      return [dimension, {tag:entries[Math.min(intent.energy,4)-1][0], field:'energy', phrase:intent.energy, ruleVersion}]
    const first = priorities[dimension]
    for (const tier of [[first].filter(Boolean), fields.filter(field => field !== first), ['summary']]) {
      const matches = tier.flatMap(field => [intent[field]].flat().filter(value => typeof value === 'string')
        .flatMap(value => hits(value,entries).map(match => ({...match,field}))))
      if (!matches.length) continue
      if (new Set(matches.map(match => match.tag)).size > 1) break
      const {tag, field, phrase} = matches.sort((a,b) => b.term-a.term)[0]
      return [dimension, {tag, field, phrase, ruleVersion}]
    }
    return [dimension,null]
  }))
}

export function namedFamilies(text) {
  if (typeof text !== 'string') return []
  return [...new Set(hits(text,families.map(family => [family.name,family.aliases])).map(match => match.tag))]
}

function familyOrder(intent, tags) {
  const choices = [
    ...namedFamilies(intent.style).map(name => families.findIndex(family => family.name === name)),
    ...(tags.energy?.tag === '强烈' && tags.motion?.tag === '匀速' ? [4] : []),
    ...(['切分', '摇摆'].includes(tags.motion?.tag) ? [3] : []),
    ...(tags.texture?.tag === '颗粒' ? [5] : []),
    ...(tags.texture?.tag === '木质' ? [1] : []),
    ...(tags.energy?.tag === '安静' || tags.motion?.tag === '留白' ? [0] : []),
    2, 0, 1, 3, 4, 5
  ]
  return [...new Set(choices)].map(index => families[index])
}

export function validateConstraints({bpm, timbreId} = {}, catalog) {
  if (bpm != null && (!Number.isInteger(bpm) || bpm < 40 || bpm > 240))
    throw new Error('指定 BPM 须为 40–240 的整数。')
  if (timbreId && !catalog.byId.has(timbreId)) throw new Error('必用音色不在当前目录中。')
}

const rule = (dimension, tag) => vocabulary[dimension].find(entry => entry[0] === tag?.tag)?.[2]
const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

export function compileRules(intent = {}, catalog, constraints = {}, alternate) {
  validateConstraints(constraints, catalog)
  const tags = matchTags(intent)
  const order = familyOrder(intent, tags)
  const range = intent.tempoBpmRange
  const unshown = alternate && order.filter(item => !alternate.families.includes(item.name))
  const fitsTempo = item => {
    const [minimum,maximum] = item.bpm
    return constraints.bpm != null ? constraints.bpm >= minimum && constraints.bpm <= maximum
      : !range || range.max >= minimum && range.min <= maximum
  }
  const family = unshown?.find(fitsTempo) ?? unshown?.[0] ?? order[0]
  const [familyMin, familyMax, center] = family.bpm
  const overlap = range && [Math.max(familyMin,range.min), Math.min(familyMax,range.max)]
  const [min,max] = overlap ? (overlap[0] <= overlap[1] ? overlap : [range.min,range.max]) : [familyMin,familyMax]
  const energy = rule('energy',tags.energy)
  const target = clamp(center + (range ? 0 : energy?.offset ?? 0),min,max)
  const mode = intent.harmonyCharacter ?? ''
  const modes = hits(mode, [['大调',['major']],['小调',['minor']]])
  const harmony = modes.length && new Set(modes.map(match => match.tag)).size === 1
    ? '保留' + modes[0].tag + '色彩。'
    : '用开放配音保留调式弹性。'
  const texture = rule('texture',tags.texture)
  const motion = rule('motion',tags.motion)
  const selected = values => [...new Set(values)].filter(timbreId => catalog.byId.has(timbreId))
  const density = {sparse:'整体减少起音，保留呼吸', medium:'整体起音疏密适中', dense:'整体起音偏密，分散到不同声部'}[intent.rhythmicDensity]
  const usedGrooves = alternate?.grooves ?? []
  const alternateGroove = alternate && ['持续拍点','单声部切分','轻摆脉搏','疏起音'].find(value =>
    !usedGrooves.includes(family.name + '/' + value))
  return variations.map(({name,offset,rhythm,harmony:variationHarmony,lead,backing},index) => ({
    id:slots[index], slot:index+1, name, ruleVersion, family:family.name, tags,
    bpm:constraints.bpm ?? clamp(target + offset,min,max),
    roles:{family:family.roles, lead, backing},
    register:registers[tags.space?.tag] ?? {leadMidi:[57,81],backingMidi:[40,62]},
    leadPresets:selected([...(texture?.presets ?? []), ...family.lead]),
    backingPresets:selected(family.backing),
    registerAndLayers:[rule('space',tags.space) ?? '以音区与力度分出前后景', texture?.instruction].filter(Boolean).join('。'),
    harmony:[harmony, mode, family.harmony, variationHarmony].filter(Boolean).join(' '),
    velocityRange:energy?.velocity ?? null,
    dynamics:energy?.instruction ?? '主辅力度有层次',
    onsetAndRests:[density && density + '（整体疏密优先）', rhythm, alternateGroove ? '改用' + alternateGroove : motion].filter(Boolean).join('。'),
    ...(alternateGroove ? {newGroove:alternateGroove} : {}),
    requiredTimbreId:constraints.timbreId ?? null
  }))
}

export function similarDirections(reference, catalog) {
  const roles = reference.candidate.tracks.map(track => ({...track, kind:catalog.byId.get(track.timbreId)?.kind}))
  const hasDrums = roles.some(track => track.kind === 'percussion')
  const hasBass = roles.some(track => /bass|贝斯|低音/i.test(track.role + ' ' + track.timbreId))
  return [
    hasDrums ? '改变鼓件落点和重音' : '改变伴奏脉搏或主奏下方的律动',
    '改变和声配音、内声或和弦落点',
    hasBass ? '改变贝斯动机和休止' : '改变最低声部的进行和休止',
    '改变旋律轮廓、句尾或起音'
  ].map((variation,index) => ({
    id:slots[index], slot:index+1, family:reference.instruction.family, focus:variation,
    preserve:'保留参照的家族、主要音色职责及整体听感。其余三个维度尽量保留。'
  }))
}

// Track order, gain, titles and tempo do not make an event pattern new.
export function fingerprint(candidate) {
  return JSON.stringify(candidate.tracks.map(track => JSON.stringify(track.events.map(note =>
    [note.startTick, note.durationTicks, note.midi]).sort((a,b) =>
    a[0]-b[0] || a[1]-b[1] || a[2]-b[2]))).sort())
}
