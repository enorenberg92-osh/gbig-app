import { describe, expect, it } from 'vitest'
import {
  hasWeeklyScores, loadWeeklyScorecard, loadWeeklyScoreWeeks,
  weeklyScorecard, weeklyScoreFilename, weeklyScoresCsv,
} from './weeklyScoreExport'

const appleton = { id: 'appleton-1', slug: 'appleton' }
const scope = { actorId: 'staff-1', location: appleton, leagueId: 'fall-26', eventId: 'seven' }
const event = { id: 'seven', name: 'West Nine', week_number: 7, status: 'closed', course_id: 'west', start_date: '2026-11-16', end_date: '2026-11-22' }
const course = { id: 'west', name: 'Fictional Links', num_holes: 9, start_hole: 10 }

const slot = (player_id, player_name, team_id = 'pair', team_name = 'Team One') =>
  ({ event_id: event.id, player_id, player_name, team_id, team_name })

const score = (player_id, overrides = {}) => ({
  id: 'score-' + player_id, event_id: event.id, player_id, team_id: 'pair', handicap_used: 0,
  gross_total: 36, net_total: 36, status: 'verified', entry_type: 'played', hole_scores: Array(9).fill(4),
  ...overrides,
})
const fixtureRoster = [slot('amy', 'Amy Field'), slot('ben', 'Ben Vale'), slot('cora', 'Cora Park'), slot('drew', 'Drew Lane')]
const fixtureScores = [
  score('amy', { handicap_used: -1, net_total: 37 }),
  score('ben', { sub_played: true, handicap_used: 4, net_total: 32 }),
  score('sub', { handicap_used: 4, net_total: 32 }),
  score('cora', { id: 'penalty', entry_type: 'missed_penalty', handicap_used: 5, gross_total: 48, net_total: 43, hole_scores: [] }),
  score('drew', { status: 'pending' }),
]

function fakeClient({ membership = { role: 'admin' }, events = [event],
  scores = fixtureScores, roster = fixtureRoster, failScoreOffset = null } = {}) {
  const calls = []
  return { calls, from(table) {
    const op = { table, equals: {}, includes: {} }
    calls.push(op)
    const q = {
      select(columns) { op.select = columns; return q },
      eq(key, value) { op.equals[key] = value; return q },
      in(key, value) { op.includes[key] = value; return q },
      order() { return q },
      abortSignal() { return q },
      range(offset) {
        if (table === 'scores' && offset === failScoreOffset) return Promise.resolve({ error: 'failure' })
        const data = table === 'events' ? events : table === 'scores' ? scores.filter(s => s.status === 'verified') : roster
        return Promise.resolve({ data: data.slice(offset, offset + 2) })
      },
      maybeSingle() {
        return Promise.resolve({ data: table === 'location_admins' ? membership : table === 'events'
          ? events.find(e => e.id === op.equals.id) ?? null : course })
      },
    }
    return q
  } }
}

