import {endpointFrom} from '../qwen.js?v=11'
import {bindModelField} from '../model-field.js?v=2'
import {loadSpecs} from '../score.js?v=3'
import {get,put} from '../storage.js?v=3'
import {getAudio,renderJob} from '../renderer.js?v=10'
import {recordEvent,redactText} from '../diagnostics.js?v=2'
import {archive,saveFile} from '../packages.js?v=10'
import {reviewer} from '../ab/results.js?v=2'
import {actionNames} from './plans.js?v=2'
import {buildTrainingData,fitTrainingWeights} from './fit.js?v=1'
import {createRound,exportTrainingRecords,loadRounds,loadTrainingRatings,needsTrainingModel,referenceFor,
  runTrainingRound,saveTrainingRatings,trainingExamples} from './records.js?v=3'
import {slotsFor,trainingClips,trainingGainCap} from './playback.js?v=1'
import {addRatingControls,hasRating} from './rating-card.js?v=1'
import {importTrainingFeedback,loadExternalTrainingRatings,trainingReviewEntries} from './review-pack.js?v=1'

const element = id => document.getElementById(id)
const photo = element('photo')
const model = bindModelField()
const selectionKey = 'weight-training/selected-round'
const phaseLabels = {intent:'读图与方向',plan:'准备方向',arrange:'千问出谱',repair:'补生成'}
const clock = new Intl.DateTimeFormat(undefined,{hour:'2-digit',minute:'2-digit',second:'2-digit'})
const views = new Map()
const drafts = new Map()
const audioUrls = new Set()

let rounds = []
let ratings = new Map()
let externalRatings = []
let currentPhotoId
let reviewerId
let activeRoundId
let loading = true
let busy = false
let exporting = false
let photoUrl
let profile
let trainingData

function node(tag,text,props = {}) {
  const result = Object.assign(document.createElement(tag),props)
  if (text !== undefined) result.textContent = text
  return result
}

const currentRoot = () => rounds.find(round=>round.id===currentPhotoId)
const roundsFor = id => rounds.filter(round=>round.training.photoId===id)
const updateRecord = round => {
  const index = rounds.findIndex(item=>item.id===round.id)
  if (index<0) rounds.push(round)
  else rounds[index] = round
}

function status(id,message,error = false) {
  const target = element(id)
  target.textContent = message
  target.classList.toggle('error',error)
}

function updateControls() {
  const disabled = loading || busy
  photo.disabled = element('model').disabled = element('endpoint').disabled = disabled
  element('custom-model').disabled = disabled || element('custom-model').closest('label').hidden
  element('start').disabled = disabled || !photo.files.length
  element('alternate').disabled = disabled || !currentRoot()?.sceneRelationship
  element('fit').disabled = loading || exporting || !trainingData?.summary.pairCount
  element('export').disabled = loading || exporting || !rounds.length
  element('share').disabled = loading || exporting || !rounds.some(round=>trainingClips(round).length)
  element('feedback').disabled = loading || exporting
  for (const button of document.querySelectorAll('#run-list button, #rounds button[data-generate]')) button.disabled = disabled
}

function updateTrainingSummary() {
  trainingData = buildTrainingData(trainingExamples(rounds,[...ratings.values()]))
  const {ratedCandidates,ratedPhotos,contrastPhotos,pairCount} = trainingData.summary
  element('training-count').textContent =
    '已评 '+ratedCandidates+' 套 · '+ratedPhotos+' 张图 · '+contrastPhotos+' 张有偏好差异 · '+pairCount+' 个可用对比'
  element('training-hint').textContent = !pairCount ? '在同一张图上评出不同档位后，可以拟合权重。'
    : contrastPhotos<2 ? '可导出试验权重。再评几张不同的图，就能检查权重在新图上的表现。'
      : '权重按照片分开训练和验证，结果会写进下载的 JSON。'
  const valid = externalRatings.filter(hasRating)
  element('external-status').textContent = valid.length ?
    '已归档 '+valid.length+' 条外部候选评分 · '+new Set(valid.map(row=>row.reviewerId)).size+' 位评审' : ''
  updateControls()
}

