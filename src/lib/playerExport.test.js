import { describe, expect, it } from 'vitest'
import {
  ALL_LEAGUE_DAYS, DEFAULT_PLAYER_COLUMNS, NO_LEAGUE_DAY, filterPlayerExportDay,
  hasPlayerExport, loadPlayerExport, loadPlayerExportSessions, playerExportColumns, playerExportDays, savedSlotDay,
  playerExportCsv, viewPlayerExport,
} from './playerExport'
import { readCSV } from './rosterImport'

const location = { id: 'green-bay-id', slug: 'gbig' }
const staff = { location, actorId: 'staff-a', columns: DEFAULT_PLAYER_COLUMNS }

function makeClient({ role = 'admin', players = [], league = null, sessions = [], teams = [], skins = [], failAt = -1, authError = null } = {}) {
  const calls = []
  const tables = { players, teams, league_config: sessions, league_skins_enrollments: skins }
  const result = {
    calls,
    from(table) {
      const call = { table, filters: [], orders: [] }
      calls.push(call)
      return {
        select(columns) { call.columns = columns; return this },
        eq(key, value) { call.filters.push([key, value]); return this },
        order(key) { call.orders.push(key); return this },
        in(key, values) { call.ids = [key, values]; return this },
        abortSignal(signal) { call.signal = signal; return this },
        maybeSingle() { return table === 'league_config'
          ? { data: league, error: null } : { data: role && { role }, error: authError } },
        range(start, end) {
          call.range = [start, end]
          return table === 'players' && start === failAt
            ? { data: null, error: new Error('failed page') }
            : { data: (call.ids ? tables[table].filter(row => call.ids[1].includes(row[call.ids[0]])) : tables[table])
              .slice(start, Math.min(end + 1, start + 100)), error: null }
        },
      }
    },
  }
  return result
}

