import {duration,hash,loopEnd,now,renderVersion} from '../score.js?v=3'
import {trainingSlots} from './plans.js?v=2'

export const trainingGainCap = 20
export const slotsFor = record => record.arms.rules.requestedSlots ?? trainingSlots
const boundaryTarget = reading => Math.min(-18,reading.loudness-2-reading.peak,
  reading.loudness-(reading.preGainDb ?? 0)+trainingGainCap)

export function clipTrainingTails(candidate,slot) {
  const repairs = []
  for (const {timbreId,events} of candidate.tracks ?? []) {
    for (const note of Array.isArray(events) ? events : []) {
      const {startTick,durationTicks,midi} = note ?? {}
      const oldEndTick = startTick+durationTicks
      if (!Number.isInteger(startTick) || startTick<0 || startTick>=loopEnd ||
        !Number.isSafeInteger(durationTicks) || !Number.isSafeInteger(oldEndTick) || oldEndTick<=loopEnd) continue
      note.durationTicks = loopEnd-startTick
      repairs.push({slot,timbreId,midi,startTick,oldEndTick,endTick:loopEnd})
    }
  }
  return repairs
}

// Earlier complete rounds keep their published IDs and original mix cache.
export function trainingClips(record) {
  const arm = record.arms.rules
  if (record.training.playable) return slotsFor(record).flatMap(slot=>{
    const entry = record.training.playable[slot]
    return entry ? [entry] : []
  })
  if (record.status !== 'ready' || !arm.job) return []
  return arm.job.listening.flatMap(item=>{
    const audio = arm.audio?.find(clip=>clip.id===item.id)
    return audio ? [{...audio,slot:slotsFor(record)[item.arrangementIndex],label:item.label,
      candidate:arm.job.score.candidates[item.arrangementIndex],job:arm.job,targetLufs:record.targetLufs}] : []
  })
}

async function singletonJob(record,slot,candidate) {
  const id = record.id+'-'+slot
  const score = {schemaVersion:1,catalogVersion:record.configuration.catalogVersion,candidates:[candidate]}
  const candidateId = await hash(JSON.stringify([id,score.catalogVersion,0,candidate]))
  const label = 'ABCDEFGH'[slotsFor(record).indexOf(slot)]
  return {id,score,listening:[{id:candidateId,label,arrangementIndex:0}],attempt:record.attempt,renderVersion}
}

export async function renderTrainingSlots(record,wanted,render,report,update) {
  const arm = record.arms.rules
  const playable = record.training.playable ??= {}
  const renderIssues = record.training.renderIssues ??= {}
  const pending = wanted.filter(slot=>arm.slots[slot] && !playable[slot])
  const jobs = new Map()
  const mark = async (slot,phase,message,started) => {
    record.training.renderEvents ??= []
    record.training.renderEvents.push({slot,phase,at:now(),...(message ? {error:message} : {}),durationMs:duration(started)})
    await report()
  }
  for (const slot of pending) {
    const job = await singletonJob(record,slot,arm.slots[slot])
    jobs.set(slot,job)
    if (arm.measurements[slot]) continue
    record.phase = `测量候选 ${job.listening[0].label} 的响度`
    await report()
    for (let attempt=0; attempt<2; attempt++) {
      const started = performance.now()
      try {
        const [reading] = await render(job,update,record.id,{measureOnly:true,maxGainDb:trainingGainCap})
        if (reading?.error || !Number.isFinite(reading?.loudness) || !Number.isFinite(reading?.peak)) {
          arm.issues[slot] = reading?.error ?? '没有可用的响度测量。'
          delete arm.slots[slot]
          delete renderIssues[slot]
          await mark(slot,'measure',arm.issues[slot],started)
          break
        }
        arm.measurements[slot] = reading
        delete renderIssues[slot]
        await mark(slot,'measure',null,started)
        break
      } catch (error) {
        renderIssues[slot] = error.message
        await mark(slot,'measure',error.message,started)
      }
    }
  }
  const measured = Object.values(arm.measurements)
  if (measured.length) record.targetLufs ??= Math.min(...measured.map(boundaryTarget))
  for (const [slot,job] of jobs) {
    if (!arm.measurements[slot]) continue
    const targetLufs = Math.min(record.targetLufs,boundaryTarget(arm.measurements[slot]))
    const {id,label} = job.listening[0]
    record.phase = `合成候选 ${label} 的 MP3`
    await report()
    for (let attempt=0; attempt<2; attempt++) {
      const started = performance.now()
      try {
        const [clip] = await render(job,update,record.id,{targetLufs,maxGainDb:trainingGainCap})
        if (clip?.id !== id || !clip.audio?.size) throw new Error('未生成可播放的音频。')
        playable[slot] = {id,label,slot,job,targetLufs,candidate:arm.slots[slot],render:clip.render,audioSha256:clip.audioSha256}
        delete renderIssues[slot]
        await mark(slot,'encode',null,started)
        break
      } catch (error) {
        renderIssues[slot] = error.message
        await mark(slot,'encode',error.message,started)
      }
    }
  }
}