async function perform(work,{output='progress',isExport=false} = {}) {
  if (loading || (isExport ? exporting : busy)) return
  if (isExport) exporting = true
  else busy = true
  updateControls()
  try { await work() }
  catch (error) { status(output,redactText(error.message ?? String(error),element('key').value.trim()),true) }
  finally {
    if (isExport) exporting = false
    else busy = false
    updateControls()
  }
}

function configuration(locked,needsKey) {
  const key = element('key').value.trim()
  if (needsKey && !/^[!-~]{1,1024}$/.test(key)) {
    element('key').focus()
    throw new Error('请填入百炼 API Key。')
  }
  return {...(locked ? {model:locked.model,endpoint:locked.endpoint}
    : {model:model.read(),endpoint:endpointFrom(element('endpoint').value)}),key}
}

function showHistory() {
  const roots = rounds.filter(round=>round.photo).toReversed()
  element('no-records').hidden = Boolean(roots.length)
  element('run-list').replaceChildren(...roots.map(root=>{
    const item = node('li')
    const button = node('button',undefined,{type:'button'})
    if (currentPhotoId===root.id) button.setAttribute('aria-current','true')
    button.append(node('span',root.name || '照片'),node('span',roundsFor(root.id).length+' 轮'))
    button.addEventListener('click',()=>void perform(()=>selectPhoto(root)))
    item.append(button)
    return item
  }))
}

const roundDraft = roundId => {
  if (!drafts.has(roundId)) drafts.set(roundId,new Map())
  return drafts.get(roundId)
}

function updateDraft(view) {
  const count = roundDraft(view.round.id).size
  view.save.disabled = view.saving || !count
  if (count) view.ratingStatus.textContent = count+' 套评分未保存。'
}

async function saveRatings(view) {
  const local = roundDraft(view.round.id)
  if (view.saving || !local.size) return
  const changes = new Map(local)
  view.saving = true
  updateDraft(view)
  try {
    const rows = await saveTrainingRatings(view.round,reviewerId,changes,element('key').value.trim())
    for (const row of rows) {
      ratings.set(row.candidateId,row)
      if (local.get(row.candidateId) === changes.get(row.candidateId)) local.delete(row.candidateId)
    }
    profile = undefined
    view.ratingStatus.textContent = '评分已保存。'
    view.ratingStatus.classList.remove('error')
    updateTrainingSummary()
  } catch (error) {
    view.ratingStatus.textContent = error.message
    view.ratingStatus.classList.add('error')
  } finally {
    view.saving = false
    view.save.disabled = !local.size
  }
}

const seconds = ms => Number.isFinite(ms) ? (ms/1000).toFixed(1)+' 秒' : '—'
const time = date => Number.isFinite(Date.parse(date)) ? clock.format(new Date(date)) : '—'

function requestLine(call) {
  const label = phaseLabels[call.phase] ?? call.phase
  const elapsed = call.requestEndedAt ? seconds(call.upstreamMs ?? call.requestMs)
    : call.outcome==='interrupted' ? '已中断' : '已等待 '+seconds(Date.now()-Date.parse(call.fetchStartedAt ?? call.requestAt))
  const marks = ['发送 '+time(call.fetchStartedAt ?? call.requestAt), '响应头 '+seconds(call.headersMs),
    '首字节 '+seconds(call.firstByteMs), '完整回包 '+time(call.responseEndedAt),
    '请求 '+elapsed, call.httpStatus ? 'HTTP '+call.httpStatus : 'HTTP —']
  if (!call.requestEndedAt && call.outcome!=='interrupted') marks.push(call.headersAt ? '读取回包' : '等待百炼')
  if (call.clippedNotes?.length) marks.push('裁剪了 '+call.clippedNotes.length+' 个超长尾音')
  const errors = [call.error,call.validationError,...Object.values(call.validationIssues ?? {})].filter(Boolean)
  if (errors.length) marks.push([...new Set(errors)].join('、'))
  return label+' · '+marks.join(' · ')
}

