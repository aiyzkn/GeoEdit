import { kml } from '@tmcw/togeojson'
import type { RouteData, Track, TrackPoint } from '@/types/route'
import type { FeatureCollection, LineString, MultiLineString, Point } from 'geojson'

interface FeatureTracks {
  name?: string
  tracks: Track[]
}

function childElements(el: Element, localName: string): Element[] {
  return Array.from(el.children).filter((c) => c.localName === localName)
}

function childText(el: Element, localName: string): string | undefined {
  return childElements(el, localName)[0]?.textContent?.trim() || undefined
}

function parseCoords(text: string): number[][] {
  return text.trim().split(/\s+/).filter(Boolean).map((t) => t.split(',').map(Number))
}

/**
 * カシミール 3D のルートのフォルダを読む（タスク 20261218-kml-io-casmir）。
 * Folder（名前 = ルート名）の直下に Folder "Points"（点ごとの Point の Placemark。TimeStamp つき）と
 * LineString の Placemark があるものを 1 ルートにする。座標は LineString、時刻は Points から取る
 * （点の数が LineString と同じときだけ順に対応させる）。点の名前（AW0002 など）は通し番号なので読まない。
 * 読んだフォルダは doc から取り除く。
 */
function parseCasmirRoutes(doc: Document): FeatureTracks[] {
  const groups: FeatureTracks[] = []
  const folders = Array.from(doc.getElementsByTagNameNS('*', 'Folder'))
  for (const folder of folders) {
    const pointsFolder = childElements(folder, 'Folder').find((f) => childText(f, 'name') === 'Points')
    const pathPlacemark = childElements(folder, 'Placemark').find((p) => p.getElementsByTagNameNS('*', 'LineString').length > 0)
    if (!pointsFolder || !pathPlacemark) continue
    const coordsText = pathPlacemark.getElementsByTagNameNS('*', 'coordinates')[0]?.textContent ?? ''
    const coords = parseCoords(coordsText)
    if (coords.length === 0) continue

    const pts = childElements(pointsFolder, 'Placemark').map((pm) => ({
      when: pm.getElementsByTagNameNS('*', 'when')[0]?.textContent?.trim(),
    }))
    const aligned = pts.length === coords.length

    const points: TrackPoint[] = coords.map((c, i) => {
      const pt: TrackPoint = { lat: c[1], lng: c[0] }
      if (c[2] != null && !Number.isNaN(c[2])) pt.ele = c[2]
      if (aligned && pts[i].when) {
        const d = new Date(pts[i].when!)
        if (!Number.isNaN(d.getTime())) pt.time = d
      }
      return pt
    })
    const name = childText(folder, 'name')
    groups.push({ name, tracks: [{ name, points }] })
    folder.parentNode?.removeChild(folder)
  }
  return groups
}

/**
 * gx:Track（時刻つきの軌跡。Google Earth など）を持つ Placemark を読む。Placemark 1 つ = 1 ルート、
 * gx:MultiTrack の中の gx:Track はそれぞれ 1 トラックにする。
 * togeojson は時刻を別の場所（coordinateProperties.times）に入れ、2 点以下を Point にし、複数の軌跡を
 * GeometryCollection で返すので、自前で読む。読んだ gx:Track は doc から取り除く。
 */
function parseGxTracks(doc: Document): FeatureTracks[] {
  const groups: FeatureTracks[] = []
  for (const placemark of Array.from(doc.getElementsByTagNameNS('*', 'Placemark'))) {
    const name = childText(placemark, 'name')
    const tracks: Track[] = []
    for (const el of Array.from(placemark.getElementsByTagNameNS('*', 'Track'))) {
      // when と coord は同じ順・同じ数で並ぶ（KML の拡張の決まり）。数が違えば対応が分からないので時刻は使わない
      const whens = childElements(el, 'when').map((w) => w.textContent?.trim() ?? '')
      const coords = childElements(el, 'coord').map((c) => (c.textContent ?? '').trim().split(/\s+/).map(Number))
      const aligned = whens.length === coords.length
      const points: TrackPoint[] = []
      coords.forEach((c, i) => {
        // 位置の無い時刻は、空の coord で表される
        if (c.length < 2 || Number.isNaN(c[0]) || Number.isNaN(c[1])) return
        const pt: TrackPoint = { lat: c[1], lng: c[0] }
        if (c[2] != null && !Number.isNaN(c[2])) pt.ele = c[2]
        if (aligned && whens[i]) {
          const d = new Date(whens[i])
          if (!Number.isNaN(d.getTime())) pt.time = d
        }
        points.push(pt)
      })
      if (points.length === 0) continue
      tracks.push({ name, points })
      el.parentNode?.removeChild(el)
    }
    if (tracks.length > 0) groups.push({ name, tracks })
  }
  return groups
}

