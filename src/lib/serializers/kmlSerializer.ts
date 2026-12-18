import type { RouteData, TrackPoint } from '@/types/route'

// カシミール 3D が書き出す KML と同じ構成で書き出す（タスク 20261218-kml-io-casmir）。
//   Document > 共通のスタイル（route_n / StyleMap route / route_h）
//            > Folder "Routes" > Folder <ルート名> > Folder "Points"（点ごとの Placemark）
//                                                  + Placemark "Path"（LineString）
//            > 単独のウェイポイント（Point の Placemark）
// 座標は小数 6 桁、ルートの線は既定で赤（ff0000ff）・幅 2。
// Document 直下に name は置かない。ルート名はルートのフォルダの name。

const ICON_HREF = 'http://maps.google.com/mapfiles/kml/paddle/blu-blank.png'
/** カシミール 3D が点に付ける ExtendedData の IconNumber（参考のファイルはすべてこの値） */
const ICON_NUMBER = '901001'
const DEFAULT_LINE_COLOR = 'ff0000ff'
const LINE_WIDTH = 2

function escXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function coord(lng: number, lat: number, ele?: number): string {
  return `${lng.toFixed(6)},${lat.toFixed(6)},${(ele ?? 0).toFixed(6)}`
}

/** ミリ秒を落とした UTC の ISO 8601（例 2021-01-31T09:13:47Z） */
function kmlTime(d: Date): string {
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

/** '#rrggbb' を KML の aabbggrr にする。読めなければ既定の赤 */
export function kmlLineColor(color: string | undefined): string {
  const m = color?.match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i)
  if (!m) return DEFAULT_LINE_COLOR
  return `ff${m[3]}${m[2]}${m[1]}`.toLowerCase()
}

const STYLES =
  `<Style id="route_n">\n<IconStyle>\n<Icon>\n<href>${ICON_HREF}</href>\n</Icon>\n</IconStyle>\n</Style>\n` +
  `<StyleMap id="route">\n<Pair>\n<key>normal</key>\n<styleUrl>#route_n</styleUrl>\n</Pair>\n` +
  `<Pair>\n<key>highlight</key>\n<styleUrl>#route_h</styleUrl>\n</Pair>\n</StyleMap>\n` +
  `<Style id="route_h">\n<IconStyle>\n<scale>1.2</scale>\n<Icon>\n<href>${ICON_HREF}</href>\n</Icon>\n</IconStyle>\n</Style>\n`

function pointPlacemark(pt: TrackPoint, i: number): string {
  const name = pt.waypoint?.name ?? `P${String(i + 1).padStart(4, '0')}`
  let s = `<Placemark>\n<name>${escXml(name)}</name>\n`
  if (pt.waypoint?.desc) s += `<description>${escXml(pt.waypoint.desc)}</description>\n`
  if (pt.time) s += `<TimeStamp><when>${kmlTime(pt.time)}</when></TimeStamp>\n`
  s += `<styleUrl>#route</styleUrl>\n<Point>\n<coordinates>${coord(pt.lng, pt.lat, pt.ele)}</coordinates>\n</Point>\n`
  s += `<ExtendedData>\n\t<Data name="IconNumber">\n\t\t<value>${ICON_NUMBER}</value>\n\t</Data>\n</ExtendedData>\n`
  s += `</Placemark>\n`
  return s
}

export function serializeKml(route: RouteData): string {
  let kml = `<?xml version="1.0" encoding="UTF-8"?>\n`
  kml += `<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2" xmlns:kml="http://www.opengis.net/kml/2.2" xmlns:atom="http://www.w3.org/2005/Atom">\n`
  kml += `<Document>\n`
  kml += STYLES

  const tracks = route.tracks.filter((t) => t.points.length > 0)
  if (tracks.length > 0) {
    const lineColor = kmlLineColor(route.color)
    kml += `<Folder>\n<name>Routes</name>\n`
    tracks.forEach((track, i) => {
      // ルートのフォルダ名: トラックが 1 本ならルート名、複数ならトラック名（無ければ連番）
      const folderName = tracks.length === 1 ? route.name : (track.name ?? `${route.name} (${i + 1})`)
      kml += `<Folder>\n<name>${escXml(folderName)}</name>\n`
      kml += `<Folder>\n<name>Points</name>\n`
      track.points.forEach((pt, j) => { kml += pointPlacemark(pt, j) })
      kml += `</Folder>\n`
      kml += `<Placemark>\n<name>Path</name>\n`
      kml += `<Style>\n<LineStyle>\n <color>${lineColor}</color>\n <width>${LINE_WIDTH}</width>\n</LineStyle>\n</Style>\n`
      kml += `<LineString>\n<tessellate>1</tessellate>\n<coordinates>\n`
      track.points.forEach((pt) => { kml += `${coord(pt.lng, pt.lat, pt.ele)}\n` })
      kml += `</coordinates>\n</LineString>\n</Placemark>\n`
      kml += `</Folder>\n`
    })
    kml += `</Folder>\n`
  }

  route.standaloneWaypoints.forEach((wpt, i) => {
    kml += `<Placemark>\n<name>${escXml(wpt.name ?? `Waypoint ${i + 1}`)}</name>\n`
    if (wpt.desc) kml += `<description>${escXml(wpt.desc)}</description>\n`
    if (wpt.time) kml += `<TimeStamp><when>${kmlTime(wpt.time)}</when></TimeStamp>\n`
    kml += `<styleUrl>#route</styleUrl>\n`
    kml += `<Point>\n<coordinates>${coord(wpt.lng, wpt.lat, wpt.ele)}</coordinates>\n</Point>\n`
    kml += `</Placemark>\n`
  })

  kml += `</Document>\n</kml>\n`
  return kml
}