function showProgress(view) {
  const round = view.round
  const playing = trainingClips(round).length
  const generated = Object.keys(round.arms.rules.slots).length
  const running = activeRoundId===round.id
  const last = round.calls.at(-1)
  const waiting = running && last && !last.requestEndedAt && last.outcome!=='interrupted'
  const text = running ? (waiting ? (phaseLabels[last.phase] ?? last.phase)+' · '+(last.headersAt ? '读取回包 ' : '等待百炼 ')+
    seconds(Date.now()-Date.parse(last.fetchStartedAt ?? last.requestAt)) : view.phase ?? round.phase ?? '正在准备')
    : round.status === 'ready' ? '本轮已完成' : '本轮还有缺项'
  view.status.textContent = text+' · 已出谱 '+generated+' / '+slotsFor(round).length+
    ' · '+playing+' / '+slotsFor(round).length+' 套可听'
  view.log.hidden = !round.calls.length && !round.training.renderEvents?.length
  view.logTitle.textContent = '调用与合成 · '+round.calls.length+' 次千问请求'
  if (view.log.open) view.logList.replaceChildren(...[
    ...round.calls.map(requestLine),
    ...(round.training.renderEvents ?? []).map(event=>
      (event.phase==='measure'?'响度测量':'合成 MP3')+' · '+event.slot+' · '+time(event.at)+' · '+seconds(event.durationMs)+
      (event.error ? ' · '+event.error : ' · 完成'))
  ].map(text=>node('li',text)))
  const local = Boolean(Object.keys(round.training.renderIssues ?? {}).length)
  const retry = !running && round.status!=='ready' && (needsTrainingModel(round) || local)
  view.retry.hidden = !retry
  view.retry.textContent = needsTrainingModel(round) ? '继续本轮' : '重试本地合成'
}

async function showClip(view,card,clip,rebuild=false) {
  if (card.dataset.candidateId===clip.id && !rebuild) return
  card.dataset.candidateId = clip.id
  const options = {maxGainDb:trainingGainCap,targetLufs:clip.targetLufs}
  const load = async () => {
    if (rebuild) await renderJob(clip.job,message=>view.status.textContent=message,view.round.id,options)
    return (await getAudio(clip.job,options.maxGainDb,options.targetLufs))?.find(item=>item.id===clip.id)?.audio
  }
  let audioBlob
  try { audioBlob = await load() }
  catch (error) { view.status.textContent = error.message }
  if (!card.isConnected) return
  const title = clip.label+' · '+clip.candidate.title
  const legend = node('legend',title)
  card.replaceChildren(legend)
  if (!audioBlob) {
    card.append(node('p','这段本地缓存需要重新合成。',{className:'slot-status muted'}))
    const retry = node('button','重新合成',{type:'button'})
    retry.addEventListener('click',()=>void perform(()=>showClip(view,card,clip,true)))
    card.append(retry)
    return
  }
  const url = URL.createObjectURL(audioBlob)
  audioUrls.add(url)
  const audio = node('audio',undefined,{src:url,controls:true,preload:'none'})
  audio.setAttribute('aria-label','试听 '+title)
  for (const event of ['play','ended','error']) audio.addEventListener(event,()=>{
    if (event==='play') for (const other of element('rounds').querySelectorAll('audio')) if (other!==audio) other.pause()
    void recordEvent('browser','playback',event==='error'?'failed':event,{
      packId:view.round.id,photoId:view.round.training.photoId,candidateId:clip.id,positionSeconds:audio.currentTime,
      mediaErrorCode:audio.error?.code
    })
  })
  card.append(audio)
  const draft = roundDraft(view.round.id)
  addRatingControls(card,title,draft.get(clip.id) ?? ratings.get(clip.id),value=>{
    draft.set(clip.id,value)
    view.ratingStatus.classList.remove('error')
    updateDraft(view)
  })
  const similar = node('button','多一些类似的风格',{type:'button'})
  similar.dataset.generate = ''
  similar.setAttribute('aria-label','多一些类似的风格 · '+title)
  similar.addEventListener('click',()=>void perform(()=>extend('similar',referenceFor(view.round,clip.id))))
  card.append(similar)
  updateControls()
}

