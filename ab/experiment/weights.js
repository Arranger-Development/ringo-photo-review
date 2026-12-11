import {hash} from '../../score.js'

export const weightFeatureVersion = 'score-features-v1'
export const weightFeatureNames = Object.freeze(['timbreFit','tempoFit','densityFit'])
export const weightFileLimit = 64 * 1024

const profileFields = ['schemaVersion','weightsId','featureVersion','weights']
const neutral = 0.5

function exactFields(value, names) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value,name))
}

export async function parseWeights(text) {
  if (typeof text !== 'string' || new TextEncoder().encode(text).byteLength > weightFileLimit)
    throw new Error('权重文件须为 64 KB 以内的 JSON。')
  let profile
  try { profile = JSON.parse(text.replace(/^\uFEFF/u,'')) }
  catch { throw new Error('无法读取权重 JSON。') }
  if (!exactFields(profile,profileFields) || profile.schemaVersion !== 1 ||
    typeof profile.weightsId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(profile.weightsId))
    throw new Error('权重 JSON 需包含 schemaVersion 1、weightsId、featureVersion 和 weights。')
  if (profile.featureVersion !== weightFeatureVersion)
    throw new Error('当前支持的权重特征版本是 ' + weightFeatureVersion + '。')
  if (!exactFields(profile.weights,weightFeatureNames) ||
    !weightFeatureNames.every(name => Number.isFinite(profile.weights[name]) && profile.weights[name] >= 0) ||
    !weightFeatureNames.some(name => profile.weights[name] > 0))
    throw new Error('权重须包含 timbreFit、tempoFit、densityFit，且至少一个为正数，其余为非负有限数字。')
  return {...profile, sha256:await hash(text)}
}

// These families use MIDI program numbers from the selected catalog tones. A
// candidate's title, direction and claimed role carry no weight in this feature.
const within = (value, min, max) => value >= min && value <= max
const synthProgram = program => [38,39,50,51,54,62,63].includes(program) || within(program,80,103)
const timbreFamilies = [
  {tags:/合成(?:器|贝斯)|电子(?:鼓|音色|合成)|\b(?:synth(?:esizer| bass)?|pads?|drum machine)\b/iu,
    style:/合成器浪潮|电子(?:舞曲|音乐|乐)|\b(?:synthwave|retrowave|synthpop|electronic|techno|house|edm)\b/iu,
    includesPercussion:true, matches:({kind,midiProgram,name}) => kind === 'pitched' ? synthProgram(midiProgram)
      : /808|909|electronic|dance|tr.?8/i.test(name ?? '')},
  {tags:/电钢琴|\belectric piano\b/iu, matches:({midiProgram}) => [2,4,5].includes(midiProgram)},
  {tags:/尼龙弦?|钢弦|原声吉他|民谣吉他|\b(?:acoustic guitar|nylon|steel string)\b/iu,
    style:/原声流行|民谣|\b(?:acoustic pop|folk pop)\b/iu,
    matches:({midiProgram}) => within(midiProgram,24,25)},
  {tags:/吉他|\bguitars?\b/iu, matches:({midiProgram}) => within(midiProgram,24,31)},
  {tags:/小提琴|中提琴|大提琴|弦乐|\b(?:strings|violin|viola|cello)\b/iu,
    matches:({midiProgram}) => within(midiProgram,40,51)},
  {tags:/木管|长笛|单簧管|双簧管|\b(?:woodwind|flute|clarinet|oboe)\b/iu,
    matches:({midiProgram}) => within(midiProgram,68,79)},
  {tags:/原声钢琴|古典钢琴|\b(?:acoustic piano|grand piano)\b/iu,
    style:/钢琴抒情|钢琴独奏|\bpiano ballad\b/iu,
    matches:({midiProgram}) => [0,1,3].includes(midiProgram)},
  {tags:/颤音琴|钟琴|钢片琴|木琴|\b(?:vibraphone|glockenspiel|celesta|xylophone)\b/iu,
    matches:({midiProgram}) => [8,9,10,11,12,13].includes(midiProgram)}
]

function timbreFit(timbreIds, intent, catalog) {
  const tags = (intent.timbreTags ?? []).map(tag => tag.normalize('NFKC'))
  const style = intent.style?.normalize('NFKC') ?? ''
  const expected = timbreFamilies.filter(family =>
    tags.some(tag => family.tags.test(tag)) || family.style?.test(style))
  const tones = timbreIds.map(id => catalog.byId.get(id)).filter(Boolean)
  if (!expected.length || !tones.length) return neutral
  return expected.filter(family => tones.some(tone =>
    (family.includesPercussion || tone.kind === 'pitched') && family.matches(tone))).length / expected.length
}

function fitRange(value, min, max, falloff) {
  return Math.max(0, 1 - Math.max(0,min-value,value-max)/falloff)
}

function tempoFit(bpm, intent) {
  const {min,max} = intent.tempoBpmRange ?? {}
  if (![bpm,min,max].every(Number.isFinite) || min > max) return neutral
  return fitRange(bpm,min,max,24)
}

const densityRanges = {sparse:[1,4], medium:[5,8], dense:[9,Infinity]}

function densityFit(onsetsPerBar, intent) {
  const range = densityRanges[intent.rhythmicDensity]
  if (!Array.isArray(range) || !Number.isFinite(onsetsPerBar) || onsetsPerBar <= 0) return neutral
  return fitRange(onsetsPerBar,...range,6)
}

export function scoreFeatures(candidate,intent,catalog) {
  const tracks = (candidate.tracks ?? []).filter(track => track.events?.length)
  // A chord or layered attack on the same tick counts as one onset.
  const starts = new Set(tracks.flatMap(track => track.events.map(event => event.startTick)))
  const onsetsPerBar = Number.isInteger(candidate.barCount) && candidate.barCount > 0 ? starts.size/candidate.barCount : 0
  return {
    timbreFit:timbreFit(tracks.map(track=>track.timbreId),intent,catalog),
    tempoFit:tempoFit(candidate.bpm,intent),
    densityFit:densityFit(onsetsPerBar,intent)
  }
}

export function plannedFeatures(direction,intent,catalog) {
  return {
    timbreFit:timbreFit(direction.timbreIds,intent,catalog),
    tempoFit:tempoFit(direction.plannedBpm,intent),
    densityFit:densityFit(direction.plannedOnsetsPerBar,intent)
  }
}

export function rankCandidates(candidates, intent, catalog, profile) {
  // Scaling first keeps legal finite weights from overflowing when summed.
  const greatest = Math.max(...weightFeatureNames.map(name => profile.weights[name]))
  const weights = weightFeatureNames.map(name => profile.weights[name]/greatest)
  const weightTotal = weights.reduce((sum,weight) => sum + weight,0)
  return candidates.map((candidate,index) => {
    const features = scoreFeatures(candidate,intent,catalog)
    const score = weightFeatureNames.reduce((sum,name,i) =>
      sum + features[name]*weights[i],0)/weightTotal
    return {index,score,features}
  }).sort((a,b) => b.score-a.score || a.index-b.index)
}
