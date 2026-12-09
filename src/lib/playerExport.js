import { fetchAllRows } from './fetchAllRows'

export const PLAYER_EXPORT_PATH = '/league/admin/players/export'
export const DEFAULT_PLAYER_COLUMNS = ['name', 'handicap']
export const ALL_VENUE_PLAYERS = 'all-venue'
export const ALL_LEAGUE_DAYS = 'all-days'
export const NO_LEAGUE_DAY = 'no-day'
const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const shortDays = {
  mon: 'Monday', tue: 'Tuesday', tues: 'Tuesday', wed: 'Wednesday', weds: 'Wednesday',
  thu: 'Thursday', thur: 'Thursday', thurs: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday',
}

export function savedSlotDay(slot) {
  const token = cleanText(slot).match(/^([a-z]+)(?=[^a-z]|$)/i)?.[1].toLowerCase()
  return weekdays.find(day => day.toLowerCase() === token) ?? (Object.hasOwn(shortDays, token) ? shortDays[token] : NO_LEAGUE_DAY)
}

export function playerExportDays(rows, selected = ALL_LEAGUE_DAYS) {
  const present = new Set(rows.map(row => row.day))
  present.add(selected)
  return [...weekdays, NO_LEAGUE_DAY].filter(day => present.has(day))
}

export function filterPlayerExportDay(rows, day) {
  return day === ALL_LEAGUE_DAYS ? rows : rows.filter(row => row.day === day)
}
export const PLAYER_EXPORT_FIELDS = [
  { id: 'name', label: 'Name' },
  { id: 'firstName', label: 'First name' },
  { id: 'lastName', label: 'Last name' },
  { id: 'handicap', label: 'Current handicap', kind: 'number' },
  { id: 'registered', label: 'Registered handicap', kind: 'number', column: 'starting_handicap' },
  { id: 'locked', label: 'Handicap locked', kind: 'boolean', column: 'handicap_locked' },
  { id: 'teamNumber', label: 'Team number', kind: 'number', league: 'team' },
  { id: 'team', label: 'Team name', league: 'team' },
  { id: 'slot', label: 'Saved time slot', column: 'time_slot' },
  { id: 'skins', label: 'League skins', kind: 'boolean', league: 'skins' },
  { id: 'email', label: 'Email', column: 'email', contact: true },
  { id: 'phone', label: 'Phone', column: 'phone', contact: true },
]

const fieldMap = new Map(PLAYER_EXPORT_FIELDS.map(field => [field.id, field]))
const byText = new Intl.Collator('en-US', { sensitivity: 'base', numeric: true })
const adminRoles = new Set(['admin', 'super_admin'])
const exportVenues = new Map([
  ['gbig', { label: 'Green Bay', filenamePrefix: 'gbig' }],
  ['appleton', { label: 'Appleton', filenamePrefix: 'appleton' }],
])
const cleanText = value => typeof value === 'string' ? value.trim() : ''
const textOrNull = value => cleanText(value) || null
const boolOrNull = value => typeof value === 'boolean' ? value : null

export function playerExportVenue(location) {
  return location?.id ? exportVenues.get(location.slug) ?? null : null
}

export function hasPlayerExport(location) {
  return Boolean(playerExportVenue(location))
}

export function playerExportColumns(ids) {
  const chosen = new Set(ids)
  return PLAYER_EXPORT_FIELDS.filter(field => chosen.has(field.id))
}