function paintRound(view,round) {
  view.round = round
  const bySlot = new Map(trainingClips(round).map(clip=>[clip.slot,clip]))
  for (const [slot,card] of view.cards) {
    const clip = bySlot.get(slot)
    if (clip) {
      void showClip(view,card,clip).catch(error=>view.status.textContent=error.message)
      continue
    }
    const error = round.training.renderIssues?.[slot] ?? round.arms.rules.issues[slot] ??
      Object.values(round.inputErrors ?? {})[0] ?? round.errors.at(-1)?.message
    card.lastElementChild.textContent = error ? '暂不可听 · '+error :
      round.arms.rules.slots[slot] ? '待合成' : '待出谱'
    card.lastElementChild.classList.toggle('error',Boolean(error))
  }
  showProgress(view)
}

function addRound(round) {
  const siblings = roundsFor(round.training.photoId)
  const box = node('section',undefined,{className:'training-round stack',id:'round-'+round.id})
  const ordinal = siblings.findIndex(item=>item.id===round.id)+1
  const title = node('h3','第 '+ordinal+' 轮 · '+actionNames[round.training.action])
  const note = node('p',[round.configuration.model,round.training.reference ?
    '参照 · '+round.training.reference.candidate.title : ''].filter(Boolean).join(' · '),{className:'muted'})
  const progress = node('p',undefined,{className:'status',role:'status'})
  const log = node('details')
  const logTitle = node('summary')
  const logList = node('ol',undefined,{className:'log'})
  log.append(logTitle,logList)
  const playerList = node('div',undefined,{className:'players'})
  const clips = trainingClips(round)
  const order = round.training.playable || !clips.length ? slotsFor(round) : clips.map(clip=>clip.slot)
  const cards = new Map(order.map((slot,index)=>{
    const card = node('fieldset',undefined,{className:'player'})
    card.append(node('legend','ABCDEFGH'[index]),node('p','待出谱',{className:'muted slot-status'}))
    playerList.append(card)
    return [slot,card]
  }))
  const retry = node('button','继续本轮',{type:'button'})
  retry.dataset.generate = ''
  const save = node('button','保存评分',{type:'button',disabled:true})
  const ratingStatus = node('p',undefined,{role:'status',className:'status'})
  const actions = node('div',undefined,{className:'rating-actions'})
  actions.append(save,retry,ratingStatus)
  box.append(title,note,progress,log,playerList,actions)
  element('rounds').append(box)
  const view = {round,box,status:progress,log,logTitle,logList,cards,retry,save,ratingStatus}
  views.set(round.id,view)
  log.addEventListener('toggle',()=>showProgress(view))
  retry.addEventListener('click',()=>void perform(async ()=>{
    const config = configuration(view.round.configuration,needsTrainingModel(view.round))
    await run(view.round,config,await loadSpecs())
  }))
  save.addEventListener('click',()=>void saveRatings(view))
  updateDraft(view)
  paintRound(view,round)
  return view
}

async function selectPhoto(root) {
  currentPhotoId = root?.id
  for (const url of audioUrls) URL.revokeObjectURL(url)
  audioUrls.clear()
  if (photoUrl) URL.revokeObjectURL(photoUrl)
  photoUrl = root ? URL.createObjectURL(root.photo) : null
  const image = element('photo-preview')
  if (photoUrl) image.src = photoUrl
  else image.removeAttribute('src')
  views.clear()
  element('rounds').replaceChildren()
  element('empty').hidden = Boolean(root)
  element('detail').hidden = !root
  showHistory()
  if (!root) return
  element('photo-name').textContent = image.alt = root.name || '照片'
  for (const round of roundsFor(root.id)) addRound(round)
  const latest = roundsFor(root.id).at(-1)
  model.restore(latest.configuration.model)
  element('endpoint').value = latest.configuration.endpoint
  await put('settings',selectionKey,latest.id)
}

