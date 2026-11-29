import {dimensions} from '../library.js'
import {archive,saveFile} from '../packages.js?v=6'
import {sanitize} from '../diagnostics.js?v=2'
import {renderJob,getAudio} from '../renderer.js?v=7'
import {get,put} from '../storage.js?v=2'
import {hashPattern,id,now,photoIdPattern} from '../score.js'
import {openZip} from '../zip.js'

export const libraryKey = 'photo-blind-library-v1'
export const runKey = id => 'ab-run:' + id
export const pairKey = id => 'ab-pair:' + id
export const maxGainDb = 20
export const audioProfile = 'gain-cap-v1-' + maxGainDb
export const ratingKey = id => legacyRatingKey(id) + '/' + audioProfile
export const legacyRatingKey = id => 'ab-ratings:' + id
const mergedKey = 'ab-merged-samples:' + audioProfile
const reviewerKey = 'ab-reviewer-id'
export const resultsFormat = 'ringo-blind-results'
const versions = ['current','guided']
const keys = Object.keys(dimensions)
const groupOf = job => job.guided ? 'guided' : 'current'
const validScore = value => Number.isInteger(value) && value >= 1 && value <= 5
const matchesId = (value,pattern) => typeof value === 'string' && pattern.test(value)
const validDate = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
const mean = values => values.length ? values.reduce((a,b) => a + b,0) / values.length : null
const json = data => new Blob([JSON.stringify(data,null,2) + '\n'],{type:'application/json'})
const jsonl = records => new Blob(records.map(row => JSON.stringify(row) + '\n'),{type:'application/x-ndjson'})

export async function reviewer() {
  const load = async () => {
    const known = await get('settings',reviewerKey)
    if (known) return known
    const fresh = id()
    await put('settings',reviewerKey,fresh)
    return fresh
  }
  return navigator.locks ? navigator.locks.request(reviewerKey,load) : load()
}

export async function loadComparison(id) {
  const pair = await get('settings',pairKey(id))
  if (!pair) return
  const [jobs,rating,previousRating] = await Promise.all([
    Promise.all(pair.ids.map(id => get('settings',runKey(id)))),
    get('settings',ratingKey(id)),get('settings',legacyRatingKey(id))
  ])
  if (jobs.some(job => !job)) return
  return {pair,jobs,rating,previousRating}
}

export function localSample({pair,jobs,rating},reviewerId) {
  if (!rating || jobs.some(job => !job.score)) return
  const picked = ['A 组','B 组'].indexOf(rating.preferredGroup)
  const preferred = picked >= 0 ? groupOf(jobs[picked]) : rating.preferredGroup === '差不多' ? 'tie' : null
  const results = Object.fromEntries(jobs.map(job => {
    const candidates = new Set(job.listening.map(item => item.id))
    const scores = rating.ratings.filter(item => item.jobId === job.id && candidates.has(item.candidateId))
    const tested = scores.filter(item => item.usable || keys.some(key => validScore(item.scores[key])))
    const model = job.calls.filter(call => call.outcome === 'accepted').map(call => call.upstreamMs)
    return [groupOf(job),{
      averages:Object.fromEntries(keys.map(key => [key,mean(tested.map(item => item.scores[key]).filter(validScore))])),
      tested:tested.length, usable:tested.filter(item => item.usable).length,
      modelSeconds:model.length === 2 && model.every(Number.isFinite) ? (model[0]+model[1])/1000 : null
    }]
  }))
  if (!preferred && versions.every(version => !results[version].tested)) return
  return {reviewerId,pairId:pair.id,photoSha256:jobs[0].photoSha256,ratedAt:rating.ratedAt,preferred,results}
}

function mergeSamples(rows) {
  const samples = new Map()
  for (const row of rows) {
    const key = row.reviewerId + '/' + row.photoSha256
    const old = samples.get(key)
    if (!old || Date.parse(row.ratedAt) > Date.parse(old.ratedAt)) samples.set(key,row)
  }
  return [...samples.values()]
}

