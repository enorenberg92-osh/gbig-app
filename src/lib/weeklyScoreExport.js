import { fetchAllRows } from './fetchAllRows'
import { displayHole } from './holeUtils'
import { encodeCsvValue, playerExportVenue, requireExportStaff } from './playerExport'
import { rosterScores } from './scoreSelection'

export const WEEKLY_SCORES_PATH = '/league/admin/reports/weekly-scores'
const eventFields = 'id,name,week_number,status,is_bye,course_id,start_date,end_date'
const collate = new Intl.Collator('en-US', { sensitivity: 'base', numeric: true })

export function hasWeeklyScores(location) {
  return Boolean(playerExportVenue(location))
}

const isLeagueWeek = event => Boolean(event && !event.is_bye &&
  Number.isInteger(event.week_number) && event.week_number > 0 &&
  ['open', 'closed'].includes(event.status))

async function staff(client, { location, actorId, signal }) {
  if (!hasWeeklyScores(location)) throw new Error('Weekly scores are available to venue staff only.')
  return requireExportStaff(client, location, actorId, signal)
}

async function all(makeQuery) {
  const { data, error } = await fetchAllRows(makeQuery)
  if (error) throw new Error('The complete score report could not be loaded. Please try again.')
  return data
}

export async function loadWeeklyScoreWeeks(client, { leagueId, ...scope }) {
  const protect = await staff(client, scope)
  if (!leagueId) return []
  const events = await all(() => protect(client.from('events')
    .select(eventFields).eq('location_id', scope.location.id).eq('league_id', leagueId)
    .in('status', ['open', 'closed']).order('week_number', { ascending: false }).order('id')))
  return events.filter(isLeagueWeek)
}

export async function loadWeeklyScorecard(client, { leagueId, eventId, ...scope }) {
  const protect = await staff(client, scope)
  const locationId = scope.location.id
  if (!eventId || !leagueId) throw new Error('Select a league session and week.')
  const { data: event, error } = await protect(client.from('events').select(eventFields)
    .eq('location_id', locationId).eq('league_id', leagueId).eq('id', eventId)).maybeSingle()
  if (error || event?.id !== eventId || !isLeagueWeek(event)) {
    throw new Error('This league week could not be loaded for this venue.')
  }
  const [roster, scores, courseResult] = await Promise.all([
    all(() => protect(client.from('roster_at').select('event_id,player_id,player_name,team_id,team_name')
      .eq('location_id', locationId).eq('league_id', leagueId).eq('event_id', eventId)
      .order('team_id').order('player_id'))),
    all(() => protect(client.from('scores')
      .select('id,event_id,player_id,team_id,hole_scores,handicap_used,gross_total,net_total,status,entry_type,sub_played,created_at')
      .eq('location_id', locationId).eq('event_id', eventId).eq('status', 'verified').order('id'))),
    event.course_id
      ? protect(client.from('courses').select('id,name,num_holes,start_hole')
        .eq('location_id', locationId).eq('id', event.course_id)).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ])
  if (courseResult.error) throw new Error('Course hole labels could not be loaded. Please try again.')
  if (roster.some(slot => slot.event_id !== eventId) || scores.some(score => score.event_id !== eventId)) {
    throw new Error('The report returned records outside the selected week. No file was created.')
  }
  return weeklyScorecard({ event, roster, scores, course: courseResult.data })
}

function numeric(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

export function weeklyScorecard({ event, roster, scores, course }) {
  const slotIds = new Set(roster.map(slot => slot.player_id))
  if (slotIds.has(null) || slotIds.has(undefined) || slotIds.size !== roster.length || (!roster.length && scores.length)) {
    throw new Error('This week does not have a complete, unique roster. No file was created.')
  }
  const effective = new Map(rosterScores(scores, roster).map(score => [score.player_id, score]))
  if (scores.some(score => score.status === 'verified') && !effective.size) {
    throw new Error('Verified scores could not be matched to this week’s roster. No file was created.')
  }
  const actualHoleCount = Math.max(0, ...[...effective.values()].map(score =>
    score.entry_type === 'played' && Array.isArray(score.hole_scores) ? score.hole_scores.length : 0))
  const courseHoleCount = Number.isInteger(course?.num_holes) && course.num_holes > 0 && course.num_holes <= 18
    ? course.num_holes : null
  if (actualHoleCount > 18) throw new Error('This week contains a scorecard with more than 18 holes.')
  const canLabel = courseHoleCount != null && Number.isInteger(course.start_hole) &&
    course.start_hole >= 1 && displayHole(courseHoleCount - 1, course) <= 18 && actualHoleCount <= courseHoleCount
  const holes = Array.from({ length: Math.max(courseHoleCount ?? 0, actualHoleCount) }, (_, index) =>
    canLabel ? 'Hole ' + displayHole(index, course) : 'Card slot ' + (index + 1))
  const rows = roster.map(slot => {
    const score = effective.get(slot.player_id)
    const played = score?.entry_type === 'played'
    return {
      id: slot.player_id,
      player: slot.player_name || 'Unnamed player',
      team: slot.team_name || '',
      handicap: numeric(score?.handicap_used),
      gross: numeric(score?.gross_total),
      net: numeric(score?.net_total),
      result: !score ? 'No verified score'
        : played ? (score.sub_played ? 'Sub played' : 'Played')
          : 'Missed (penalty)',
      scores: holes.map((_, i) => played ? numeric(score.hole_scores?.[i]) : null),
    }
  }).sort((a, b) => collate.compare(a.player, b.player) || collate.compare(a.team, b.team) || collate.compare(a.id, b.id))
  return { event, courseName: course?.name || '', holes, usesCardSlots: holes.length > 0 && !canLabel,
    rows, verified: effective.size }
}

export const weeklyScoreColumns = report => ['Player', 'Team', 'Handicap used', 'Gross', 'Net', 'Result', ...report.holes]
export const weeklyScoreCells = row => [row.player, row.team, row.handicap, row.gross, row.net, row.result, ...row.scores]

export function weeklyScoresCsv(report) {
  const { event, rows, courseName } = report
  return [
    ['Week', 'Event', 'Course', ...weeklyScoreColumns(report)].join(','),
    ...rows.map(row => [event.week_number, event.name, courseName, ...weeklyScoreCells(row)].map(encodeCsvValue).join(',')),
  ].join('\r\n') + '\r\n'
}

export function weeklyScoreFilename(leagueName, event, location) {
  const venue = playerExportVenue(location)
  if (!venue) throw new Error('Unknown weekly report venue.')
  const league = String(leagueName || 'league').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'league'
  const date = /^\d{4}-\d{2}-\d{2}$/.test(event.start_date) ? '-' + event.start_date : ''
  return venue.filenamePrefix + '-' + league + '-week-' + event.week_number + date + '-scores.csv'
}
