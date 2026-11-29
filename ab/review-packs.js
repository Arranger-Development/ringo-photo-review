import {dimensions} from '../library.js'
import {archive,saveFile} from '../packages.js?v=6'
import {sanitize} from '../diagnostics.js?v=2'
import {getAudio,putAudio} from '../renderer.js?v=7'
import {get,put} from '../storage.js?v=2'
import {hash,hashPattern,id,letters,now,photoIdPattern,photoLimit,validatePhoto} from '../score.js'
import {openZip} from '../zip.js'
import {audioProfile,importBlindSamples,loadComparison,localSample,maxGainDb,pairKey,
  resultsFormat,reviewer,runKey,storeSamples} from './results.js?v=2'

const listeningFormat = 'ringo-blind-listening'
const feedbackFormat = 'ringo-blind-feedback'
const schemaVersion = 1
const groups = ['A','B']
const validId = (value,pattern = photoIdPattern) => typeof value === 'string' && pattern.test(value)
const validDate = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
const photoPath = photo => photo.type === 'image/png' ? 'photo.png' : 'photo.jpg'
const directory = id => 'comparisons/' + id + '/'
const reviewPackKey = id => 'ab-review-pack:' + id
const readJson = async (zip,path,limit = 8 * 1024 * 1024) => JSON.parse(await (await zip.read(path,limit)).text())
const json = value => new Blob([JSON.stringify(value,null,2)+'\n'],{type:'application/json'})
const metadata = format => ({format,schemaVersion,audioProfile,exportedAt:now()})
const archiveDate = () => new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date())

export async function downloadListeningPack(pairIndex) {
  let count = 0
  let skipped = 0
  async function* entries() {
    const available = []
    for (const {id} of pairIndex) {
      const comparison = await loadComparison(id)
      if (!comparison || comparison.pair.reviewOnly) continue
      const {pair,jobs} = comparison
      if (jobs.some(job => !job.listening)) { skipped++; continue }
      const audio = await Promise.all(jobs.map(job => getAudio(job,maxGainDb)))
      if (audio.some((side,index) => !side || jobs[index].listening.some(item => !side.some(track => track.id === item.id)))) {
        skipped++
        continue
      }
      const folder = directory(id)
      const photo = photoPath(pair.photo)
      yield [folder+photo,pair.photo,false]
      const state = {id, name:sanitize(pair.name), createdAt:pair.createdAt, count:pair.count,
        photo, photoSha256:jobs[0].photoSha256, groups:[]}
      for (const [index,job] of jobs.entries()) {
        const label = groups[index]
        const candidates = []
        for (const item of job.listening) {
          const track = audio[index].find(track => track.id === item.id)
          const path = label+'/'+item.label+'.mp3'
          candidates.push({id:item.id,label:item.label,path,audioSha256:track.audioSha256 ?? await hash(track.audio)})
          yield [folder+path,track.audio,false]
        }
        state.groups.push({label,jobId:job.id,candidates})
      }
      yield [folder+'comparison.json',json(state),true]
      available.push(id)
    }
    count = available.length
    if (!count) throw new Error('还没有两组都可播放的对照记录。请先打开记录等音频合成完成。')
    yield ['ringo.json',json({...metadata(listeningFormat),comparisons:available}),true]
  }
  saveFile(await archive(entries()),'Ringo-盲听试听-'+archiveDate()+'.zip')
  return {count,skipped}
}

async function readState(zip,id,folder) {
  const state = await readJson(zip,folder+'comparison.json',256*1024)
  if (state?.id !== id || !validDate(state.createdAt) || typeof state.name !== 'string' ||
    state.name.length > 255 || !validId(state.photoSha256,hashPattern) ||
    !['photo.png','photo.jpg'].includes(state.photo) || !Number.isInteger(state.count) ||
    state.count < 4 || state.count > 8 || !Array.isArray(state.groups) || state.groups.length !== 2)
    throw new Error('盲听记录索引不完整或格式错误。')
  return state
}