describe('GBIG player export', () => {
  it('only enables the feature for the Green Bay deployment', () => {
    expect(hasPlayerExport(location)).toBe(true)
    expect(hasPlayerExport({ id: 'other', slug: 'appleton' })).toBe(false)
    expect(hasPlayerExport({ slug: 'gbig' })).toBe(false)
  })

  it('requires a fresh staff role for this venue before reading player data', async () => {
    const client = makeClient({ role: 'member' })
    await expect(loadPlayerExport(client, staff)).rejects.toThrow('staff only')
    expect(client.calls).toEqual([{
      table: 'location_admins', columns: 'role', orders: [],
      filters: [['user_id', 'staff-a'], ['location_id', location.id]],
    }])
    const missing = makeClient({ role: null })
    await expect(loadPlayerExport(missing, staff)).rejects.toThrow('staff only')
    expect(missing.calls).toHaveLength(1)
    const denied = makeClient()
    await expect(loadPlayerExport(denied, { ...staff, location: { id: 'other', slug: 'appleton' } })).rejects.toThrow('staff only')
    await expect(loadPlayerExport(denied, { ...staff, actorId: undefined })).rejects.toThrow('staff only')
    expect(denied.calls).toHaveLength(0)
  })

  it('keeps every player past a smaller server cap, with no contact and no league queries by default', async () => {
    const players = Array.from({ length: 1071 }, (_, i) => ({
      id: 'id' + i, name: 'Player ' + i, first_name: 'Player',
      last_name: String(i), handicap: i % 12, phone: 'hidden', email: 'not-for-export@example.invalid',
    }))
    const client = makeClient({ role: 'super_admin', players })
    const signal = new AbortController().signal
    const result = await loadPlayerExport(client, { ...staff, signal })
    expect(result.rows).toHaveLength(1071)
    expect(result.rows.at(-1)).toEqual({
      id: 'id1070', name: 'Player 1070', surname: '1070', firstName: 'Player', lastName: '1070', handicap: 2,
    })
    expect(client.calls.slice(1).every(call => call.table === 'players' &&
      call.columns === 'id,name,first_name,last_name,handicap' && call.signal === signal &&
      call.filters.length === 1 && call.filters[0][1] === location.id && call.orders[0] === 'id')).toBe(true)
    expect(client.calls.at(-1).range[0]).toBe(1071)
  })

  it('only adds explicitly selected fields; gets working league team and skins without dropping unassigned players', async () => {
    const client = makeClient({
      league: { id: 'working', name: 'Winter League' },
      players: [
        { id: 'a', name: 'Amari Roy', starting_handicap: 8, handicap_locked: true, email: 'staff-use@example.invalid', phone: 'hidden' },
        { id: 'b', name: 'Morgan Lee', starting_handicap: null },
      ],
      teams: [{ id: 'team', name: 'Eagles', player1_id: 'a' }],
      skins: [{ player_id: 'a', enrolled: true }],
    })
    const result = await loadPlayerExport(client, { ...staff, columns: ['registered', 'team', 'teamNumber', 'skins', 'email', 'locked', 'league_password'] })
    expect(result.leagueName).toBe('Winter League')
    expect(result.rows[0]).toMatchObject({ registered: 8, locked: true, teamNumber: 1, team: 'Eagles', skins: true, email: 'staff-use@example.invalid' })
    expect(result.rows[1]).toMatchObject({ registered: null, teamNumber: null, team: null, skins: false, email: null })
    expect(client.calls.find(call => call.table === 'players').columns).toBe('id,name,first_name,last_name,starting_handicap,handicap_locked,email')
    for (const table of ['teams', 'league_skins_enrollments']) {
      expect(client.calls.find(call => call.table === table).filters).toEqual([['location_id', location.id], ['league_id', 'working']])
    }
    const noLeague = await loadPlayerExport(makeClient({ players: [{ id: 'a', name: 'Amari Roy' }] }), { ...staff, columns: ['team', 'skins'] })
    expect(noLeague.rows[0]).toMatchObject({ team: null, skins: null })
  })

  it('does not offer partial results on later-page or authorization failure', async () => {
    const failed = makeClient({ players: [{ id: 'a', name: 'Ada Lee' }], failAt: 1 })
    await expect(loadPlayerExport(failed, staff)).rejects.toThrow('complete report')
    const noAuth = makeClient({ authError: new Error('network') })
    await expect(loadPlayerExport(noAuth, staff)).rejects.toThrow('could not be verified')
    expect(noAuth.calls).toHaveLength(1)
  })

  it('searches names and chosen fields and sorts signed numbers and missing values correctly', async () => {
    const client = makeClient({ players: [
      { id: 'one', name: 'Abe Morgan', handicap: null },
      { id: 'two', name: 'Zed van Dyke', last_name: 'van Dyke', handicap: '10', time_slot: 'Friday 5 p.m.' },
      { id: 'three', name: 'Inéz Adams', handicap: '-2', time_slot: 'Friday 5 p.m.' },
      { id: 'four', name: 'Sam Lee', handicap: 0 },
      { id: 'five', name: 'Rae Booth', handicap: ' ' },
      { id: 'six', name: 'Anna Brown', handicap: 10 },
      { id: 'seven', name: 'Sam Lee', handicap: 'invalid' },
    ] })
    const cols = ['name', 'handicap', 'slot']
    const { rows } = await loadPlayerExport(client, { ...staff, columns: cols })
    const ids = (sort, order, search = '', fields = cols) => viewPlayerExport(rows, fields, search, sort, order).map(row => row.id)
    expect(ids('name', 'asc')).toEqual(['three', 'five', 'six', 'four', 'seven', 'one', 'two'])
    expect(ids('handicap', 'asc')).toEqual(['three', 'four', 'six', 'two', 'five', 'seven', 'one'])
    expect(ids('handicap', 'desc')).toEqual(['six', 'two', 'four', 'three', 'five', 'seven', 'one'])
    expect(ids('handicap', 'asc', 'inez friday')).toEqual(['three'])
    expect(ids('handicap', 'asc', 'friday', ['name', 'handicap'])).toEqual([])
    expect(rows[0].id).toBe('one')
  })

  it('exports only the selected safe columns, preserves text and numbers, and never exports credentials', () => {
    const rows = [
      { id: 'never-export', name: 'Doe, "Chip" José', handicap: -2, locked: false, phone: '+19205550123', league_password: 'hidden' },
      { name: '=1+1', handicap: 0, locked: true },
      { name: 'No Handicap', handicap: null, email: 'not-for-export@example.invalid' },
    ]
    const ids = ['name', 'handicap', 'locked', 'phone', 'league_password']
    expect(playerExportColumns(ids).map(field => field.id)).toEqual(['name', 'handicap', 'locked', 'phone'])
    expect(readCSV(playerExportCsv(rows, ids))).toEqual([
      ['Name', 'Current handicap', 'Handicap locked', 'Phone'],
      ['Doe, "Chip" José', '-2', 'No', "'+19205550123"],
      ["'=1+1", '0', 'Yes', ''],
      ['No Handicap', '', '', ''],
    ])
    expect(playerExportCsv(rows, ids)).not.toMatch(/never-export|example\.invalid|hidden/)
  })
})
describe('whole league session export', () => {
  it('only lists Green Bay sessions after the staff check', async () => {
    const session = { id: 'winter', name: 'Winter League', start_date: '2026-11-09', is_working: true }
    const client = makeClient({ sessions: [session] })
    await expect(loadPlayerExportSessions(client, staff)).resolves.toEqual([session])
    const lookup = client.calls.find(call => call.table === 'league_config')
    expect(lookup.filters).toEqual([['location_id', location.id]])
    expect(lookup.orders).toEqual(['start_date', 'id'])
    expect(lookup.columns).toBe('id,name,start_date,is_working')
    const blocked = makeClient({ role: null, sessions: [session] })
    await expect(loadPlayerExportSessions(blocked, staff)).rejects.toThrow('staff only')
    expect(blocked.calls).toHaveLength(1)
  })

  it('loads every rostered player across all weekdays, including unscheduled, but no other session', async () => {
    const players = [
      { id: 'a', name: 'Mon Adams', handicap: 7, time_slot: 'Monday 5 p.m.' },
      { id: 'b', name: 'Bea Tuesday', handicap: 3, time_slot: 'Tues 6 p.m.' },
      { id: 'c', name: 'Caz Wednesday', handicap: 0, time_slot: 'Wed-8PM' },
      { id: 'd', name: 'Dee Thursday', handicap: 8, time_slot: 'THURSDAY 10 a.m.' },
      { id: 'e', name: 'Ez NoDay', handicap: null, time_slot: null },
      { id: 'f', name: 'Fern OtherLeague', handicap: 10, time_slot: 'Tuesday 6 p.m.' },
      { id: 'g', name: 'Greer NoTeam', handicap: 12, time_slot: 'Friday' },
    ]
    const client = makeClient({ players, league: { id: 'winter', name: 'Winter League' }, teams: [
      { id: 'team1', name: 'Eagles', player1_id: 'a', player2_id: 'b' },
      { id: 'team2', name: 'Birdies', player1_id: 'c', player2_id: 'd' },
      { id: 'team3', name: 'Pars', player1_id: 'e', player2_id: 'a' },
    ] })
    const report = await loadPlayerExport(client, { ...staff, leagueId: 'winter' })
    expect(report.rows.map(row => row.id)).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(playerExportDays(report.rows)).toEqual(['Monday', 'Tuesday', 'Wednesday', 'Thursday', NO_LEAGUE_DAY])
    expect(filterPlayerExportDay(report.rows, ALL_LEAGUE_DAYS)).toHaveLength(5)
    expect(filterPlayerExportDay(report.rows, 'Tuesday').map(row => row.id)).toEqual(['b'])
    expect(filterPlayerExportDay(report.rows, NO_LEAGUE_DAY).map(row => row.id)).toEqual(['e'])
    expect(client.calls.find(call => call.table === 'teams').filters).toEqual([['location_id', location.id], ['league_id', 'winter']])
    expect(client.calls.find(call => call.table === 'players').ids).toEqual(['id', ['a', 'b', 'c', 'd', 'e']])
    const csv = readCSV(playerExportCsv(report.rows, DEFAULT_PLAYER_COLUMNS))
    expect(csv[0]).toEqual(['Name', 'Current handicap'])
    expect(csv.slice(1).map(row => row[0])).toEqual(players.slice(0, 5).map(row => row.name))
  })

  it('chunks the session player filter and rejects an inconsistent or foreign roster', async () => {
    const players = Array.from({length: 180}, (_, index) => ({ id: 'p' + index, name: 'Player ' + index }))
    const teams = Array.from({length: 90}, (_, index) => ({
      id: 't' + index, player1_id: 'p' + (index * 2), player2_id: 'p' + (index * 2 + 1),
    }))
    const overview = { players, teams, league: { id: 'winter', name: 'Winter' } }
    const client = makeClient(overview)
    expect((await loadPlayerExport(client, { ...staff, leagueId: 'winter' })).rows).toHaveLength(180)
    expect(client.calls.filter(call => call.table === 'players' && call.range[0] === 0).map(call => call.ids[1].length)).toEqual([75, 75, 30])
    await expect(loadPlayerExport(makeClient({ ...overview, players: players.slice(1) }), { ...staff, leagueId: 'winter' })).rejects.toThrow('Some players')
    const wrong = makeClient(overview)
    await expect(loadPlayerExport(wrong, { ...staff, leagueId: 'foreign' })).rejects.toThrow('selected Green Bay')
    expect(wrong.calls.some(call => call.table === 'players' || call.table === 'teams')).toBe(false)
  })

  it('accepts explicit stored day abbreviations without guessing from ambiguous values', () => {
    expect(savedSlotDay(' Mon. 5 p.m.')).toBe('Monday')
    expect(savedSlotDay('WEDS 5pm')).toBe('Wednesday')
    expect(savedSlotDay('Thurs-8')).toBe('Thursday')
    expect(savedSlotDay('11 am')).toBe(NO_LEAGUE_DAY)
    expect(savedSlotDay('constructor')).toBe(NO_LEAGUE_DAY)
  })
})