describe('weekly scoring export', () => {
  it('keeps every rostered player with separate stored handicap, gross, net and physical holes', () => {
    const report = weeklyScorecard({ event, course, roster: fixtureRoster, scores: fixtureScores })
    expect(report.verified).toBe(3)
    expect(report.holes).toEqual(Array.from({ length: 9 }, (_, i) => 'Hole ' + (i + 10)))
    expect(report.rows.map(row => [row.player, row.handicap, row.gross, row.net, row.result])).toEqual([
      ['Amy Field', -1, 36, 37, 'Played'], ['Ben Vale', 4, 36, 32, 'Sub played'],
      ['Cora Park', 5, 48, 43, 'Missed (penalty)'], ['Drew Lane', null, null, null, 'No verified score'],
    ])
    expect(report.rows[2].scores).toEqual(Array(9).fill(null))
    expect(report.rows[3].scores).toEqual(Array(9).fill(null))
    const csv = weeklyScoresCsv(report)
    expect(csv).toContain('Week,Event,Course,Player,Team,Handicap used,Gross,Net,Result,Hole 10,Hole 11,')
    expect(csv).toContain('"Amy Field","Team One",-1,36,37,"Played",4,4,4,4,4,4,4,4,4')
    expect(csv).toContain('"Drew Lane","Team One",,,,"No verified score",')
    expect(weeklyScoreFilename('Fall League', event, appleton)).toBe('appleton-fall-league-week-7-2026-11-16-scores.csv')
  })

  it('takes the effective verified score, preserves scratch and escapes spreadsheet formulas', () => {
    const report = weeklyScorecard({ event, course,
      roster: [slot('amy', '=1+2, "Quoted"')],
      scores: [
        score('amy', { id: 'old', handicap_used: 9, created_at: '2026-11-20' }),
        score('amy', { id: 'new', handicap_used: 0, net_total: 34, created_at: '2026-11-21' }),
      ],
    })
    expect(report.rows[0]).toMatchObject({ handicap: 0, gross: 36, net: 34 })
    expect(weeklyScoresCsv(report)).toContain(`"'=1+2, ""Quoted""","Team One",0,36,34`)
  })

  it('labels recorded slots honestly when course numbering is missing', () => {
    const report = weeklyScorecard({ event, roster: [slot('amy', 'Amy')], scores: [score('amy')] })
    expect(report.usesCardSlots).toBe(true)
    expect(report.holes[0]).toBe('Card slot 1')
    expect(report.rows[0].scores[8]).toBe(4)
  })

  it('does not produce an empty or duplicated result if the week roster is invalid', () => {
    expect(() => weeklyScorecard({ event, roster: [], scores: fixtureScores })).toThrow('roster')
    expect(() => weeklyScorecard({ event, roster: [fixtureRoster[0], fixtureRoster[0]], scores: fixtureScores })).toThrow('roster')
  })

  it('paginates the scoped Appleton roster and official scores without fields unrelated to the report', async () => {
    const client = fakeClient()
    const result = await loadWeeklyScorecard(client, scope)
    expect(result.rows).toHaveLength(4)
    expect(client.calls[0]).toMatchObject({ table: 'location_admins', equals: { user_id: 'staff-1', location_id: appleton.id } })
    expect(client.calls.find(c => c.table === 'events').equals).toEqual({ location_id: appleton.id, league_id: 'fall-26', id: 'seven' })
    for (const c of client.calls.filter(c => ['roster_at','scores'].includes(c.table))) {
      expect(c.equals).toMatchObject({ location_id: appleton.id, event_id: 'seven' })
      expect(c.select).not.toMatch(/email|phone|password/)
    }
    expect(client.calls.filter(c => c.table === 'scores')).toHaveLength(3)
    expect(client.calls.filter(c => c.table === 'roster_at')).toHaveLength(3)
  })

  it('includes open and closed numbered weeks, not drafts, byes, or separate unnumbered events', async () => {
    const c = fakeClient({ events: [
      event, { ...event, id: 'eight', week_number: 8, status: 'open' },
      { ...event, id: 'nine', week_number: 9, status: 'draft' }, { ...event, id: 'bye', is_bye: true },
      { ...event, id: 'event', week_number: null },
    ] })
    expect((await loadWeeklyScoreWeeks(c, scope)).map(row => row.id)).toEqual(['seven','eight'])
    expect(c.calls.filter(call => call.table === 'events').every(call =>
      call.equals.league_id === scope.leagueId && call.equals.location_id === appleton.id)).toBe(true)
  })

  it('allows Green Bay staff with Green Bay filters and filename', async () => {
    const greenBay = { slug: 'gbig', id: 'gbig-1' }
    expect(hasWeeklyScores(greenBay)).toBe(true)
    const venue = fakeClient()
    const result = await loadWeeklyScorecard(venue, { ...scope, location: greenBay, actorId: 'gb-staff' })
    expect(result.rows).toHaveLength(4)
    expect(venue.calls.every(call => call.equals.location_id === greenBay.id)).toBe(true)
    expect(venue.calls[0].equals.user_id).toBe('gb-staff')
    expect(weeklyScoreFilename('Fall League', event, greenBay)).toBe('gbig-fall-league-week-7-2026-11-16-scores.csv')
  })

  it('denies other venues, members, and out-of-scope events before roster access', async () => {
    const other = { slug: 'other', id: 'other-1' }
    expect(hasWeeklyScores(other)).toBe(false)
    const venue = fakeClient()
    await expect(loadWeeklyScorecard(venue, { ...scope, location: other })).rejects.toThrow('venue staff')
    expect(venue.calls).toHaveLength(0)
    const member = fakeClient({ membership: null })
    await expect(loadWeeklyScorecard(member, scope)).rejects.toThrow('staff only')
    expect(member.calls.map(c => c.table)).toEqual(['location_admins'])
    const badWeek = fakeClient()
    await expect(loadWeeklyScorecard(badWeek, { ...scope, eventId: 'other-week' })).rejects.toThrow('league week')
    expect(badWeek.calls.map(c => c.table)).toEqual(['location_admins','events'])
  })

  it('does not return a partial file on a failed later score page', async () => {
    await expect(loadWeeklyScorecard(fakeClient({ failScoreOffset: 2 }), scope)).rejects.toThrow('complete score report')
  })
})
