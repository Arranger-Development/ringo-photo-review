const melodyRole = /主旋律|主奏|旋律|主题|钩子|lead|melody|theme|hook/i
const backingRole = /伴奏|和声|铺底|背景|底噪|accomp|chord|pad|background/i

function noteAttacks(track) {
  const attacks = new Map()
  for (const {startTick,midi} of track.events)
    attacks.set(startTick,Math.max(midi,attacks.get(startTick) ?? midi))
  return [...attacks.entries()].sort(([a],[b]) => a-b).map(([,pitch]) => pitch)
}

function intervalsOf(notes) {
  return notes.slice(1).map((note,index) => note-notes[index])
}

function melodicIntervals(track) {
  const notes = noteAttacks(track)
  // Chord patterns and repeated single-note pulses are poor melody signatures.
  if (notes.length < 7 || new Set(notes).size < 3 || notes.length / track.events.length < 0.8) return []
  return intervalsOf(notes)
}

function foregroundMelodies(candidate,focus,catalog) {
  const pitched = track => catalog.byId.get(track.timbreId)?.kind === 'pitched'
  const leads = candidate.tracks.filter(track => pitched(track) && melodyRole.test(track.role))
  const foreground = focus.map(index => candidate.tracks[index]).filter(pitched)
  const foregroundLeads = foreground.filter(track => leads.includes(track))
  const tracks = foregroundLeads.length ? foregroundLeads : leads.length ? leads
    : foreground.filter(track => !backingRole.test(track.role))
  return tracks.map(melodicIntervals).filter(intervals => intervals.length)
}

function matchesMotif(first,second) {
  let previousOrder = new Uint16Array(second.length+1)
  let previousRun = new Uint16Array(second.length+1)
  let contiguous = 0
  for (const interval of first) {
    const order = new Uint16Array(second.length+1)
    const run = new Uint16Array(second.length+1)
    for (let index=1; index<=second.length; index++) {
      if (interval === second[index-1]) {
        order[index] = previousOrder[index-1]+1
        run[index] = previousRun[index-1]+1
        contiguous = Math.max(contiguous,run[index])
      } else order[index] = Math.max(previousOrder[index],order[index-1])
    }
    previousOrder = order
    previousRun = run
  }
  return contiguous >= 5 && 2*previousOrder[second.length]/(first.length+second.length) >= 0.85
}

export function findSimilarMelody(candidate,focus,arm,catalog) {
  const melodies = foregroundMelodies(candidate,focus,catalog)
  if (!melodies.length) return null
  for (const [slot,retained] of Object.entries(arm.slots)) {
    const intervals = foregroundMelodies(retained,arm.foregrounds[slot],catalog)
      .find(sequence => melodies.some(melody => matchesMotif(melody,sequence)))
    if (intervals) return {slot,intervals}
  }
  return null
}

export function verifyNewLead(candidate,index,earlier,catalog) {
  const track = candidate.tracks[index]
  const notes = noteAttacks(track)
  if (catalog.byId.get(track.timbreId)?.kind !== 'pitched' || new Set(notes).size < 3)
    throw new Error('类似风格须有一条实际演奏的新旋律，至少使用三个不同音高。')
  const intervals = intervalsOf(notes)
  for (const {candidate,leadIndex} of earlier) {
    const other = intervalsOf(noteAttacks(candidate.tracks[leadIndex]))
    if (intervals.join(',') === other.join(',') || matchesMotif(intervals,other))
      throw new Error('主旋律与参照或已保留候选过于相似，请写新的音程走向。')
  }
}
