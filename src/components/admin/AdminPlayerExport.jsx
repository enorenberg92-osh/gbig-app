import React, { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { Download, Printer } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useLocation } from '../../context/LocationContext'
import { supabase } from '../../lib/supabase'
import { dateKeyInTimeZone, formatLocalDate } from '../../lib/dateUtils'
import {
  ALL_LEAGUE_DAYS, ALL_VENUE_PLAYERS, DEFAULT_PLAYER_COLUMNS, NO_LEAGUE_DAY,
  filterPlayerExportDay, loadPlayerExport, loadPlayerExportSessions, PLAYER_EXPORT_FIELDS,
  playerCell, playerExportColumns, playerExportCsv, playerExportDays, playerExportVenue, viewPlayerExport,
} from '../../lib/playerExport'
import { Button, Input } from '../ui'
import './player-export.css'

const dateOptions = { month: 'short', day: 'numeric', year: 'numeric' }

function ReportTable({ rows, fields }) {
  return (
    <table className="player-export-table" aria-label="Player export preview">
      <thead>
        <tr>
          {fields.map(field => <th key={field.id} scope="col" data-kind={field.kind}>{field.label}</th>)}
        </tr>
      </thead>
      <tbody>
        {rows.map(player => (
          <tr key={player.id}>
            {fields.map(field => (
              <td key={field.id} data-kind={field.kind}>
                {player[field.id] == null && ['handicap', 'registered'].includes(field.id)
                  ? 'Not set' : playerCell(player[field.id])}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

export default function AdminPlayerExport({ actorId }) {
  const { appName, location, timezone } = useLocation()
  const venue = playerExportVenue(location)
  const [snapshot, setSnapshot] = useState(null)
  const [failure, setFailure] = useState(null)
  const [retry, setRetry] = useState(0)
  const [ids, setIds] = useState(DEFAULT_PLAYER_COLUMNS)
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState('name')
  const [direction, setDirection] = useState('asc')
  const [sessions, setSessions] = useState(null)
  const [sessionError, setSessionError] = useState('')
  const [scope, setScope] = useState(null)
  const [day, setDay] = useState(ALL_LEAGUE_DAYS)
  const fields = playerExportColumns(ids)
  const columnKey = fields.map(field => field.id).join(',')
  const isLeague = scope != null && scope !== ALL_VENUE_PLAYERS
  const reportKey = scope + ':' + columnKey

  useEffect(() => {
    const abort = new AbortController()
    setSessionError('')
    loadPlayerExportSessions(supabase, { location, actorId, signal: abort.signal })
      .then(available => {
        if (abort.signal.aborted) return
        setSessions(available)
        setScope(current => current === ALL_VENUE_PLAYERS || available.some(league => league.id === current)
          ? current : available.find(league => league.is_working)?.id ?? ALL_VENUE_PLAYERS)
      })
      .catch(error => {
        if (!abort.signal.aborted) setSessionError(error.message || 'League sessions could not be loaded.')
      })
    return () => abort.abort()
  }, [location, actorId, retry])

  function changeScope(next) {
    setScope(next)
    setDay(ALL_LEAGUE_DAYS)
    setSearch('')
  }

  useEffect(() => {
    if (scope == null || !columnKey) return undefined
    const abort = new AbortController()
    setFailure(null)
    setSnapshot(null)
    loadPlayerExport(supabase, {
      location, actorId, columns: columnKey.split(','), signal: abort.signal, leagueId: isLeague ? scope : null,
    })
      .then(report => {
        if (!abort.signal.aborted) setSnapshot({ ...report, key: reportKey, date: dateKeyInTimeZone(timezone) })
      })
      .catch(error => {
        if (!abort.signal.aborted) setFailure({ key: reportKey, message: error.message || 'The export could not be loaded.' })
      })
    return () => abort.abort()
  }, [location, actorId, timezone, scope, isLeague, columnKey, reportKey, retry])

  // Do not print or export a stale snapshot while changed columns reload.
  const ready = snapshot?.key === reportKey ? snapshot : null
  const failed = failure?.key === reportKey ? failure : null
  const sorting = sort === 'name' || ids.includes(sort) ? sort : 'name'
  const rows = useMemo(() => viewPlayerExport(
    filterPlayerExportDay(ready?.rows ?? [], isLeague ? day : ALL_LEAGUE_DAYS), ids, search, sorting, direction
  ), [ready, ids, search, sorting, direction, isLeague, day])
  const dayOptions = playerExportDays(ready?.rows ?? [], day)
  const dayLabel = day === ALL_LEAGUE_DAYS ? 'All days' : day === NO_LEAGUE_DAY ? 'No day set' : day
  const filtersActive = Boolean(search.trim() || (isLeague && day !== ALL_LEAGUE_DAYS))
  const clearFilters = () => { setSearch(''); setDay(ALL_LEAGUE_DAYS) }
  const asOf = ready ? formatLocalDate(ready.date, dateOptions) : ''
  const leagueDetail = isLeague && ready ? ' · ' + ready.leagueName + ' · ' + dayLabel
    : !ready?.showsLeagueFields ? '' : ready.leagueName
      ? ' · Working league: ' + ready.leagueName : ' · No working league; league fields are blank'
  const summary = 'Showing ' + rows.length + ' of ' + (ready?.rows.length ?? 0) + ' players' +
    (asOf ? ' · As of ' + asOf : '') + leagueDetail

  function downloadCsv() {
    if (!venue || !ready || !rows.length || !fields.length) return
    const file = new Blob(['\uFEFF', playerExportCsv(rows, ids)], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(file)
    const link = document.createElement('a')
    link.href = url
    const scopeLabel = isLeague
      ? (ready.leagueName + '-' + dayLabel).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-'
      : ''
    link.download = venue.filenamePrefix + '-players-' + scopeLabel + ready.date + '.csv'
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const fieldOption = field => (
    <label key={field.id} className="player-export-field">
      <input
        type="checkbox" checked={ids.includes(field.id)}
        onChange={event => {
          const checked = event.target.checked
          if (!checked && sort === field.id) setSort('name')
          setIds(current => checked ? [...current, field.id] : current.filter(id => id !== field.id))
        }}
      />
      {field.label}
    </label>
  )

  if (!venue) return null

  return (
    <section className="player-export" aria-labelledby="player-export-title">
      <Link className="player-export-back" to="/league/admin/players">‹ Back to Players</Link>
      <h2 id="player-export-title">Player export</h2>
      <p>Export a whole league session in one file, a single day, or every {venue.label} player. The CSV follows your columns, filters and sort order.</p>
      <div className="player-export-controls">
        <label>
          League session
          <select value={scope ?? ALL_VENUE_PLAYERS} disabled={!sessions} onChange={event => changeScope(event.target.value)}>
            <option value={ALL_VENUE_PLAYERS}>All {venue.label} players</option>
            {(sessions ?? []).map(league => (
              <option key={league.id} value={league.id}>
                {league.name}{league.start_date ? ' · ' + formatLocalDate(league.start_date, dateOptions) : ''}
              </option>
            ))}
          </select>
        </label>
        {isLeague && (
          <label>
            League day
            <select value={day} onChange={event => setDay(event.target.value)}>
              <option value={ALL_LEAGUE_DAYS}>All days (entire session)</option>
              {dayOptions.map(value => <option key={value} value={value}>{value === NO_LEAGUE_DAY ? 'No day set' : value}</option>)}
            </select>
          </label>
        )}
      </div>
      {isLeague && <p className="player-export-summary">Days use the saved time slot. All days also includes players with no day set.</p>}
      <details className="player-export-columns">
        <summary>Choose columns ({fields.length} selected)</summary>
        <div className="player-export-actions">
          <Button size="sm" variant="secondary" onClick={() => setIds(DEFAULT_PLAYER_COLUMNS)}>Event basics</Button>
          <Button size="sm" variant="secondary" onClick={() => setIds(PLAYER_EXPORT_FIELDS.filter(field => !field.contact).map(field => field.id))}>
            All roster fields
          </Button>
        </div>
        <fieldset className="player-export-fieldset">
          <legend>Roster</legend>
          <div className="player-export-grid">{PLAYER_EXPORT_FIELDS.filter(field => !field.contact).map(fieldOption)}</div>
        </fieldset>
        <fieldset className="player-export-fieldset">
          <legend>Staff contact fields (optional)</legend>
          <div className="player-export-grid">{PLAYER_EXPORT_FIELDS.filter(field => field.contact).map(fieldOption)}</div>
        </fieldset>
      </details>
      <div className="player-export-controls">
        <label>
          Search players
          <Input type="search" value={search} placeholder="Name or selected fields" onChange={event => setSearch(event.target.value)} />
        </label>
        <label>
          Sort by
          <select value={sorting} onChange={event => setSort(event.target.value)}>
            <option value="name">Last name</option>
            {fields.filter(field => field.id !== 'name' && field.id !== 'lastName').map(field =>
              <option key={field.id} value={field.id}>{field.label}</option>
            )}
          </select>
        </label>
        <label>
          Order
          <select value={direction} onChange={event => setDirection(event.target.value)}>
            <option value="asc">Ascending</option>
            <option value="desc">Descending</option>
          </select>
        </label>
      </div>
      {sessionError ? (
        <>
          <p role="alert">{sessionError}</p>
          <Button variant="secondary" onClick={() => setRetry(value => value + 1)}>Try again</Button>
        </>
      ) : !fields.length ? <p role="status">Choose at least one column to export.</p> : failed ? (
        <>
          <p role="alert">{failed.message}</p>
          <Button variant="secondary" onClick={() => setRetry(value => value + 1)}>Try again</Button>
        </>
      ) : !ready ? <p role="status">Loading the complete report…</p> : (
        <>
          <p className="player-export-summary" role="status">{summary}</p>
          {rows.length === 0 ? (
            filtersActive ? <Button variant="secondary" onClick={clearFilters}>Clear filters</Button>
              : <p>{isLeague ? 'No players are rostered in this league session.' : 'No players were found for ' + venue.label + '.'}</p>
          ) : (
            <>
              <div className="player-export-actions">
                <Button icon={<Download size={16} />} onClick={downloadCsv}>Download CSV ({rows.length})</Button>
                <Button variant="secondary" icon={<Printer size={16} />} onClick={() => window.print()}>Print / Save PDF</Button>
                {filtersActive && <Button variant="ghost" onClick={clearFilters}>Clear filters</Button>}
              </div>
              <div className="player-export-scroll"><ReportTable rows={rows} fields={fields} /></div>
              {createPortal(
                <div className={'gbig-player-export-print print-area' + (fields.length > 5 ? ' export-wide' : '')}>
                  <h1>{appName} · Player export</h1>
                  <p>{summary}</p>
                  <ReportTable rows={rows} fields={fields} />
                </div>,
                document.body
              )}
            </>
          )}
        </>
      )}
    </section>
  )
}