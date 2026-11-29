import {dimensions} from '../library.js'
import {endpointFrom,generate,recoverTimbreAliases} from '../qwen.js?v=8'
import {hash, id, now, renderVersion, validatePhoto} from '../score.js'
import {getAudio, renderJob} from '../renderer.js?v=7'
import {get, put} from '../storage.js?v=2'
import {redactText} from '../diagnostics.js?v=2'
import {audioProfile,downloadBlindRecords,legacyRatingKey,libraryKey,
  loadSamples,maxGainDb,pairKey,ratingKey,runKey,summarize} from './results.js?v=2'
import {downloadBlindFeedback,downloadListeningPack,importListeningPack,importReviewFeedback} from './review-packs.js?v=1'

const element = name => document.getElementById(name)
const legacyKey = 'local-snow-blind-ab-v1'
const labels = ['A','B']
const getBlindAudio = job => getAudio(job,maxGainDb)
const objectURLs = new Set()
let pair
let jobs = []
let library
let saving = false
let busy = true
let photoURL
const photoInput = element('photo')
const history = element('history')
const runButton = element('run')
const resultsPanel = element('results-panel')
const downloadRecords = element('download-records')
const importResults = element('import-ab-results')
const shareListening = element('share-listening')
const importListening = element('import-listening')
const downloadFeedback = element('download-feedback')
let hasSamples = false
let resultBusy = false

function node(tag, text, props = {}) {
  const result = Object.assign(document.createElement(tag), props)
  if (text !== undefined) result.textContent = text
  return result
}

function status(id, text, error = false) {
  const output = element(id)
  output.textContent = text
  output.classList.toggle('error', error)
}

function labelFor(text, control) {
  const label = node('label', text)
  label.append(control)
  return label
}

function getConfiguration() {
  const key = element('key').value.trim()
  const model = element('model').value.trim()
  if (!/^[!-~]{1,1024}$/.test(key)) throw new Error('请填入百炼 API Key。')
  if (!/^[a-zA-Z0-9._-]{1,100}$/.test(model)) throw new Error('模型 ID 格式无效。')
  return {key, model, endpoint:endpointFrom(element('endpoint').value)}
}

function showPhoto(photo, name) {
  if (photoURL) URL.revokeObjectURL(photoURL)
  photoURL = photo ? URL.createObjectURL(photo) : undefined
  const image = element('source-photo')
  image.hidden = !photoURL
  if (photoURL) image.src = photoURL
  else image.removeAttribute('src')
  image.alt = name ?? ''
}

function refreshHistory() {
  const rows = library.pairs.map(({id,name,createdAt,reviewOnly}) => node('option',
    new Date(createdAt).toLocaleString() + ' · ' + name + (reviewOnly ? ' · 待听评包' : ''),{value:id, selected:id === pair?.id}))
  history.replaceChildren(...rows)
  element('history-field').hidden = !rows.length
}

function pendingRecord() {
  return jobs.some(job => job.phase !== 'ready')
}

function updateControls() {
  const picked = Boolean(photoInput.files[0])
  const canResume = !picked && pendingRecord()
  photoInput.disabled = history.disabled = importListening.disabled = busy || resultBusy || saving
  updateResultControls()
  element('count').disabled = busy || canResume
  runButton.disabled = busy || resultBusy || (!picked && !canResume)
  runButton.textContent = canResume && allHaveScores() ? '重新合成未完成的组'
    : canResume ? '继续未完成的组' : '生成两组盲听'
  element('key').required = picked || (canResume && !allHaveScores())
}

function hideRatings() {
  for (const url of objectURLs) URL.revokeObjectURL(url)
  objectURLs.clear()
  element('ratings').hidden = element('answer').hidden = true
  element('groups').replaceChildren()
  element('empty').hidden = false
}

async function persistRun({photo, ...record}) {
  await put('settings',runKey(record.id),record)
}

async function registerRecords(entries,selected) {
  const ids = new Set(entries.map(item => item.id))
  const update = async () => {
    const saved = await get('settings',libraryKey) ?? {pairs:[]}
    library = {selected,pairs:[...entries,...saved.pairs.filter(item => !ids.has(item.id))]}
    await put('settings',libraryKey,library)
  }
  if (navigator.locks) await navigator.locks.request(libraryKey,update)
  else await update()
}

async function savePair(group, records) {
  await Promise.all(records.map(persistRun))
  await put('settings',pairKey(group.id),group)
  const {id,name,createdAt} = group
  await registerRecords([{id,name,createdAt}],id)
  jobs = records
  pair = group
  refreshHistory()
}