function readNumber(value) {
  if (!(typeof value === 'number' || (typeof value === 'string' && value.trim()))) return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

async function complete(makeQuery) {
  const { data, error } = await fetchAllRows(makeQuery)
  if (error) throw new Error('The complete report could not be loaded. Please try again.')
  return data
}

export async function requireExportStaff(client, location, actorId, signal) {
  if (!hasPlayerExport(location) || !actorId) throw new Error('This export is for this venue’s staff only.')

  // Recheck the venue-specific role before loading any exporter data.
  // Existing Supabase policies and the app's admin gate remain unchanged.
  const locationId = location.id
  const addSignal = query => signal ? query.abortSignal(signal) : query
  const { data: membership, error: authError } = await addSignal(client
    .from('location_admins').select('role').eq('user_id', actorId).eq('location_id', locationId))
    .maybeSingle()
  if (authError) throw new Error('Staff access could not be verified. Please try again.')
  if (!adminRoles.has(membership?.role)) throw new Error('This export is for this venue’s staff only.')
  return addSignal
}

export async function loadPlayerExportSessions(client, { location, actorId, signal }) {
  const addSignal = await requireExportStaff(client, location, actorId, signal)
  return complete(() => addSignal(client.from('league_config')
    .select('id,name,start_date,is_working').eq('location_id', location.id)
    .order('start_date', { ascending: false, nullsFirst: false }).order('id')))
}

export async function loadPlayerExport(client, { location, actorId, columns, leagueId = null, signal }) {
  const addSignal = await requireExportStaff(client, location, actorId, signal)
  const locationId = location.id
  const fields = playerExportColumns(columns)
  const ids = new Set(fields.map(field => field.id))
  const wantsTeams = fields.some(field => field.league === 'team')
  const wantsSkins = ids.has('skins')
  const readCols = ['id', 'name', 'first_name', 'last_name',
    ...(ids.has('handicap') ? ['handicap'] : []),
    ...(leagueId && !ids.has('slot') ? ['time_slot'] : []),
    ...fields.flatMap(field => field.column ? [field.column] : [])]

  let league = null
  if (leagueId || wantsTeams || wantsSkins) {
    let query = client.from('league_config').select('id,name').eq('location_id', locationId)
    query = leagueId ? query.eq('id', leagueId) : query.eq('is_working', true)
    const { data, error } = await addSignal(query).maybeSingle()
    if (error || (leagueId && (!data || data.id !== leagueId))) {
      throw new Error('The selected league session could not be loaded for this venue.')
    }
    league = data
  }

  const [teams, skins] = await Promise.all([
    league && (leagueId || wantsTeams)
      ? complete(() => addSignal(client.from('teams').select('id,name,player1_id,player2_id')
        .eq('location_id', locationId).eq('league_id', league.id).order('created_at').order('id')))
      : [],
    league && wantsSkins
      ? complete(() => addSignal(client.from('league_skins_enrollments').select('player_id,enrolled')
        .eq('location_id', locationId).eq('league_id', league.id).order('player_id')))
      : [],
  ])
  // Match Admin > Players: the selected league's current team slots
  // define its roster. Never infer membership from a player's saved day.
  const teamByPlayer = new Map()
  teams.forEach((team, index) => {
    for (const player of [team.player1_id, team.player2_id]) {
      if (player && !teamByPlayer.has(player)) teamByPlayer.set(player, { team: textOrNull(team.name), teamNumber: index + 1 })
    }
  })
  const rosterIds = leagueId ? [...teamByPlayer.keys()] : null
  const players = []
  function playersQuery() {
    return client.from('players').select(readCols.join(',')).eq('location_id', locationId).order('id')
  }
  if (rosterIds) {
    // Chunk IN filters so even a large season fits the REST URL limit.
    for (let index = 0; index < rosterIds.length; index += 75) {
      const batch = rosterIds.slice(index, index + 75)
      players.push(...await complete(() => addSignal(playersQuery().in('id', batch))))
    }
    const loadedIds = new Set(players.map(player => player.id))
    if (players.length !== rosterIds.length || rosterIds.some(id => !loadedIds.has(id))) {
      throw new Error('Some players on this league roster could not be loaded. Please try again.')
    }
  } else {
    players.push(...await complete(() => addSignal(playersQuery())))
  }
  const enrolled = new Set(skins.filter(row => row.enrolled).map(row => row.player_id))

  return {
    leagueName: league?.name ?? null,
    showsLeagueFields: Boolean(leagueId || wantsTeams || wantsSkins),
    rows: players.map(player => {
      const firstName = textOrNull(player.first_name)
      const lastName = textOrNull(player.last_name)
      const name = cleanText(player.name) || [firstName, lastName].filter(Boolean).join(' ') || 'Unnamed player'
      const surname = lastName || (name.includes(',') ? name.split(',')[0].trim() : name.split(/\s+/).at(-1))
      const row = { id: player.id, name, surname, firstName, lastName }
      if (ids.has('handicap')) row.handicap = readNumber(player.handicap)
      if (ids.has('registered')) row.registered = readNumber(player.starting_handicap)
      if (ids.has('locked')) row.locked = boolOrNull(player.handicap_locked)
      if (ids.has('teamNumber')) row.teamNumber = teamByPlayer.get(player.id)?.teamNumber ?? null
      if (ids.has('team')) row.team = teamByPlayer.get(player.id)?.team ?? null
      if (ids.has('slot')) row.slot = textOrNull(player.time_slot)
      if (leagueId) row.day = savedSlotDay(player.time_slot)
      if (ids.has('skins')) row.skins = league ? enrolled.has(player.id) : null
      if (ids.has('email')) row.email = textOrNull(player.email)
      if (ids.has('phone')) row.phone = textOrNull(player.phone)
      return row
    }),
  }
}

export function playerCell(value) {
  return typeof value === 'boolean' ? (value ? 'Yes' : 'No') : value ?? ''
}

const normalize = value => String(value).normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()

export function viewPlayerExport(rows, columns, search, sort = 'name', direction = 'asc') {
  const tokens = normalize(search).trim().split(/\s+/).filter(Boolean)
  const searchKeys = new Set(['name', 'firstName', 'lastName', ...columns])
  const matching = tokens.length ? rows.filter(row => {
    const text = normalize([...searchKeys].map(key => playerCell(row[key])).join(' '))
    return tokens.every(token => text.includes(token))
  }) : rows
  const sortId = sort === 'name' || searchKeys.has(sort) ? sort : 'name'
  const kind = fieldMap.get(sortId)?.kind
  const sign = direction === 'desc' ? -1 : 1
  const byName = (a, b) => byText.compare(a.surname, b.surname) ||
    byText.compare(a.name, b.name) || String(a.id).localeCompare(String(b.id))
  return [...matching].sort((a, b) => {
    if (sortId === 'name') return sign * byName(a, b)
    const av = a[sortId]
    const bv = b[sortId]
    if (av == null) return bv == null ? byName(a, b) : 1
    if (bv == null) return -1
    const cmp = kind === 'number' || kind === 'boolean' ? Number(av) - Number(bv) : byText.compare(av, bv)
    return cmp ? sign * cmp : byName(a, b)
  })
}

export function encodeCsvValue(value) {
  if (Number.isFinite(value)) return String(value)
  if (value == null) return ''
  const text = String(playerCell(value))
  // Staff-entered text that looks like a formula stays text in spreadsheets.
  const safe = /^\s*[=+\-@]/u.test(text) || /^[\t\r\n]/u.test(text) ? "'" + text : text
  return '"' + safe.replaceAll('"', '""') + '"'
}

export function playerExportCsv(rows, ids) {
  const fields = playerExportColumns(ids)
  return [fields.map(field => field.label).join(','), ...rows.map(row =>
    fields.map(field => encodeCsvValue(row[field.id])).join(',')
  )].join('\r\n') + '\r\n'
}
