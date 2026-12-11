import {checkCandidate,hash,hashPattern,id,loadSpecs,mimeTypes,normalizeModelScore,now,
  photoIdPattern,photoLimit,renderVersion,validatePhoto} from '../score.js?v=3'
import {checkFreeArrangement} from '../ab/experiment/composition.js?v=17'
import {all,get,photoKey,put,putMany} from '../storage.js?v=3'
import {sanitize} from '../diagnostics.js?v=2'
import {openZip} from '../zip.js'
import {trainingClips,trainingGainCap} from './playback.js?v=1'
import {ratingValue} from './rating-card.js?v=1'

export const trainingReviewFormat = 'ringo-training-review'
const resultsFormat = 'ringo-training-review-results'
const externalScope = 'weight-training-external-v1'
const json = value => new Blob([JSON.stringify(value,null,2)+'\n'],{type:'application/json'})
const readJson = async (zip,path,limit = 8*1024*1024) => JSON.parse(await (await zip.read(path,limit)).text())
const photoPath = sha => 'photos/'+sha+'/photo'
const roundPath = roundId => 'rounds/'+roundId+'.json'
const validTarget = value => Number.isFinite(value) && value >= -120 && value <= 0
const validId = value => typeof value === 'string' && photoIdPattern.test(value)
const validHash = value => typeof value === 'string' && hashPattern.test(value)

export async function* trainingReviewEntries(rounds,secret) {
  const roots = new Map(rounds.filter(round=>round.photo).map(round=>[round.id,round]))
  const indices = []
  const photos = new Map()
  const numbers = new Map()
  const packId = id()
  for (const round of rounds) {
    const root = roots.get(round.training.photoId)
    if (!root) continue
    const ordinal = (numbers.get(root.id) ?? 0)+1
    numbers.set(root.id,ordinal)
    const clips = trainingClips(round)
    if (!clips.length) continue
    const {photoSha256,mimeType,name} = root
    const {soundfontSha256,catalogVersion,renderVersion} = round.configuration
    photos.set(photoSha256,root)
    indices.push({roundId:round.id,ordinal,photoSha256,mimeType,name:redactedName(name,secret),createdAt:round.createdAt})
    const candidates = clips.map(clip=>({
      id:clip.id,label:clip.label,targetLufs:clip.targetLufs,sourceJobId:clip.job.id,
      sourceIndex:clip.job.listening.find(item=>item.id===clip.id).arrangementIndex,
      score:clip.candidate
    }))
    yield [roundPath(round.id),json({roundId:round.id,soundfontSha256,catalogVersion,renderVersion,
      maxGainDb:trainingGainCap,candidates}),true]
  }
  if (!indices.length) throw new Error('合成至少一套可听音频后再下载评审 ZIP。')
  for (const [sha,root] of photos) yield [photoPath(sha),root.photo]
  yield ['ringo.json',json({format:trainingReviewFormat,schemaVersion:1,packId,exportedAt:now(),rounds:indices}),true]
}

function redactedName(name,secret) {
  return sanitize(String(name ?? '照片').slice(0,255),secret)
}

