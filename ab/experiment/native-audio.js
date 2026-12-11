const appAudio = () => import('/main-app/src/export/audioFile.js')
const drumMidi = {kick:36, snare:38, hihat:42}
const pitches = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B']
const roleIds = {
  drums:['gm-standard-kit','deep-autumn-drums'],
  chord:['gm-electric-piano','deep-autumn-chord'],
  bass:['gm-upright-bass','deep-autumn-bass'],
  melody:['gm-15','yangqin']
}

export const nativeInstrumentOptions = Object.fromEntries(Object.entries(roleIds).map(
  ([role,[scoreId, appId]]) => [role,{[scoreId]:appId}]
))
export const nativeTimbreNames = {
  'gm-standard-kit':'深秋鼓组', 'gm-electric-piano':'深秋和弦',
  'gm-upright-bass':'深秋贝斯', 'gm-15':'扬琴'
}

function midi(note) {
  const [, pitch, octave] = /^([A-G]#?)(-?\d+)$/.exec(note) ?? []
  if (!pitch) throw new Error('伴奏音高无法转换 · ' + note)
  return (Number(octave)+1)*12+pitches.indexOf(pitch)
}

export async function freezeNativeBacking(intent) {
  const [{createChillTutorialMatrix},{collectProjectEvents,getDurationSeconds}] = await Promise.all([
    import('/main-app/src/tutorial/chillTutorialScore.js'),appAudio()
  ])
  const range = intent?.musicIntent?.tempoBpmRange ?? intent?.tempoBpmRange
  const bpm = range ? Math.round(Math.min(range.max,Math.max(range.min,64))) : 64
  const roles = ['drums','chord','bass']
  const matrix = Object.fromEntries(Object.entries(createChillTutorialMatrix()).map(([role,bars]) => [role,bars.slice(4,8)]))
  const events = collectProjectEvents({matrix,totalBars:4,trackOrder:roles})
  const tracks = roles.map(role => ({
    role,timbreId:roleIds[role][0],writing:'主 App Chill 教程第 5–8 小节',
    events:events.filter(event => event.trackId === role).flatMap(event => {
      const startTick = Math.round((event.bar*16 + event.step + (event.timingOffset ?? 0))*120)
      const durationTicks = Math.round(getDurationSeconds(event,bpm)*bpm*8)
      const velocity = Math.round((event.velocity ?? 1)*127)
      const notes = role === 'drums' ? [drumMidi[event.instrument]]
        : (role === 'chord' ? event.notes : [event.note]).map(midi)
      return notes.map(midi => ({startTick,durationTicks,midi,velocity}))
    }).sort((a,b) => a.startTick-b.startTick || a.midi-b.midi)
  }))
  return {source:'Chill 教程 · 第 5–8 小节', bpm, tracks}
}

export async function renderAppWave(candidate,nativeBanks) {
  const {renderEventsToWav} = await appAudio()
  const events = candidate.tracks.flatMap(({role,timbreId,events}) => {
    const appTimbre = nativeBanks[role]?.[timbreId]
    if (!appTimbre) throw new Error('缺少主 App 音色映射 · ' + role)
    return events.map(({startTick,durationTicks,midi,velocity}) => {
      const note = pitches[midi%12]+(Math.floor(midi/12)-1)
      return {
        type:role,trackId:role,timbreId:appTimbre,velocity:velocity/127,
        bar:Math.floor(startTick/1920),step:Math.floor(startTick%1920/120),
        timingOffset:(startTick%120)/120,durationSteps:durationTicks/120,gateDuration:role !== 'drums',
        ...(role === 'drums' ? {instrument:Object.keys(drumMidi).find(key => drumMidi[key] === midi)}
          : role === 'chord' ? {notes:[note]} : {note})
      }
    })
  })
  return renderEventsToWav(events,{totalBars:candidate.barCount,bpm:candidate.bpm},{requireSamples:true})
}
