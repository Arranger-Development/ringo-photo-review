import {hash,now} from '../score.js'
import {weightFeatureNames,weightFeatureVersion} from '../ab/experiment/weights.js?v=2'

export const preferenceLevels = {reject:0, usable:1, favorite:2}
const featureSets = ['direction','score']
const unit = 12
const prior = [1/3,1/3,1/3]
const grid = []
for (let timbre=0; timbre<=unit; timbre++) {
  for (let tempo=0; tempo<=unit-timbre; tempo++)
    grid.push([timbre/unit,tempo/unit,(unit-timbre-tempo)/unit])
}

const dot = (vector,weights) => vector.reduce((sum,x,i)=>sum+x*weights[i],0)
const mean = values => values.reduce((sum,value)=>sum+value,0)/values.length
const byId = (a,b) => a.localeCompare(b)

export function buildTrainingData(examples) {
  const photos = new Map()
  const seen = new Set()
  const groups = []
  let rated = 0
  for (const example of [...examples].sort((a,b)=>byId(b.savedAt,a.savedAt) || byId(a.candidateId,b.candidateId))) {
    if (seen.has(example.candidateId)) continue
    seen.add(example.candidateId)
    if (!Object.hasOwn(preferenceLevels,example.preference)) continue
    if (!photos.has(example.photoSha256)) photos.set(example.photoSha256,[])
    photos.get(example.photoSha256).push(example)
    rated++
  }

  for (const [photoSha256,rows] of [...photos].sort(([a],[b])=>byId(a,b))) {
    const ordered = rows.sort((a,b)=>preferenceLevels[b.preference]-preferenceLevels[a.preference] || byId(a.candidateId,b.candidateId))
    const pairs = []
    for (const [index,preferred] of ordered.entries()) {
      for (const other of ordered.slice(index+1)) {
        if (preferred.preference === other.preference) continue
        pairs.push(Object.fromEntries(featureSets.map(key=>[key,weightFeatureNames.map(name=>
          preferred[key][name]-other[key][name]
        )])))
      }
    }
    if (pairs.length) groups.push({photoSha256,pairs})
  }
  return {groups,summary:{ratedCandidates:rated,ratedPhotos:photos.size,contrastPhotos:groups.length,
    pairCount:groups.reduce((sum,group)=>sum+group.pairs.length,0)}}
}

function fit(groups) {
  if (!groups.length) return prior
  let best = prior
  const loss = weights => {
    const preferenceLoss = mean(groups.map(pairs=>mean(pairs.map(pair=>Math.log1p(Math.exp(-3*dot(pair,weights)))))))
    const distanceFromPrior = weights.reduce((sum,value,i)=>sum+(value-prior[i])**2,0)
    return preferenceLoss+0.2*distanceFromPrior
  }
  let bestLoss = loss(best)
  for (const weights of grid) {
    const score = loss(weights)
    if (score < bestLoss - 1e-10) {
      best = weights
      bestLoss = score
    }
  }
  return best
}

function evaluate(groups) {
  if (groups.length < 2) return {status:'insufficient_distinct_photos',photos:0,pairs:0}
  const foldCount = Math.min(5,groups.length)
  const folds = Array.from({length:foldCount},(_,fold)=>fit(groups.filter((_,i)=>i%foldCount !== fold)))
  const results = groups.map((pairs,index)=>{
    const weights = folds[index%foldCount]
    const accuracy = weights => mean(pairs.map(vector=>{
      const margin = dot(vector,weights)
      return Math.abs(margin)<1e-10 ? 0.5 : Number(margin>0)
    }))
    return {score:accuracy(weights),baseline:accuracy(prior),pairs:pairs.length}
  })
  return {status:'cross_validated',photos:results.length,pairs:results.reduce((sum,row)=>sum+row.pairs,0),
    pairAccuracy:mean(results.map(row=>row.score)),equalWeightAccuracy:mean(results.map(row=>row.baseline))}
}

export async function fitTrainingWeights(data) {
  if (!data.summary.pairCount) throw new Error('请在同一张照片上评出不同档位，再生成权重。')
  const profiles = Object.fromEntries(featureSets.map(key=>{
    const groups = data.groups.map(group=>group.pairs.map(pair=>pair[key]).filter(vector=>vector.some(x=>x!==0)))
      .filter(group=>group.length)
    const fitted = fit(groups)
    return [key,{
      featureVersion:key === 'score' ? weightFeatureVersion : 'direction-features-v1',
      status:groups.length ? 'experimental' : 'default_no_feature_contrast',
      weights:Object.fromEntries(weightFeatureNames.map((name,index)=>[name,fitted[index]])),
      informativePhotos:groups.length,informativePairs:groups.reduce((sum,pairs)=>sum+pairs.length,0),
      validation:evaluate(groups)
    }]
  }))
  const trainingDataSha256 = await hash(JSON.stringify(data.groups))
  return {schemaVersion:2,format:'ringo-preference-weights',weightsId:'personal-'+trainingDataSha256.slice(0,16),
    learnerVersion:'photo-pairwise-v1',createdAt:now(),trainingDataSha256,samples:data.summary,...profiles}
}
