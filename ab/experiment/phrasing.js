const phraseDirections = [
  '短句与长回应：主奏先用一小组短音引出动机，随后在不同的位置拉长回应，句尾留出一段可听见的空隙。',
  '留白后入句：第一拍给伴奏或留空，主奏随后进入。后半段保留动机开头，改变入句位置或句尾的停顿。',
  '跨小节连句：让一个重要音越过内部小节线，和声变化时检查这个长音。接下来用简短的回应收束。',
  '问答：前两小节提出短句，后两小节用不同的起音间距或不同的句长回答。答句可以留在同一件乐器上。',
  '先稳后活：主奏从一个稳定的节奏型开始，在后半段用两三个更集中的音发展，再留出呼吸。',
  '先动后停：开头的短动机清楚可辨，后半段缩短成一个回应，最后给尾音或休止留下空间。',
  '变化重音：动机第二次出现时改变一个重音的位置或延音方向，伴奏维持稳定的脉搏。',
  '拆句再合：让短动机的前后两部分之间有清楚的停顿，后半段把它们接成一句，改变落点。'
]

export function phrasePlanFor(slots) {
  return slots.map(slot => ({slot, phrasing:phraseDirections[Number(slot.slice(1))-1]}))
}

const foreground = /^(?:主奏|主旋律|主导动机|旋律|切分旋律|灵动旋律|独奏|低音动机)|\b(?:lead|solo|main melody)\b/u

export function phraseRhythm(candidate) {
  const track = candidate.tracks.find(track => foreground.test(track.role.toLowerCase()) && track.events.length)
  if (!track) return null
  const beat = candidate.ticksPerBeat
  // Notes of a chord share an attack. Count them once when measuring rhythm.
  const attacks = new Map()
  for (const {startTick,durationTicks} of track.events)
    attacks.set(startTick,Math.max(attacks.get(startTick) ?? 0,durationTicks))
  const attacksPerBar = Array(candidate.barCount).fill(0)
  for (const startTick of attacks.keys()) attacksPerBar[Math.floor(startTick/(4*beat))]++
  return {
    role:track.role, timbreId:track.timbreId, attackCount:attacks.size, attacksPerBar,
    onBeatAttacks:[...attacks.keys()].filter(tick => tick % beat === 0).length,
    twoOrFourBeatAttacks:[...attacks.values()].filter(duration => duration === 2*beat || duration === 4*beat).length
  }
}