async function newPair(photo, configuration) {
  await validatePhoto(photo)
  const first = crypto.getRandomValues(new Uint8Array(1))[0] % 2 === 1
  const count = Number(element('count').value)
  const name = photo.name.slice(0,255)
  const createdAt = now()
  const base = {photo, mimeType:photo.type, photoSha256:await hash(photo), count,
    renderVersion, phase:'queued', attempt:0, calls:[], events:[], createdAt}
  const records = [first,!first].map(guided => ({...structuredClone(base), id:id(), guided}))
  await savePair({id:id(), ids:records.map(job => job.id), count, photo, name, createdAt,
    model:configuration.model, endpoint:configuration.endpoint}, records)
  photoInput.value = ''
  showPhoto(photo,name)
}

function updateCallDetails() {
  const statusList = element('group-progress')
  statusList.hidden = !pair || pair.reviewOnly
  if (statusList.hidden) return
  statusList.replaceChildren(...jobs.map((job,index) => {
    const call = job.calls.at(-1)
    let stage = '待开始'
    if (job.phase === 'ready') stage = '试听已就绪'
    else if (job.phase === 'rendering') stage = '正在合成 MP3'
    else if (job.phase === 'failed') stage = '待继续' + (job.error ? ' · ' + job.error : '')
    else if (job.phase === 'intent' || job.phase === 'arrange') {
      const phase = job.phase === 'intent' ? '读图' : '编配'
      const activeCall = call?.phase === job.phase ? call : undefined
      const began = activeCall?.fetchStartedAt ?? activeCall?.requestAt
      const seconds = began ? Math.max(0,Math.floor((Date.now()-Date.parse(began))/1000)) : 0
      stage = phase + ' · ' + (activeCall?.responseComplete ? '已收到回包，正在校验'
        : activeCall?.headersAt ? '正在读取回包' : began ? '等待百炼响应' : '正在准备请求')
      if (began && !activeCall.requestEndedAt) stage += ' ' + seconds + ' 秒'
    }
    return node('li',labels[index] + ' 组 · ' + stage)
  }))
}

function progress() {
  const complete = jobs.filter(job => job.phase === 'ready').length
  const rendering = jobs.filter(job => job.phase === 'rendering').length
  const responses = jobs.reduce((sum, job) => sum + job.calls.filter(call => call.outcome === 'accepted').length,0)
  status('progress', '已完成 ' + complete + ' / 2 组 · 已通过 ' + responses + ' / 4 次模型回包' +
    (rendering ? ' · 正在合成试听' : ''))
  updateCallDetails()
}

async function runGroup(job, configuration) {
  if (job.phase === 'ready' && await getBlindAudio(job)) return
  try {
    if (!job.score) {
      if (!configuration) throw new Error('缺少已保存的编配。')
      await generate(job, configuration, progress, {guided:job.guided, repair:false, persist:persistRun})
    }
    job.phase = 'rendering'
    await persistRun(job)
    progress()
    job.renderAttempt = (job.renderAttempt ?? 0) + 1
    await renderJob(job, progress, pair.id, {maxGainDb})
    job.phase = 'ready'
    job.error = undefined
  } catch (error) {
    job.phase = 'failed'
    job.error = redactText(error.message, configuration?.key)
  }
  await persistRun(job)
  progress()
}

function candidateCard(job, track, letter, previous, controls) {
  const key = track.id
  const url = URL.createObjectURL(track.audio)
  objectURLs.add(url)
  const audio = node('audio',undefined,{src:url,controls:true,preload:'none'})
  audio.setAttribute('aria-label','试听 ' + letter)
  audio.addEventListener('play', () => {
    for (const other of document.querySelectorAll('audio')) if (other !== audio) other.pause()
  })
  const card = node('fieldset',undefined,{className:'player'})
  const scores = Object.entries(dimensions).map(([field,text]) => {
    const select = node('select')
    select.append(node('option','—',{value:''}))
    for (let i=1;i<=5;i++) select.append(node('option',String(i)))
    select.value = previous?.scores[field] ?? ''
    return {field,text,select}
  })
  const reason = node('textarea',undefined,{rows:2,maxLength:500,
    placeholder:'例：00:04 主旋律被连续两次反拍盖住',
    value:previous?.lowScoreReason ?? ''})
  const reasonLabel = labelFor('低分原因（可选）',reason)
  const setReasonVisibility = () => {
    reasonLabel.hidden = !reason.value && !scores.some(({select}) => select.value && Number(select.value) <= 2)
  }
  const scoreRow = node('div',undefined,{className:'dimensions'})
  for (const {text,select} of scores) {
    select.addEventListener('change',setReasonVisibility)
    scoreRow.append(labelFor(text, select))
  }
  setReasonVisibility()
  const usable = node('input',undefined,{type:'checkbox',checked:previous?.usable ?? false})
  const usableLabel = labelFor('愿意留下这套',usable)
  usableLabel.className = 'check'
  card.append(node('legend',letter),audio,scoreRow,reasonLabel,usableLabel)
  controls.push({jobId:job.id, candidateId:key, label:letter, scores, reason, usable})
  return card
}

