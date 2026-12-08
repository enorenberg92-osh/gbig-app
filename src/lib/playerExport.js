import { fetchAllRows } from './fetchAllRows'

export const PLAYER_EXPORT_PATH = '/league/admin/players/export'
export const DEFAULT_PLAYER_COLUMNS = ['name', 'handicap']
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
const cleanText = value => typeof value === 'string' ? value.trim() : ''
const textOrNull = value => cleanText(value) || null
const boolOrNull = value => typeof value === 'boolean' ? value : null

export function hasPlayerExport(location) {
  return Boolean(location?.id && location.slug === 'gbig')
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

export async function loadPlayerExport(client, { location, actorId, columns, signal }) {
  if (!hasPlayerExport(location) || !actorId) throw new Error('This export is for Green Bay staff only.')

  // Recheck the venue-specific role before loading any exporter data.
  // Existing Supabase policies and the app's admin gate remain unchanged.
  const locationId = location.id
  const addSignal = query => signal ? query.abortSignal(signal) : query
  const { data: membership, error: authError } = await addSignal(client
    .from('location_admins').select('role').eq('user_id', actorId).eq('location_id', locationId))
    .maybeSingle()
  if (authError) throw new Error('Staff access could not be verified. Please try again.')
  if (!adminRoles.has(membership?.role)) throw new Error('This export is for Green Bay staff only.')

  const fields = playerExportColumns(columns)
  const ids = new Set(fields.map(field => field.id))
  const wantsTeams = fields.some(field => field.league === 'team')
  const wantsSkins = ids.has('skins')
  const readCols = ['id', 'name', 'first_name', 'last_name',
    ...(ids.has('handicap') ? ['handicap'] : []), ...fields.flatMap(field => field.column ? [field.column] : [])]

  const [players, leagueResult] = await Promise.all([
    complete(() => addSignal(client.from('players').select(readCols.join(','))
      .eq('location_id', locationId).order('id'))),
    wantsTeams || wantsSkins
      ? addSignal(client.from('league_config').select('id,name')
        .eq('location_id', locationId).eq('is_working', true)).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ])
  if (leagueResult.error) throw new Error('Working league details could not be loaded. Please try again.')
  const league = leagueResult.data
  const [teams, skins] = await Promise.all([
    league && wantsTeams
      ? complete(() => addSignal(client.from('teams').select('id,name,player1_id,player2_id')
        .eq('location_id', locationId).eq('league_id', league.id).order('created_at').order('id')))
      : [],
    league && wantsSkins
      ? complete(() => addSignal(client.from('league_skins_enrollments').select('player_id,enrolled')
        .eq('location_id', locationId).eq('league_id', league.id).order('player_id')))
      : [],
  ])
  const teamByPlayer = new Map()
  teams.forEach((team, index) => {
    for (const player of [team.player1_id, team.player2_id]) {
      if (player && !teamByPlayer.has(player)) teamByPlayer.set(player, { team: textOrNull(team.name), teamNumber: index + 1 })
    }
  })
  const enrolled = new Set(skins.filter(row => row.enrolled).map(row => row.player_id))

  return {
    leagueName: league?.name ?? null,
    showsLeagueFields: wantsTeams || wantsSkins,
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

export function playerExportCsv(rows, ids) {
  const fields = playerExportColumns(ids)
  function encode(value) {
    if (Number.isFinite(value)) return String(value)
    if (value == null) return ''
    const text = String(playerCell(value))
    // Staff-entered text that looks like a formula stays text in spreadsheets.
    const safe = /^\s*[=+\-@]/u.test(text) || /^[\t\r\n]/u.test(text) ? "'" + text : text
    return '"' + safe.replaceAll('"', '""') + '"'
  }
  return [fields.map(field => field.label).join(','), ...rows.map(row =>
    fields.map(field => encode(row[field.id])).join(',')
  )].join('\r\n') + '\r\n'
}