export async function loadSamples(pairIndex) {
  const rows = (await get('settings',mergedKey) ?? []).slice()
  if (!pairIndex.length) return rows
  const author = await reviewer()
  for (const {id} of pairIndex) {
    const comparison = await loadComparison(id)
    const sample = comparison && localSample(comparison,author)
    if (sample) rows.push(sample)
  }
  return mergeSamples(rows)
}

export function summarize(samples) {
  const votes = {current:0,guided:0,tie:0}
  for (const row of samples) if (row.preferred) votes[row.preferred]++
  const metric = field => {
    const paired = samples.map(row => versions.map(version => field(row.results[version])))
      .filter(values => values.every(Number.isFinite))
    return {count:paired.length,current:mean(paired.map(row => row[0])),guided:mean(paired.map(row => row[1]))}
  }
  const usability = Object.fromEntries(versions.map(version => [version,
    samples.reduce((acc,{results}) => ({
      tested:acc.tested + results[version].tested,usable:acc.usable + results[version].usable
    }),{tested:0,usable:0})]))
  const votesCast = votes.current + votes.guided + votes.tie
  return {
    sampleCount:samples.length, photoCount:new Set(samples.map(row => row.photoSha256)).size,
    reviewerCount:new Set(samples.map(row => row.reviewerId)).size,
    votes,votesCast,
    preferredVersion:votes.current === votes.guided ? null : votes.current > votes.guided ? 'current' : 'guided',
    dimensions:Object.fromEntries(keys.map(key => [key,metric(side => side.averages[key])])),
    usability,modelSeconds:metric(side => side.modelSeconds)
  }
}

const validNullable = (value,low,high) => value === null || Number.isFinite(value) && value >= low && value <= high
function validatedSample(row) {
  if (!row || !matchesId(row.reviewerId,photoIdPattern) || !matchesId(row.pairId,photoIdPattern) ||
    !matchesId(row.photoSha256,hashPattern) || !validDate(row.ratedAt) ||
    ![null,'current','guided','tie'].includes(row.preferred)) throw new Error('评分样本格式无效。')
  const results = {}
  for (const version of versions) {
    const side = row.results?.[version]
    if (!side || !Number.isInteger(side.tested) || side.tested < 0 || side.tested > 8 ||
      !Number.isInteger(side.usable) || side.usable < 0 || side.usable > side.tested ||
      !validNullable(side.modelSeconds,0,100000) ||
      keys.some(key => !validNullable(side.averages?.[key],1,5))) throw new Error('评分样本格式无效。')
    results[version] = {tested:side.tested,usable:side.usable,modelSeconds:side.modelSeconds,
      averages:Object.fromEntries(keys.map(key => [key,side.averages[key]]))}
  }
  const {reviewerId,pairId,photoSha256,ratedAt,preferred} = row
  return {reviewerId,pairId,photoSha256,ratedAt:new Date(ratedAt).toISOString(),preferred,results}
}

export async function importBlindSamples(file) {
  const zip = await openZip(file)
  if (!zip.has('review-samples.json')) throw new Error('请选择「新旧盲听」导出的盲听记录 ZIP。')
  const data = JSON.parse(await (await zip.read('review-samples.json',8 * 1024 * 1024)).text())
  if (data?.format !== resultsFormat || data.schemaVersion !== 1 || data.audioProfile !== audioProfile || !Array.isArray(data.samples))
    throw new Error('盲听记录的格式或合成版本不匹配。')
  return storeSamples(data.samples.map(validatedSample))
}

export async function storeSamples(incoming) {
  const save = async () => {
    const before = (await get('settings',mergedKey)) ?? []
    const merged = mergeSamples([...before,...incoming])
    await put('settings',mergedKey,merged)
    return {read:incoming.length,total:merged.length}
  }
  return navigator.locks ? navigator.locks.request(mergedKey,save) : save()
}