let ratingControls = []
function showAnswer() {
  if (pair.reviewOnly) return
  const section = element('answer')
  section.replaceChildren(node('h2','版本与音乐方向'))
  for (const [index,job] of jobs.entries()) {
    const group = node('section',undefined,{className:'stack answer-group'})
    const heading = labels[index] + ' 组 · ' + (job.guided ? '新版 · 按画面证据生成方向' : '现版 · 共用一个音乐意图')
    group.append(node('h3',heading))
    if (!job.guided) group.append(node('p',job.intent.summary))
    const names = new Map(job.directionPlan?.directions.map(item => [item.id,item]))
    const cues = new Map(job.directionPlan?.observations.map(item => [item.id,item.detail]))
    const list = node('ol')
    for (const candidate of job.listening) {
      const arrangement = job.score.candidates[candidate.arrangementIndex]
      const direction = names.get(job.candidateDirectionIds?.[candidate.arrangementIndex])
      const item = node('li',undefined,{className:'stack'})
      item.append(node('strong',labels[index] + candidate.label + ' · ' + (direction?.name ?? arrangement.title)))
      if (direction) item.append(node('p',direction.evidenceIds.map(cue => cues.get(cue)).join('／'),{className:'muted'}))
      list.append(item)
    }
    group.append(list)
    const timings = job.calls.filter(call => call.outcome === 'accepted').map(call => (call.upstreamMs / 1000).toFixed(1))
    group.append(node('p','模型回包 ' + timings.join(' 秒、') + ' 秒',{className:'muted'}))
    section.append(group)
  }
  section.hidden = false
  element('reveal').disabled = true
}

async function showReady() {
  const [saved,previous] = await Promise.all([
    get('settings',ratingKey(pair.id)),get('settings',legacyRatingKey(pair.id))
  ])
  const byId = new Map(saved?.ratings.map(item => [item.candidateId,item]))
  const audio = await Promise.all(jobs.map(getBlindAudio))
  if (audio.some(group => !group)) throw new Error(pair.reviewOnly
    ? '试听缓存缺失，请重新导入原来的试听 ZIP。' : '试听缓存缺失，请先重新生成音频。')
  for (const url of objectURLs) URL.revokeObjectURL(url)
  objectURLs.clear()
  ratingControls = []
  const groups = jobs.map((job,index) => {
    const block = node('section',undefined,{className:'stack',id:'group-' + labels[index]})
    block.append(node('h2',labels[index]+' 组'))
    for (const candidate of job.listening) {
      const track = audio[index].find(item => item.id === candidate.id)
      block.append(candidateCard(job,track,labels[index]+candidate.label,byId.get(track.id),ratingControls))
    }
    return block
  })
  element('groups').replaceChildren(...groups)
  element('preference').value = saved?.preferredGroup ?? ''
  element('answer').hidden = true
  element('reveal').hidden = pair.reviewOnly ?? false
  element('reveal').disabled = false
  downloadFeedback.hidden = !pair.reviewOnly
  element('ratings').hidden = false
  element('empty').hidden = true
  status('rating-status',saved ? '已保存的评分已恢复。'
    : previous ? '旧音频的评分已保留。听完当前合成后，可再保存一份评分。' : '')
  status('progress',pair.reviewOnly ? '已载入原 A/B 音频，可以直接盲听。'
    : '两组已就绪 · 响度补偿上限 +' + maxGainDb + ' dB。')
  updateCallDetails()
}

element('reveal').addEventListener('click',showAnswer)
element('ratings').addEventListener('submit', async event => {
  event.preventDefault()
  if (saving) return
  saving = true
  updateResultControls()
  try {
    const secret = element('key').value.trim()
    const ratings = ratingControls.map(({jobId,candidateId,label,scores,reason,usable}) => ({
      jobId,candidateId,label, scores:Object.fromEntries(scores.filter(({select}) => select.value)
        .map(({field,select}) => [field,Number(select.value)])),
      lowScoreReason:redactText(reason.value.trim(),secret),usable:usable.checked
    }))
    await put('settings',ratingKey(pair.id),{pairId:pair.id,ratedAt:now(),audioProfile,ratings,
      preferredGroup:element('preference').value})
    status('rating-status',pair.reviewOnly ? '已保存。听完这批记录后可下载评分 ZIP 回传。'
      : '评分已保存在这个浏览器。')
    if (resultsPanel.open) void refreshResults()
  } catch (error) {
    status('rating-status',error.message,true)
  } finally {
    saving = false
    updateResultControls()
  }
})

