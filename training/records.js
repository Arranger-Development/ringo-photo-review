import {hash,now,validatePhoto} from '../score.js?v=3'
import {all,allKeys,get,put,putMany} from '../storage.js?v=3'
import {readDiagnostics,recordEvent,requestLinks,sanitize} from '../diagnostics.js?v=2'
import {archive,archiveLogs,callLogs} from '../packages.js?v=10'
import {lockConfiguration,newSelectionCase,runCase,trainingConfigurationError} from '../ab/experiment/engine.js?v=30'
import {fingerprint} from '../ab/experiment/rules.js'
import {plannedFeatures,scoreFeatures} from '../ab/experiment/weights.js?v=2'
import {requestedTrainingSlots} from './plans.js?v=2'
import {slotsFor,trainingClips} from './playback.js?v=1'
import {ratingValue,hasRating} from './rating-card.js?v=1'
import {loadExternalTrainingRatings} from './review-pack.js?v=1'

const scope = 'weight-training-v1'
const prefix = scope+'/round/'
export const roundKey = id => prefix+id
const byDate = (a,b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
export const loadRound = id => get('settings',roundKey(id))
export const saveRound = record => put('settings',roundKey(record.id),record)
export const loadRounds = async () => (await Promise.all((await allKeys('settings'))
  .filter(key => typeof key === 'string' && key.startsWith(prefix)).map(key => get('settings',key))))
  .filter(Boolean).sort(byDate)

export function needsTrainingModel(record) {
  const arm = record.arms.rules
  return !record.intention || !record.sceneRelationship || !arm.instructions ||
    (remainingPasses(record) > 0 && slotsFor(record).some(slot=>!arm.slots[slot]))
}

export function remainingPasses(record) {
  return Math.max(0,3-record.arms.rules.passes.filter(pass=>!trainingConfigurationError(
    record.calls.find(call=>call.id===pass.callId))).length)
}

export async function createRound({photo,root,earlier=[],action='initial',reference},config,specs) {
  if (!root) await validatePhoto(photo)
  const record = newSelectionCase(root?.photo ?? photo,root?.photoSha256 ?? await hash(photo),0)
  record.stage = 'scene-relationship'
  record.mode = 'training'
  record.arrangementOrder = record.blindOrder = ['rules']
  delete record.arms.current
  record.arms.rules.requestedSlots = requestedTrainingSlots(action)
  const heard = earlier.flatMap(round=>trainingClips(round).map(clip=>({round,clip})))
  const heardDirections = heard.map(({round,clip})=>({
    ...round.arms.rules.instructions.find(direction=>direction.id===clip.slot),
    heardTimbreIds:clip.candidate.tracks.map(track=>track.timbreId)
  })).slice(-24)
  record.training = {photoId:root?.id ?? record.id,action,heardDirections,
    ...(reference && {reference})}
  if (root) {
    delete record.photo
    for (const key of ['intention','intentHash','sceneRelationship','sceneRelationshipHash']) record[key] = root[key]
    record.previousFingerprints = [...new Set(heard.map(({clip})=>fingerprint(clip.candidate)))]
  }
  await lockConfiguration(record,config,{bpm:null,timbreId:null},specs)
  await saveRound(record)
  await recordEvent('browser','training_round_create','succeeded',{
    packId:record.id,photoId:record.training.photoId,photoSha256:record.photoSha256,
    action,referenceCandidateId:reference?.candidateId
  })
  return record
}

export async function runTrainingRound(round,config,specs,update) {
  const work = async () => {
    const active = await loadRound(round.id)
    if (!active) throw new Error('找不到这轮生成记录。')
    if (active.status === 'ready') return active
    const {model,endpoint} = active.configuration
    await lockConfiguration(active,{model,endpoint},active.configuration.constraints,specs)
    return runCase(active,{model,endpoint,key:config.key},specs,async record=>{
      if (record.training.playable) {
        const arm = record.arms.rules
        record.training.samples = Object.fromEntries(Object.values(record.training.playable).map(clip=>{
          const direction = arm.instructions.find(item=>item.id===clip.slot)
          return [clip.id,{
            directionId:record.id+'/'+direction.id,
            planned:plannedFeatures(direction,record.intention,specs.catalog),
            score:scoreFeatures(clip.candidate,record.intention,specs.catalog)
          }]
        }))
      }
      await saveRound(record)
    },message=>update(message,active))
  }
  return navigator.locks ? navigator.locks.request(roundKey(round.id),work) : work()
}

export function referenceFor(round,candidateId) {
  const arm = round.arms.rules
  const clip = trainingClips(round).find(item=>item.id===candidateId)
  if (!clip) throw new Error('找不到这套参照编配。')
  const direction = arm.instructions.find(item=>item.id===clip.slot)
  return {candidateId,directionId:round.id+'/'+direction.id,direction,candidate:clip.candidate,
    leadIndex:arm.foregrounds[clip.slot][0]}
}

export const loadTrainingRatings = async reviewerId => (await all('ratings'))
  .filter(row=>row?.scope === scope && row.reviewerId === reviewerId)

export async function saveTrainingRatings(round,reviewerId,changes,secret) {
  const playable = new Set(trainingClips(round).map(clip=>clip.id))
  const savedAt = now()
  const rows = [...changes].map(([candidateId,rating])=>{
    if (!playable.has(candidateId)) throw new Error('请先完成当前候选的合成。')
    return sanitize({scope,reviewerId,candidateId,roundId:round.id,photoId:round.training.photoId,
      ...ratingValue(rating),savedAt},secret)
  })
  await putMany('ratings',rows.map(row=>[JSON.stringify([scope,reviewerId,row.candidateId]),row]))
  await recordEvent('browser','rating_save','succeeded',{
    packId:round.id,photoId:round.training.photoId,candidateIds:rows.map(row=>row.candidateId),reviewerId
  })
  return rows
}

export function trainingExamples(rounds,ratings) {
  const indexed = new Map(rounds.map(round=>[round.id,round]))
  return ratings.flatMap(rating=>{
    const round = indexed.get(rating.roundId)
    const sample = round?.training.samples?.[rating.candidateId]
    return sample ? [{...rating,...sample,direction:sample.planned,photoSha256:round.photoSha256}] : []
  })
}

export async function exportTrainingRecords(rounds,ratings,profile,secret) {
  const [{events,writeFailures},audits,external] = await Promise.all([
    readDiagnostics(),all('audits'),loadExternalTrainingRatings()
  ])
  const ids = new Set(rounds.map(round=>round.id))
  const rootPath = round => 'photos/'+round.training.photoId+'/photo'
  const links = requestLinks(rounds)
  const matchingAudits = audits.filter(audit => links.has(audit.providerRequestId))
  const byRequest = new Map(matchingAudits.map(row=>[row.providerRequestId,row]))
  const rawCalls = []
  const files = []
  for (const round of rounds) {
    for (const call of round.calls) {
      const {log,files:parts} = callLogs(round,call,byRequest)
      rawCalls.push({...log,photoId:round.training.photoId,packId:round.id,photoPath:rootPath(round)})
      files.push(...parts)
    }
  }
  const json = data => new Blob([JSON.stringify(sanitize(data,secret),null,2)+'\n'],{type:'application/json'})
  async function* entries() {
    yield ['manifest.json',json({schemaVersion:1,format:scope,exportedAt:now(),
      photos:rounds.filter(round=>round.photo).map(round=>({id:round.id,path:rootPath(round),sha256:round.photoSha256})),
      casesPath:'generation-cases.json',ratingsPath:'ratings.json',logIndex:'logs/index.json'}),true]
    yield ['generation-cases.json',json(rounds.map(({photo,...round})=>({...round,photoPath:rootPath(round)}))),true]
    yield ['ratings.json',json(ratings),true]
    if (external.some(hasRating)) yield ['external-ratings.json',json(external),true]
    if (profile) yield ['weights.json',json(profile),true]
    for (const round of rounds.filter(round=>round.photo)) yield [rootPath(round),round.photo]
    yield* archiveLogs({kind:scope,rows:events.filter(event=>ids.has(event.packId)),
      audits:matchingAudits,links,rawCalls,files,writeFailures})
  }
  return archive(entries())
}