export function parseKml(text: string, fileName: string): RouteData[] {
  const parser = new DOMParser()
  const doc = parser.parseFromString(text, 'application/xml')

  // DOMParser は不正XMLでも例外を投げず <parsererror> 要素を返すため、明示的に検査する（基本設計書16.2）
  const parseError = doc.querySelector('parsererror')
  if (parseError) {
    throw new Error(`KMLの解析に失敗しました（不正なXML）: ${parseError.textContent?.trim().slice(0, 120) ?? ''}`)
  }

  // カシミール 3D の形（Folder <ルート名> > Folder "Points" + Placemark "Path"）は、先に 1 ルートとして読み、
  // そのフォルダを文書から外してから残りを togeojson に渡す（点を単独のウェイポイントにしないため）
  const featureGroups: FeatureTracks[] = [...parseCasmirRoutes(doc), ...parseGxTracks(doc)]

  const geojson = kml(doc) as FeatureCollection

  const standaloneWaypoints: RouteData['standaloneWaypoints'] = []

  geojson.features.forEach((feature) => {
    const name = (feature.properties?.name as string | undefined) ?? undefined
    const timeArr: string[] = feature.properties?.coordTimes ?? []

    // 図形の無い Placemark（gx:Track だけを持っていたものを含む）
    if (!feature.geometry) return

    if (feature.geometry.type === 'LineString') {
      const geom = feature.geometry as LineString
      const points: TrackPoint[] = geom.coordinates.map((coord, i) => {
        const pt: TrackPoint = { lat: coord[1], lng: coord[0] }
        if (coord[2] != null) pt.ele = coord[2]
        if (timeArr[i]) pt.time = new Date(timeArr[i])
        return pt
      })
      // Placemark（Feature）1つ = ルート1つとして扱う（複数Placemarkを1ルートに束ねない）
      featureGroups.push({ name, tracks: [{ name, points }] })
    } else if (feature.geometry.type === 'MultiLineString') {
      const geom = feature.geometry as MultiLineString
      const tracks: Track[] = geom.coordinates.map((line, segIdx) => {
        const times: string[] = Array.isArray(timeArr[0]) ? (timeArr[segIdx] as unknown as string[]) : timeArr
        const points: TrackPoint[] = line.map((coord, i) => {
          const pt: TrackPoint = { lat: coord[1], lng: coord[0] }
          if (coord[2] != null) pt.ele = coord[2]
          if (times[i]) pt.time = new Date(times[i])
          return pt
        })
        return { name, points }
      })
      featureGroups.push({ name, tracks })
    } else if (feature.geometry.type === 'GeometryCollection') {
      // MultiGeometry: 線はまとめて 1 ルート（線 1 本 = 1 トラック）、点は単独のウェイポイントにする
      const tracks: Track[] = []
      for (const geom of feature.geometry.geometries) {
        if (geom.type === 'LineString') {
          tracks.push({
            name,
            points: geom.coordinates.map((c) => ({ lat: c[1], lng: c[0], ...(c[2] != null ? { ele: c[2] } : {}) })),
          })
        } else if (geom.type === 'Point') {
          standaloneWaypoints.push({
            lat: geom.coordinates[1],
            lng: geom.coordinates[0],
            ele: geom.coordinates[2] ?? undefined,
            name,
            desc: feature.properties?.description as string | undefined,
          })
        }
      }
      if (tracks.length > 0) featureGroups.push({ name, tracks })
    } else if (feature.geometry.type === 'Point') {
      const geom = feature.geometry as Point
      standaloneWaypoints.push({
        lat: geom.coordinates[1],
        lng: geom.coordinates[0],
        ele: geom.coordinates[2] ?? undefined,
        name,
        desc: feature.properties?.description as string | undefined,
      })
    }
  })

  const baseName = fileName.replace(/\.kml$/i, '')

  // ラインが1本もなければ、この KML はウェイポイント（Point）のみのファイル
  if (featureGroups.length === 0) {
    return [{
      id: crypto.randomUUID(),
      name: baseName,
      sourceFormat: 'kml',
      sourceFileName: fileName,
      kind: 'waypoint',
      tracks: [],
      standaloneWaypoints,
    }]
  }

  return featureGroups.map((group, i) => ({
    id: crypto.randomUUID(),
    name: group.name ?? (featureGroups.length > 1 ? `${baseName} (${i + 1})` : baseName),
    sourceFormat: 'kml',
    sourceFileName: fileName,
    kind: 'track',
    tracks: group.tracks,
    standaloneWaypoints: i === 0 ? standaloneWaypoints : [],
  }))
}