function sampleCsv(samples) {
  const columns = ['reviewer_id','photo_sha256','pair_id','rated_at','preferred_version']
  for (const version of versions) columns.push(...keys.map(key => version + '_' + key),
    version + '_tested',version + '_usable',version + '_model_seconds')
  const lines = samples.map(row => [row.reviewerId,row.photoSha256,row.pairId,row.ratedAt,row.preferred,
    ...versions.flatMap(version => {
      const side = row.results[version]
      return [...keys.map(key => side.averages[key]),side.tested,side.usable,side.modelSeconds]
    })].join(','))
  return new Blob(['\uFEFF',columns.join(','),'\r\n',lines.join('\r\n'),'\r\n'],{type:'text/csv;charset=utf-8'})
}

export async function downloadBlindRecords(pairIndex,status) {
  const samples = await loadSamples(pairIndex)
  const metadata = {format:resultsFormat,schemaVersion:1,audioProfile,maxGainDb,exportedAt:now()}
  async function* entries() {
    yield ['review-samples.json',json({...metadata,samples:samples.map(({feedback,...row})=>row)}),true]
    yield ['summary.json',json({...metadata,...summarize(samples)}),true]
    yield ['comparison.csv',sampleCsv(samples),true]
    const comparisons = []
    for (const {id} of pairIndex) {
      const comparison = await loadComparison(id)
      if (!comparison || comparison.pair.reviewOnly) continue
      const {pair,jobs,rating,previousRating} = comparison
      const directory = 'comparisons/' + id + '/'
      const photo = 'photo.' + (pair.photo.type === 'image/png' ? 'png' : 'jpg')
      yield [directory + photo,pair.photo,false]
      const groups = []
      for (const [index,job] of jobs.entries()) {
        const label = 'AB'[index]
        const folder = directory + label + '/'
        const timing = job.calls.map(({phase,outcome,providerRequestId,requestedModel,requestAt,requestEndedAt,upstreamMs,httpStatus,errorCode}) =>
          ({phase,outcome,providerRequestId,requestedModel,requestAt,requestEndedAt,upstreamMs,httpStatus,errorCode}))
        const group = {label,version:groupOf(job),phase:job.phase,jobId:job.id, timing, candidates:[]}
        groups.push(group)
        if (job.intent) yield [folder + 'intent.json',json(sanitize(job.intent)),true]
        if (job.directionPlan) yield [folder + 'direction-plan.json',json(sanitize(job.directionPlan)),true]
        if (!job.score || !job.listening) continue
        yield [folder + 'arrangements.json',json(sanitize(job.score)),true]
        let audio = await getAudio(job,maxGainDb)
        if (!audio) {
          try {
            status('正在重合成第 ' + (comparisons.length + 1) + ' 条记录…')
            audio = await renderJob(job,() => {},pair.id,{maxGainDb})
          } catch (error) {
            group.audioError = sanitize(error.message)
          }
        }
        for (const item of job.listening) {
          const track = audio?.find(track => track.id === item.id)
          const path = track ? label + '/' + item.label + '.mp3' : undefined
          group.candidates.push({...item,directionId:job.candidateDirectionIds?.[item.arrangementIndex],
            path,render:track?.render,audioSha256:track?.audioSha256})
          if (track) yield [directory + path,track.audio,false]
        }
      }
      const state = {id,name:sanitize(pair.name),createdAt:pair.createdAt,photo,photoSha256:jobs[0].photoSha256,
        count:pair.count,model:pair.model,groups}
      comparisons.push(id)
      yield [directory + 'comparison.json',json(sanitize(state)),true]
      const ratings = [
        ...(previousRating ? [{...previousRating,audioProfile:'unversioned'}] : []),
        ...(rating ? [{...rating,audioProfile}] : [])
      ]
      if (ratings.length) yield [directory + 'ratings.jsonl',jsonl(ratings.map(row => sanitize(row))),true]
      const feedback = samples.filter(row => row.pairId === id && row.feedback)
        .map(({reviewerId,feedback}) => ({reviewerId,...feedback}))
      if (feedback.length) yield [directory + 'received-ratings.jsonl',jsonl(feedback),true]
    }
    yield ['ringo.json',json({...metadata,comparisons}),true]
  }
  const file = await archive(entries())
  const date = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date())
  saveFile(file,'Ringo-盲听记录-' + date + '.zip')
}
