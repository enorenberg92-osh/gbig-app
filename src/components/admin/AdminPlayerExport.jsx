import React, { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { Download, Printer } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useLocation } from '../../context/LocationContext'
import { supabase } from '../../lib/supabase'
import { dateKeyInTimeZone, formatLocalDate } from '../../lib/dateUtils'
import {
  DEFAULT_PLAYER_COLUMNS, loadPlayerExport, PLAYER_EXPORT_FIELDS, playerCell,
  playerExportColumns, playerExportCsv, viewPlayerExport,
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
  const [snapshot, setSnapshot] = useState(null)
  const [failure, setFailure] = useState(null)
  const [retry, setRetry] = useState(0)
  const [ids, setIds] = useState(DEFAULT_PLAYER_COLUMNS)
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState('name')
  const [direction, setDirection] = useState('asc')
  const fields = playerExportColumns(ids)
  const columnKey = fields.map(field => field.id).join(',')

  useEffect(() => {
    if (!columnKey) return undefined
    const abort = new AbortController()
    setFailure(null)
    setSnapshot(null)
    loadPlayerExport(supabase, { location, actorId, columns: columnKey.split(','), signal: abort.signal })
      .then(report => {
        if (!abort.signal.aborted) setSnapshot({ ...report, key: columnKey, date: dateKeyInTimeZone(timezone) })
      })
      .catch(error => {
        if (!abort.signal.aborted) setFailure({ key: columnKey, message: error.message || 'The export could not be loaded.' })
      })
    return () => abort.abort()
  }, [location, actorId, timezone, columnKey, retry])

  // Do not print or export a stale snapshot while changed columns reload.
  const ready = snapshot?.key === columnKey ? snapshot : null
  const failed = failure?.key === columnKey ? failure : null
  const sorting = sort === 'name' || ids.includes(sort) ? sort : 'name'
  const rows = useMemo(() => viewPlayerExport(ready?.rows ?? [], ids, search, sorting, direction),
    [ready, ids, search, sorting, direction])
  const asOf = ready ? formatLocalDate(ready.date, dateOptions) : ''
  const leagueDetail = !ready?.showsLeagueFields ? '' : ready.leagueName
    ? ' · Working league: ' + ready.leagueName : ' · No working league; league fields are blank'
  const summary = 'Showing ' + rows.length + ' of ' + (ready?.rows.length ?? 0) + ' players' +
    (asOf ? ' · As of ' + asOf : '') + leagueDetail

  function downloadCsv() {
    if (!ready || !rows.length || !fields.length) return
    const file = new Blob(['\uFEFF', playerExportCsv(rows, ids)], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(file)
    const link = document.createElement('a')
    link.href = url
    link.download = 'gbig-players-' + ready.date + '.csv'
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

  return (
    <section className="player-export" aria-labelledby="player-export-title">
      <Link className="player-export-back" to="/league/admin/players">‹ Back to Players</Link>
      <h2 id="player-export-title">Player export</h2>
      <p>All Green Bay players, including anyone not on a team. The download uses your search, sort and selected columns.</p>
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
      {!fields.length ? <p role="status">Choose at least one column to export.</p> : failed ? (
        <>
          <p role="alert">{failed.message}</p>
          <Button variant="secondary" onClick={() => setRetry(value => value + 1)}>Try again</Button>
        </>
      ) : !ready ? <p role="status">Loading the complete report…</p> : (
        <>
          <p className="player-export-summary" role="status">{summary}</p>
          {rows.length === 0 ? (
            search.trim() ? <Button variant="secondary" onClick={() => setSearch('')}>Clear search</Button>
              : <p>No players were found for Green Bay.</p>
          ) : (
            <>
              <div className="player-export-actions">
                <Button icon={<Download size={16} />} onClick={downloadCsv}>Download CSV ({rows.length})</Button>
                <Button variant="secondary" icon={<Printer size={16} />} onClick={() => window.print()}>Print / Save PDF</Button>
                {search.trim() && <Button variant="ghost" onClick={() => setSearch('')}>Clear search</Button>}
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