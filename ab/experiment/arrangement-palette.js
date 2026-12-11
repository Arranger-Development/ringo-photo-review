const palettes = [
  {
    style:/synthwave|retrowave|合成器浪潮/iu,
    anchors:['gm-81','gm-80','gm-synth-bass','gm-39','gm-warm-pad'],
    support:['gs-kit-24','gs-kit-26','gm-electric-piano']
  },
  {
    style:/电子摇滚|electro(?:nic)?[ -]rock|industrial rock|工业摇滚/iu,
    anchors:['gm-30','gm-29','gm-81','gm-synth-bass'],
    support:['gs-kit-24','gs-kit-16','gm-warm-pad']
  },
  {
    style:/chinese traditional|中国传统|国风|东方古典|丝竹/iu,
    anchors:['gm-73','gm-77','gm-107','gs-8-107','gm-46'],
    support:['gm-49','gm-warm-pad','gm-cello']
  },
  {
    style:/田园民谣|acoustic folk|folk pop|原声流行/iu,
    anchors:['gm-nylon-guitar','gm-25','gm-73','gm-74','gm-clarinet','gm-46','gm-piano'],
    support:['gm-49','gm-upright-bass','gm-cello']
  },
  {
    style:/管弦乐|电影配乐|电影交响|cinematic|orchestral|film score/iu,
    anchors:['gm-48','gm-49','gm-60','gm-61','gm-73'],
    support:['gm-47','gm-46','gm-9','gm-upright-bass','gs-kit-48']
  },
  {
    style:/节日音乐|圣诞|christmas|holiday music/iu,
    anchors:['gm-9','gm-10','gm-112','gs-12-10','gm-piano','gm-nylon-guitar','gm-73','gm-clarinet'],
    support:['gm-upright-bass','gm-warm-pad','gm-49']
  }
]

export function arrangementPalette(intent,catalog) {
  const style = intent.style?.normalize('NFKC')
  if (!style) return null
  const matched = palettes.filter(palette => palette.style.test(style))
  if (matched.length !== 1) return null
  const presetIds = list => list.filter(timbreId => catalog.byId.has(timbreId))
  const ambient = /new age|ambient|新世纪|氛围音乐/iu.test(style)
    ? ['gm-8','gm-9','gm-vibraphone','gm-warm-pad'] : []
  const anchors = presetIds([...new Set([...matched[0].anchors,...ambient])])
  if (anchors.length < 2) return null
  return {style,anchors,support:presetIds(matched[0].support),minimumAnchorTicks:960,explorationSlotsPerFour:1}
}

function soundingTicks(events) {
  let end = 0
  let total = 0
  for (const note of events) {
    const stop = note.startTick + note.durationTicks
    total += Math.max(0,stop-Math.max(end,note.startTick))
    end = Math.max(stop,end)
  }
  return total
}

export function followsArrangementPalette(candidate,palette) {
  return !palette || candidate.tracks.some(track => palette.anchors.includes(track.timbreId) &&
    soundingTicks(track.events) >= palette.minimumAnchorTicks)
}


export function allowsArrangementSlot(candidate,palette,arm,slot) {
  if (followsArrangementPalette(candidate,palette)) return true
  const blockStart = Math.floor(arm.requestedSlots.indexOf(slot)/4)*4
  const neighbors = arm.requestedSlots.slice(blockStart,blockStart+4)
  const explorations = neighbors.filter(key => arm.slots[key] && !followsArrangementPalette(arm.slots[key],palette))
  return explorations.length < palette.explorationSlotsPerFour
}
