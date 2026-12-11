import {dimensions} from '../library.js?v=2'
import {preferenceLevels} from './fit.js?v=1'

const names = {reject:'不留',usable:'可用',favorite:'特别喜欢'}
const fields = {...dimensions,harmony:'和谐'}

export function ratingValue(rating = {}) {
  const preference = rating.preference ?? null
  const details = rating.details ?? {}
  const reason = rating.reason ?? ''
  if ((preference !== null && !Object.hasOwn(preferenceLevels,preference)) ||
    !details || typeof details !== 'object' || Array.isArray(details) ||
    Object.entries(details).some(([key,value])=>!Object.hasOwn(fields,key) || !Number.isInteger(value) || value<1 || value>5) ||
    typeof reason !== 'string' || reason.length>500) throw new Error('听评评分格式无效。')
  return {preference,details:{...details},reason:reason.trim()}
}

export const hasRating = row => Boolean(row && (row.preference || row.reason || Object.keys(row.details ?? {}).length))

function node(tag,text) {
  const result = document.createElement(tag)
  if (text !== undefined) result.textContent = text
  return result
}

export function addRatingControls(card,label,saved,onChange) {
  let {preference,details,reason} = ratingValue(saved)
  const quick = node('div')
  quick.className = 'preferences'
  quick.setAttribute('role','group')
  quick.setAttribute('aria-label',label+' 的快速评分')
  const expanded = node('details')
  expanded.append(node('summary','详细评分（可选）'))
  const grid = node('div')
  grid.className = 'dimensions training-dimensions'
  const selects = Object.entries(fields).map(([key,name])=>{
    const field = node('select')
    field.append(new Option('未评',''),...[1,2,3,4,5].map(value=>new Option(String(value),String(value))))
    field.value = details[key] ?? ''
    const label = node('label',name)
    label.append(field)
    grid.append(label)
    return {key,field}
  })
  const comment = node('textarea')
  comment.rows = 2
  comment.maxLength = 500
  comment.value = reason
  const note = node('label','备注')
  note.append(comment)
  expanded.append(grid,note)
  const update = () => onChange({
    preference,details:Object.fromEntries(selects.filter(({field})=>field.value)
      .map(({key,field})=>[key,Number(field.value)])),reason:comment.value.trim()
  })
  for (const [key,text] of Object.entries(names)) {
    const button = node('button',text)
    button.type = 'button'
    button.dataset.preference = key
    button.setAttribute('aria-pressed',String(key === preference))
    button.addEventListener('click',()=>{
      preference = preference === key ? null : key
      for (const option of quick.children) option.setAttribute('aria-pressed',String(option.dataset.preference === preference))
      update()
    })
    quick.append(button)
  }
  for (const {field} of selects) field.addEventListener('change',update)
  comment.addEventListener('input',update)
  card.append(quick,expanded)
}
