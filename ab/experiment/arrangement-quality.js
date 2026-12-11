import {checkCandidate} from '../../score.js?v=3'
import {checkFreeArrangement} from './composition.js?v=12'

export const qualityPassVersion = 'arrangement-quality-1'
export const evidencePrompt = `观察照片，只给可核对的视觉事实和对应的音乐写法。选两三个有辨识度的特征，例如构图与留白、重复与变化、前后距离和动静关系。将事实转成可以写进谱面的起音、停顿、远近层次或乐句关系。给出两个可选方向。题材和地点只在有清楚证据时描述，保持音色选择开放。只输出符合 Schema 的 JSON。`
export const qualityPrompt = `
结合 photoIntent 和 sceneEvidence。每套从一个可核对的观察出发，用乐句、节奏、音区或声部关系实际呈现。direction 简述听得见的对应处理。四轨均由你编写，角色和音色自由选择。让核心想法可辨认，其他声部用位置、力度或音区让出空间。检查重拍与延音的上下声部关系，保留有归宿的紧张感。
leadTrackIndex 标出最需要听清的主声部索引，从 0 开始。没有明确主声部时填 null。`

export function addQualitySchema(schema) {
  const candidate = schema.$defs.candidate
  candidate.required.push('leadTrackIndex')
  candidate.properties.leadTrackIndex = {type:['integer','null'],minimum:0,maximum:3}
}

const pitched = (track,catalog) => {
  const timbre = catalog.byId.get(track.timbreId)
  return timbre?.kind === 'pitched' && timbre.midiBank < 120 && timbre.midiProgram < 120
}
const overlapTicks = (a,b) => Math.min(a.startTick+a.durationTicks,b.startTick+b.durationTicks) -
  Math.max(a.startTick,b.startTick)

export function lowClashes(candidate,catalog) {
  const lows = candidate.tracks.flatMap((track,trackIndex) => pitched(track,catalog)
    ? track.events.map((event,eventIndex) => ({...event,trackIndex,eventIndex})).filter(event => event.midi <= 54)
    : [])
  const conflicts = []
  for (const [index,first] of lows.entries()) {
    for (const second of lows.slice(index+1)) {
      if (first.trackIndex === second.trackIndex || Math.abs(first.midi-second.midi) !== 1) continue
      const overlap = overlapTicks(first,second)
      if (overlap >= candidate.ticksPerBeat) conflicts.push({first,second,overlap})
    }
  }
  return conflicts.sort((a,b) => b.overlap-a.overlap || a.first.startTick-b.first.startTick)
}

function heldLeadOverBass(candidate,leadIndex,catalog) {
  const lead = candidate.tracks[leadIndex]
  if (!lead || !pitched(lead,catalog)) return []
  const accompaniment = candidate.tracks.flatMap((track,index) => index !== leadIndex && pitched(track,catalog)
    ? track.events : [])
  const firstBeats = new Map()
  for (const note of accompaniment) {
    if (note.midi > 52 || note.startTick % candidate.ticksPerBeat !== 0) continue
    const previous = firstBeats.get(note.startTick)
    if (!previous || note.midi < previous.midi) firstBeats.set(note.startTick,note)
  }
  return [...firstBeats.values()].flatMap(bass => lead.events.filter(note => {
    const interval = Math.abs(note.midi-bass.midi)%12
    return note.startTick < bass.startTick && [1,6,11].includes(interval) &&
      overlapTicks(note,bass) >= candidate.ticksPerBeat
  }).map(note => ({tick:bass.startTick,bass:bass.midi,lead:note.midi,overlap:overlapTicks(note,bass)})))
    .sort((a,b) => a.tick-b.tick).slice(0,8)
}