const allHaveScores = () => jobs.length === 2 && jobs.every(job => job.score)

async function finishGroups(configuration) {
  const work = async () => {
    for (const job of jobs) {
      const latest = await get('settings',runKey(job.id))
      if (latest) Object.assign(job,latest)
      if (job.phase === 'failed') await recoverTimbreAliases(job,persistRun)
    }
    const timer = setInterval(updateCallDetails,1000)
    try {
      const runnable = jobs.filter(job => configuration || job.score)
      const settled = await Promise.allSettled(runnable.map(job => runGroup(job,configuration)))
      const storageError = settled.find(item => item.status === 'rejected')
      if (storageError) throw storageError.reason
      if (!pendingRecord()) return showReady()
      const unfinished = jobs.filter(job => job.phase !== 'ready')
      const errors = unfinished.map(job => job.error).filter(Boolean)
      status('progress', '还有 ' + unfinished.length + ' 组未完成。' + errors.join('；'), true)
    } finally {
      clearInterval(timer)
      updateCallDetails()
    }
  }
  if (navigator.locks) await navigator.locks.request('ringo-ab-' + pair.id,work)
  else await work()
}

async function act(work) {
  if (busy || resultBusy) return
  busy = true
  updateControls()
  try { await work() }
  catch (error) { status('progress',redactText(error.message,element('key').value.trim()),true) }
  finally { busy = false; updateControls() }
}

photoInput.addEventListener('change', () => {
  const photo = photoInput.files[0]
  if (!photo) return
  hideRatings()
  showPhoto(photo,photo.name)
  element('group-progress').hidden = true
  if (pair) history.value = ''
  status('progress','已选择照片，可以生成两组盲听。')
  updateControls()
})

element('generate-ab').addEventListener('submit',event => {
  event.preventDefault()
  void act(async () => {
    const photo = photoInput.files[0]
    const supplied = photo || !allHaveScores() ? getConfiguration() : undefined
    if (photo) await newPair(photo,supplied)
    else if (supplied && (supplied.model !== pair.model || supplied.endpoint !== pair.endpoint))
      throw new Error('请用这场对照原先的模型和接入地址继续。')
    await finishGroups(supplied)
  })
})

async function openPair(id) {
  const group = await get('settings',pairKey(id))
  if (!group) throw new Error('本地盲听记录缺失。')
  const records = await Promise.all(group.ids.map(id => get('settings',runKey(id))))
  if (records.some(job => !job)) throw new Error('本地编配记录缺失。')
  pair = group
  jobs = records.map(record => ({...record, photo:group.photo}))
  photoInput.value = ''
  showPhoto(group.photo,group.name)
  hideRatings()
  refreshHistory()
  element('count').value = pair.count
  if (pair.reviewOnly) return showReady()
  element('model').value = pair.model
  element('endpoint').value = pair.endpoint
  for (const job of jobs) {
    if (job.phase === 'ready' && !await getBlindAudio(job)) job.phase = 'rendering'
  }
  if (!pendingRecord()) return showReady()
  if (allHaveScores() || jobs.some(job => job.phase === 'failed' && job.partial?.score)) {
    status('progress','正在检查已保存的编配…')
    return finishGroups()
  }
  status('progress','已找回上次进度。填写 Key 后可继续。')
  updateCallDetails()
}

history.addEventListener('change',() => void act(async () => {
  const selected = history.value
  await openPair(selected)
  const saved = await get('settings',libraryKey)
  await put('settings',libraryKey,{...saved,selected})
}))

function updateResultControls() {
  downloadRecords.disabled = busy || resultBusy || saving || (!library?.pairs.some(item => !item.reviewOnly) && !hasSamples)
  importResults.disabled = busy || resultBusy || saving
  shareListening.disabled = busy || resultBusy || saving || !library?.pairs.some(item => !item.reviewOnly)
  downloadFeedback.disabled = busy || resultBusy || saving
}