export async function importTrainingReview(zip,name,manifest) {
  if (manifest.schemaVersion!==1 || !validId(manifest.packId) ||
    !Array.isArray(manifest.rounds) || !manifest.rounds.length || manifest.rounds.length>5000 ||
    manifest.rounds.some(item=>!item || !validId(item.roundId) || !validHash(item.photoSha256) ||
      !mimeTypes.includes(item.mimeType) || typeof item.name!=='string' || item.name.length>255 ||
      !Number.isInteger(item.ordinal) || item.ordinal<1 || !Number.isFinite(Date.parse(item.createdAt))) ||
    new Set(manifest.rounds.map(item=>item.roundId)).size !== manifest.rounds.length)
    throw new Error('训练评审包的轮次或照片索引无效。')
  const existing = await get('decks',manifest.packId)
  if (existing) return existing
  const {catalog} = await loadSpecs()
  const photos = new Map()
  const jobs = []
  for (const index of manifest.rounds) {
    let photo = photos.get(index.photoSha256)
    if (!photo) {
      photo = new Blob([await zip.read(photoPath(index.photoSha256),photoLimit)],{type:index.mimeType})
      await validatePhoto(photo)
      if (await hash(photo)!==index.photoSha256) throw new Error(index.name+' 的照片校验失败。')
      photos.set(index.photoSha256,photo)
    } else if (photo.type!==index.mimeType) throw new Error(index.name+' 的照片格式不一致。')
    const entry = await readJson(zip,roundPath(index.roundId))
    const candidates = entry?.candidates
    if (entry?.roundId!==index.roundId || entry.renderVersion!==renderVersion ||
      entry.soundfontSha256!==catalog.soundfontSha256 || entry.catalogVersion!==catalog.catalogVersion ||
      entry.maxGainDb!==trainingGainCap || !Array.isArray(candidates) || candidates.length<1 || candidates.length>4 ||
      candidates.some(item=>!item || !validHash(item.id) || typeof item.label!=='string' || !/^[A-D]$/.test(item.label) ||
        !validTarget(item.targetLufs) || typeof item.sourceJobId!=='string' || !/^[0-9a-f]{32}(?:-D[1-4])?$/.test(item.sourceJobId) ||
        !Number.isInteger(item.sourceIndex) || item.sourceIndex<0 || item.sourceIndex>3 ||
        !item.score || !Array.isArray(item.score.tracks)) ||
      new Set(candidates.map(item=>item.id)).size!==candidates.length ||
      new Set(candidates.map(item=>item.label)).size!==candidates.length)
      throw new Error(index.name+' 的训练编配或音源版本无效。')
    const listening = []
    const score = {schemaVersion:1,catalogVersion:entry.catalogVersion,candidates:[]}
    for (const [i,item] of candidates.entries()) {
      const expected = await hash(JSON.stringify([item.sourceJobId,entry.catalogVersion,item.sourceIndex,item.score]))
      if (item.id!==expected) throw new Error(index.name+' 的候选校验失败。')
      const single = {schemaVersion:1,catalogVersion:entry.catalogVersion,candidates:[item.score]}
      normalizeModelScore(single,1,{trim:false,allowCompact:false})
      checkCandidate(item.score,catalog)
      checkFreeArrangement(item.score)
      score.candidates.push(item.score)
      listening.push({id:item.id,label:item.label,arrangementIndex:i,targetLufs:item.targetLufs})
    }
    jobs.push({id:index.roundId,name:index.name,round:index.ordinal,createdAt:index.createdAt,
      photoSha256:index.photoSha256,photo,renderVersion,score,listening,phase:'queued',trainingReview:true})
  }
  const deck = {id:manifest.packId,name,photos:jobs.map(job=>job.id),trainingReview:true,
    skipped:0,selected:0,importedAt:now()}
  await putMany('photos',jobs.map(job=>[photoKey(deck.id,job.id),job]))
  await put('decks',deck.id,deck)
  return deck
}

export async function* trainingFeedbackEntries(deck,ratings) {
  if (!ratings.length) throw new Error('请先保存评分。')
  const rows = ratings.flatMap(record=>Object.entries(record.candidates).map(([candidateId,row])=>({
    candidateId,roundId:record.photoId,raterId:record.reviewerId,reviewerName:record.raterId,
    savedAt:row.savedAt,...ratingValue(row)
  })))
  yield ['ringo.json',json({format:resultsFormat,schemaVersion:1,packId:deck.id,exportedAt:now()}),true]
  yield ['ratings.json',json(sanitize(rows)),true]
}

export function loadExternalTrainingRatings() {
  return all('ratings').then(rows=>rows.filter(row=>row?.scope===externalScope))
}

export async function importTrainingFeedback(file,rounds) {
  const zip = await openZip(file)
  const manifest = await readJson(zip,'ringo.json',128*1024)
  if (manifest.format!==resultsFormat || manifest.schemaVersion!==1 || !validId(manifest.packId))
    throw new Error('请选择从「批量听评」导出的训练评审结果 ZIP。')
  const rows = await readJson(zip,'ratings.json',32*1024*1024)
  if (!Array.isArray(rows) || !rows.length) throw new Error('结果 ZIP 内没有已保存的评分。')
  const source = new Map(rounds.map(round=>[round.id,new Set(trainingClips(round).map(clip=>clip.id))]))
  for (const row of rows) {
    if (!row || !validId(row.roundId) || !validHash(row.candidateId) || !validHash(row.raterId) ||
      typeof row.reviewerName!=='string' || row.reviewerName.length>100 || !Number.isFinite(Date.parse(row.savedAt)))
      throw new Error('评审结果的身份、候选编号或时间无效。')
    ratingValue(row)
  }
  const merge = async () => {
    const changes = new Map()
    let duplicate = 0
    let unknown = 0
    for (const row of rows) {
      if (!source.get(row.roundId)?.has(row.candidateId)) { unknown++; continue }
      const key = JSON.stringify([externalScope,row.raterId,row.candidateId])
      const prior = changes.get(key) ?? await get('ratings',key)
      if (prior && Date.parse(prior.savedAt)>=Date.parse(row.savedAt)) { duplicate++; continue }
      changes.set(key,sanitize({scope:externalScope,packId:manifest.packId,roundId:row.roundId,
        candidateId:row.candidateId,reviewerId:row.raterId,reviewerName:row.reviewerName,
        savedAt:row.savedAt,...ratingValue(row)}))
    }
    await putMany('ratings',[...changes])
    return {added:changes.size,duplicate,unknown}
  }
  return typeof navigator === 'object' && navigator.locks ? navigator.locks.request(externalScope,merge) : merge()
}