async function readListening(zip,state,folder) {
  const photo = new Blob([await zip.read(folder+state.photo,photoLimit)],{
    type:state.photo.endsWith('.png') ? 'image/png' : 'image/jpeg'
  })
  await validatePhoto(photo)
  if (await hash(photo) !== state.photoSha256) throw new Error('盲听照片的校验值不匹配。')
  const pairs = []
  const candidateIds = new Set()
  const sourceJobIds = new Set()
  for (const [index,source] of state.groups.entries()) {
    const label = groups[index]
    if (source?.label !== label || !validId(source.jobId) || sourceJobIds.has(source.jobId) ||
      !Array.isArray(source.candidates) || source.candidates.length !== state.count)
      throw new Error('A/B 音频清单格式错误。')
    sourceJobIds.add(source.jobId)
    const job = {id:id(),sourceJobId:source.jobId,phase:'ready',photoSha256:state.photoSha256,listening:[]}
    const audio = []
    for (const [index,item] of source.candidates.entries()) {
      const candidateLabel = letters[index]
      const path = label+'/'+candidateLabel+'.mp3'
      if (item?.label !== candidateLabel || item.path !== path || !validId(item.id,hashPattern) ||
        !validId(item.audioSha256,hashPattern) || candidateIds.has(item.id) || !zip.has(folder+path))
        throw new Error('A/B 音频文件不完整。')
      candidateIds.add(item.id)
      const mp3 = new Blob([await zip.read(folder+path,8*1024*1024)],{type:'audio/mpeg'})
      if (await hash(mp3) !== item.audioSha256) throw new Error('盲听音频的校验值不匹配。')
      job.listening.push({id:item.id,label:candidateLabel,audioSha256:item.audioSha256})
      audio.push({id:item.id,audio:mp3,audioSha256:item.audioSha256})
    }
    pairs.push({job,audio})
  }
  return {photo,pairs}
}

export async function importListeningPack(file) {
  const zip = await openZip(file)
  if (!zip.has('ringo.json')) throw new Error('请选择 Ringo 导出的盲听试听 ZIP。')
  const manifest = await readJson(zip,'ringo.json',1024*1024)
  const ids = manifest?.comparisons
  if (![listeningFormat,resultsFormat].includes(manifest?.format) ||
    manifest.schemaVersion !== schemaVersion || manifest.audioProfile !== audioProfile ||
    !Array.isArray(ids) || !ids.length || ids.some(id => !validId(id)) || new Set(ids).size !== ids.length)
    throw new Error('请选择采用 +20 dB 版本导出的盲听试听 ZIP。')
  const reviewPackId = await hash(JSON.stringify([...ids].sort()))
  const load = async () => {
    const records = []
    let skipped = 0
    for (const sourcePairId of ids) {
      const id = 'review-'+sourcePairId
      const folder = directory(sourcePairId)
      const state = await readState(zip,sourcePairId,folder)
      if (manifest.format === resultsFormat && state.groups.some(group => group?.candidates?.length !== state.count ||
        group.candidates.some(item => !item.path))) { skipped++; continue }
      const {photo,pairs} = await readListening(zip,state,folder)
      const existing = await get('settings',pairKey(id))
      const prior = existing && await Promise.all(existing.ids.map(id => get('settings',runKey(id))))
      if (existing) {
        const fingerprint = (hash,jobs) => JSON.stringify([hash,jobs?.map(job => [job?.sourceJobId,job?.listening.map(item => [item.id,item.audioSha256])])])
        if (fingerprint(prior[0]?.photoSha256,prior) !== fingerprint(state.photoSha256,pairs.map(item => item.job)))
          throw new Error('这份 ZIP 与此前导入的同一条盲听记录不一致。')
        pairs.forEach((item,index) => { item.job.id = prior[index].id })
      }
      for (const {job,audio} of pairs) {
        await putAudio(job,maxGainDb,audio)
        await put('settings',runKey(job.id),job)
      }
      const pair = {id,sourcePairId,reviewPackId,reviewOnly:true,photo,createdAt:new Date(state.createdAt).toISOString(),
        name:sanitize(state.name),count:state.count,ids:pairs.map(({job})=>job.id)}
      await put('settings',pairKey(id),pair)
      records.push({id,name:pair.name,createdAt:pair.createdAt,reviewOnly:true})
    }
    if (!records.length) throw new Error('ZIP 里没有两组音频齐全的对照记录。')
    await put('settings',reviewPackKey(reviewPackId),records)
    return {records,skipped}
  }
  return navigator.locks ? navigator.locks.request('ringo-import-blind-listening',load) : load()
}