const printable = value => value === null ? '—' : value.toFixed(2)
async function refreshResults() {
  try {
    const samples = await loadSamples(library?.pairs ?? [])
    const result = summarize(samples)
    hasSamples = result.sampleCount > 0
    updateResultControls()
    element('sample-count').textContent =
      result.sampleCount + ' 条评分 · ' + result.photoCount + ' 张图 · ' + result.reviewerCount + ' 个评审来源'
    element('conclusion').textContent = !result.votesCast
      ? '保存整体偏好后，这里会显示投票结果。'
      : result.preferredVersion
        ? '这批测试里，' + (result.preferredVersion === 'guided' ? '新版' : '现版') + '获票更多。'
        : '这批测试里，现版与新版的票数持平。'
    const rows = [
      ['整体偏好票',result.votes.current,result.votes.guided,result.votesCast],
      ...Object.entries(dimensions).map(([key,name]) => {
        const stat = result.dimensions[key]
        return [name+'均分',printable(stat.current),printable(stat.guided),stat.count]
      }),
      ['愿意留下',...['current','guided'].map(version => {
        const side = result.usability[version]
        return side.tested ? side.usable + ' / ' + side.tested : '—'
      }),'—'],
      ['平均模型耗时（秒）',printable(result.modelSeconds.current),printable(result.modelSeconds.guided),result.modelSeconds.count]
    ]
    element('result-rows').replaceChildren(...rows.map(([name,...values]) => {
      const row = node('tr')
      row.append(node('th',name,{scope:'row'}),...values.map(value => node('td',String(value))))
      return row
    }))
    element('tie-count').textContent = '差不多 ' + result.votes.tie + ' 票。未选整体偏好 ' +
      (result.sampleCount - result.votesCast) + ' 条。均分只使用两版都打了该项分数的记录。'
  } catch (error) {
    status('results-status',error.message,true)
  }
}

resultsPanel.addEventListener('toggle',() => { if (resultsPanel.open) void refreshResults() })

async function resultAction(action) {
  if (busy || resultBusy || saving) return
  resultBusy = true
  updateControls()
  try { await action() }
  catch (error) { status('results-status',error.message,true) }
  finally { resultBusy = false; updateControls() }
}

downloadRecords.addEventListener('click',() => void resultAction(async () => {
  status('results-status','正在打包盲听记录…')
  await downloadBlindRecords(library.pairs,message => status('results-status',message))
  status('results-status','盲听 ZIP 已交给浏览器下载。')
}))

importResults.addEventListener('change',() => {
  const file = importResults.files[0]
  importResults.value = ''
  if (!file) return
  void resultAction(async () => {
    status('results-status','正在读取其他评审的盲听 ZIP…')
    const result = await importReviewFeedback(file)
    await refreshResults()
    status('results-status','读取 ' + result.read + ' 条评分。汇总共 ' + element('sample-count').textContent + '。' +
      (result.unmatched ? ' 另有 ' + result.unmatched + ' 条没有找到原始对照。' : ''))
  })
})

shareListening.addEventListener('click',() => void resultAction(async () => {
  status('results-status','正在打包原 A/B 音频…')
  const result = await downloadListeningPack(library.pairs)
  status('results-status','已下载 '+result.count+' 条对照的试听 ZIP。' +
    (result.skipped ? ' 另有 '+result.skipped+' 条音频未齐全。' : ''))
}))

importListening.addEventListener('change',() => {
  const file = importListening.files[0]
  importListening.value = ''
  if (!file) return
  void act(async () => {
    status('listening-import-status','正在导入原 A/B 音频…')
    try {
      const {records,skipped} = await importListeningPack(file)
      await registerRecords(records,records[0].id)
      await openPair(records[0].id)
      status('listening-import-status','已导入 '+records.length+' 条对照。' +
        (skipped ? ' 跳过 '+skipped+' 条音频未齐全的记录。' : ''))
    } catch (error) { status('listening-import-status',error.message,true) }
  })
})

downloadFeedback.addEventListener('click',() => void resultAction(async () => {
  try {
    const count = await downloadBlindFeedback(pair)
    status('rating-status','已下载 '+count+' 条已保存评分，可发回组织者。')
  } catch (error) { status('rating-status',error.message,true) }
}))

async function restore() {
  library = await get('settings',libraryKey)
  if (!library) {
    const old = await get('settings',legacyKey)
    if (old) {
      const records = await Promise.all(old.ids.map(id => get('runs',id)))
      if (records.every(Boolean)) await savePair({
        ...old, photo:records[0].photo, name:'雪地图', createdAt:records[0].createdAt
      }, records)
    }
    library ??= {pairs:[]}
  }
  if (library.selected) await openPair(library.selected)
  else status('progress','请选择一张 JPEG 或 PNG 照片。')
}
restore().catch(error => status('progress',error.message,true))
  .finally(() => {busy = false; updateControls()})