function tryRegisterChange(candidate,catalog,conflicts,leadIndex) {
  for (const {first,second} of conflicts.slice(0,8)) {
    const upper = first.midi > second.midi ? first : second
    if (leadIndex == null || upper.trackIndex === leadIndex) continue
    const trial = structuredClone(candidate)
    const note = trial.tracks[upper.trackIndex].events[upper.eventIndex]
    note.midi += 12
    const overlapping = trial.tracks.flatMap((track,index) => pitched(track,catalog)
      ? track.events.filter((event,eventIndex) => (index !== upper.trackIndex || eventIndex !== upper.eventIndex) &&
        overlapTicks(note,event) >= candidate.ticksPerBeat/4) : [])
    if (overlapping.some(event => Math.abs(note.midi-event.midi) <= 1)) continue
    try {
      checkCandidate(trial,catalog)
      if (lowClashes(trial,catalog).length < conflicts.length)
        return {candidate:trial,edit:{trackIndex:upper.trackIndex,startTick:note.startTick,from:upper.midi,to:note.midi}}
    } catch { /* A failed audition leaves the original event available. */ }
  }
  return {candidate}
}

const meteredLufs = reading => Number.isFinite(reading?.loudness)
  ? reading.loudness-(reading.preGainDb ?? 0) : null
const balanceFloorDb = -11

export async function improveArrangement(candidate,leadIndex,catalog,meter) {
  const conflicts = lowClashes(candidate,catalog)
  const harmony = tryRegisterChange(candidate,catalog,conflicts,leadIndex)
  const result = {candidate:harmony.candidate,diagnostic:{leadIndex,lowClashes:conflicts.slice(0,8),
    lowClashCount:conflicts.length,heldLeadOverBass:heldLeadOverBass(candidate,leadIndex,catalog),
    harmonyEdit:harmony.edit,timbre:{status:'no_pitched_lead'}}}
  const lead = result.candidate.tracks[leadIndex]
  if (!lead || !pitched(lead,catalog)) return result
  const mixed = result.candidate
  const tone = catalog.byId.get(lead.timbreId)
  const used = new Set(mixed.tracks.map(track => track.timbreId))
  const [leadReading,bedReading] = await meter([
    {...mixed,tracks:[lead]},
    {...mixed,tracks:mixed.tracks.filter((_,index) => index !== leadIndex)}
  ])
  const leadLufs = meteredLufs(leadReading)
  const bedLufs = meteredLufs(bedReading)
  const report = {leadLufs,bedLufs,from:lead.timbreId,auditions:[]}
  result.diagnostic.timbre = report
  if (leadLufs === null || bedLufs === null) { report.status = 'unmetered'; return result }
  report.gapDb = leadLufs-bedLufs
  if (report.gapDb >= balanceFloorDb) { report.status = 'no_large_level_gap'; return result }
  const trials = []
  for (const other of catalog.timbres) {
    if (other.kind !== 'pitched' || other.midiBank >= 120 || other.midiProgram !== tone.midiProgram || used.has(other.id)) continue
    const alternate = {...lead,timbreId:other.id}
    const trial = {...mixed,tracks:mixed.tracks.map((track,index) => index === leadIndex ? alternate : track)}
    try {
      checkCandidate(trial,catalog)
      checkFreeArrangement(trial)
      trials.push({candidate:trial,alternate})
    } catch { /* The alternate must play all of the same notes. */ }
    if (trials.length === 2) break
  }
  if (!trials.length) { report.status = 'no_same_program_alternate'; return result }
  const auditions = await meter(trials.map(trial => ({...mixed,tracks:[trial.alternate]})))
  report.auditions = trials.map(({alternate},index) => ({id:alternate.timbreId,lufs:meteredLufs(auditions[index])}))
  const selected = report.auditions.reduce((best,reading,index) =>
    reading.lufs !== null && reading.lufs-leadLufs >= 3 && reading.lufs-bedLufs <= 0 &&
    (best < 0 || reading.lufs > report.auditions[best].lufs) ? index : best,-1)
  report.status = selected < 0 ? 'no_improved_alternate' : 'replaced'
  if (selected >= 0) {
    report.to = report.auditions[selected].id
    result.candidate = trials[selected].candidate
  }
  return result
}