const hasRating = rating => Boolean(rating?.preferredGroup ||
  rating?.ratings.some(item => item.usable || Object.keys(item.scores).length || item.lowScoreReason))

export async function downloadBlindFeedback({reviewPackId}) {
  const pairIndex = await get('settings',reviewPackKey(reviewPackId)) ?? []
  const ratings = []
  for (const {id} of pairIndex) {
    const record = await loadComparison(id)
    if (!record?.pair.reviewOnly || !hasRating(record.rating)) continue
    const {pair,jobs,rating} = record
    const originalJobId = new Map(jobs.map(job => [job.id,job.sourceJobId]))
    ratings.push({pairId:pair.sourcePairId,photoSha256:jobs[0].photoSha256,ratedAt:rating.ratedAt,
      preferredGroup:rating.preferredGroup,
      ratings:rating.ratings.map(item => sanitize({...item,jobId:originalJobId.get(item.jobId)}))})
  }
  if (!ratings.length) throw new Error('请先给导入的盲听记录保存一份评分。')
  const payload = {...metadata(feedbackFormat),reviewerId:await reviewer(),ratings}
  async function* entries() { yield ['blind-feedback.json',json(payload),true] }
  saveFile(await archive(entries()),'Ringo-盲听评分-'+archiveDate()+'.zip')
  return ratings.length
}

function validateRating(row,comparison) {
  const {jobs} = comparison
  if (!validDate(row.ratedAt) || !['','A 组','B 组','差不多'].includes(row.preferredGroup) ||
    row.photoSha256 !== jobs[0].photoSha256 || !Array.isArray(row.ratings) ||
    row.ratings.length > jobs.reduce((sum,job)=>sum+job.listening.length,0))
    throw new Error('评分内容与原试听记录不匹配。')
  const seen = new Set()
  const ratings = row.ratings.map(item => {
    const jobIndex = jobs.findIndex(job => job.id === item?.jobId)
    const candidate = jobs[jobIndex]?.listening.find(candidate => candidate.id === item?.candidateId)
    if (!candidate || seen.has(item.candidateId) || item.label !== groups[jobIndex]+candidate.label ||
      typeof item.usable !== 'boolean' || typeof item.lowScoreReason !== 'string' || item.lowScoreReason.length > 500 ||
      !item.scores || typeof item.scores !== 'object' || Array.isArray(item.scores) ||
      Object.entries(item.scores).some(([key,value]) => !Object.hasOwn(dimensions,key) || !Number.isInteger(value) || value<1 || value>5))
      throw new Error('评分候选、分数或盲听顺序与原试听不匹配。')
    seen.add(item.candidateId)
    return {jobId:item.jobId,candidateId:candidate.id,label:item.label,usable:item.usable,
      scores:item.scores,lowScoreReason:sanitize(item.lowScoreReason)}
  })
  return {pairId:row.pairId,audioProfile,ratedAt:new Date(row.ratedAt).toISOString(),preferredGroup:row.preferredGroup,ratings}
}

export async function importReviewFeedback(file) {
  const zip = await openZip(file)
  if (!zip.has('blind-feedback.json')) return importBlindSamples(file)
  const data = await readJson(zip,'blind-feedback.json')
  if (data?.format !== feedbackFormat || data.schemaVersion !== schemaVersion ||
    data.audioProfile !== audioProfile || !validId(data.reviewerId) || !Array.isArray(data.ratings))
    throw new Error('盲听评分 ZIP 格式无效。')
  const incoming = []
  let unmatched = 0
  for (const row of data.ratings) {
    if (!validId(row?.pairId)) throw new Error('盲听评分编号无效。')
    const comparison = await loadComparison(row.pairId)
    if (!comparison || comparison.pair.reviewOnly || comparison.jobs.some(job => !job.score)) {
      unmatched++
      continue
    }
    const rating = validateRating(row,comparison)
    const sample = localSample({...comparison,rating},data.reviewerId)
    if (sample) incoming.push({...sample,feedback:rating})
  }
  if (!incoming.length && unmatched) throw new Error('找不到对应的原始对照。请在原来生成 A/B 的工作台合并评分。')
  return {...await storeSamples(incoming),unmatched}
}