async function run(round,config,specs) {
  updateRecord(round)
  if (currentPhotoId!==round.training.photoId) await selectPhoto(rounds.find(item=>item.id===round.training.photoId))
  showHistory()
  const view = views.get(round.id) ?? addRound(round)
  activeRoundId = round.id
  status('progress','')
  showProgress(view)
  const ticker = setInterval(()=>showProgress(view),350)
  try {
    const result = await runTrainingRound(round,config,specs,(message,active)=>{
      view.phase = message
      updateRecord(active)
      paintRound(view,active)
      updateControls()
    })
    updateRecord(result)
    await put('settings',selectionKey,result.id)
    paintRound(view,result)
  } finally {
    clearInterval(ticker)
    activeRoundId = undefined
    showProgress(view)
    updateTrainingSummary()
  }
}

async function extend(action,reference) {
  const root = currentRoot()
  const config = configuration(undefined,true)
  const specs = await loadSpecs()
  const round = await createRound({root,earlier:roundsFor(root.id),action,reference},config,specs)
  await run(round,config,specs)
}

element('generation').addEventListener('submit',event=>{
  event.preventDefault()
  void perform(async ()=>{
    const uploaded = photo.files[0]
    if (!uploaded) throw new Error('请先上传一张照片。')
    const config = configuration(undefined,true)
    const specs = await loadSpecs()
    const round = await createRound({photo:uploaded},config,specs)
    photo.value = ''
    await run(round,config,specs)
  })
})
photo.addEventListener('change',updateControls)
element('model').addEventListener('change',updateControls)
element('alternate').addEventListener('click',()=>void perform(()=>extend('alternate')))

element('fit').addEventListener('click',()=>void perform(async ()=>{
  profile = await fitTrainingWeights(trainingData)
  saveFile(new Blob([JSON.stringify(profile,null,2)+'\n'],{type:'application/json'}),'weights.json')
  status('export-status','已下载 weights.json。')
  await recordEvent('browser','training_weights_export','succeeded',{
    weightsId:profile.weightsId,trainingDataSha256:profile.trainingDataSha256,...profile.samples
  })
},{output:'export-status',isExport:true}))
element('export').addEventListener('click',()=>void perform(async ()=>{
  const zip = await exportTrainingRecords(structuredClone(rounds),[...ratings.values()],profile,element('key').value.trim())
  saveFile(zip,'Ringo-权重训练记录.zip')
  status('export-status','已下载训练记录 ZIP。')
},{output:'export-status',isExport:true}))
element('share').addEventListener('click',()=>void perform(async ()=>{
  const zip = await archive(trainingReviewEntries(structuredClone(rounds),element('key').value.trim()))
  saveFile(zip,'Ringo-训练评审.zip')
  status('export-status','已下载评审 ZIP。发给对方后从「批量听评」导入。')
},{output:'export-status',isExport:true}))
element('feedback').addEventListener('change',event=>{
  const file = event.target.files[0]
  event.target.value = ''
  if (!file) return
  void perform(async ()=>{
    const {added,duplicate,unknown} = await importTrainingFeedback(file,rounds)
    externalRatings = await loadExternalTrainingRatings()
    updateTrainingSummary()
    status('export-status','已归档 '+added+' 条 · 重复或较旧 '+duplicate+' 条 · 找不到对应候选 '+unknown+' 条')
  },{output:'export-status',isExport:true})
})

async function restore() {
  updateControls()
  reviewerId = await reviewer()
  const [saved,rows,selectedId,external] = await Promise.all([
    loadRounds(),loadTrainingRatings(reviewerId),get('settings',selectionKey),loadExternalTrainingRatings()
  ])
  rounds = saved
  ratings = new Map(rows.map(row=>[row.candidateId,row]))
  externalRatings = external
  const latest = rounds.find(round=>round.id===selectedId) ?? rounds.at(-1)
  await selectPhoto(rounds.find(round=>round.id===latest?.training.photoId))
  updateTrainingSummary()
}

restore().catch(error=>status('progress',error.message,true)).finally(()=>{
  loading = false
  updateControls()
})
