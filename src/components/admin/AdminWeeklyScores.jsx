import React, { useEffect, useRef, useState } from 'react'
import { Download } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useLocation } from '../../context/LocationContext'
import { formatLocalDate } from '../../lib/dateUtils'
import { loadPlayerExportSessions } from '../../lib/playerExport'
import { supabase } from '../../lib/supabase'
import {
  loadWeeklyScorecard, loadWeeklyScoreWeeks, weeklyScoreCells, weeklyScoreColumns,
  weeklyScoreFilename, weeklyScoresCsv, WEEKLY_SCORES_PATH,
} from '../../lib/weeklyScoreExport'
import { Button } from '../ui'
import './weekly-scores.css'

const dateLabel = value => formatLocalDate(value, { month: 'short', day: 'numeric' })
const previewLimit = 8

export function WeeklyScoresEntry() {
  return (
    <div className="weekly-scores-entry no-print">
      <Link to={WEEKLY_SCORES_PATH}>
        <Download size={16} aria-hidden="true" />
        Weekly scores export
      </Link>
      <span>Every player’s hole-by-hole scores, handicap used, gross and net in one file.</span>
    </div>
  )
}

export default function AdminWeeklyScores({ actorId }) {
  const { location } = useLocation()
  const [sessions, setSessions] = useState(null)
  const [leagueId, setLeagueId] = useState('')
  const [weeks, setWeeks] = useState(null)
  const [weekId, setWeekId] = useState('')
  const [snapshot, setSnapshot] = useState(null)
  const [problem, setProblem] = useState('')
  const [run, setRun] = useState(0)
  const [saving, setSaving] = useState(false)
  const [downloadNote, setDownloadNote] = useState('')
  const downloadAbort = useRef(null)
  const league = sessions?.find(session => session.id === leagueId)
  const week = weeks?.find(event => event.id === weekId)
  const report = snapshot?.event.id === week?.id ? snapshot : null

  useEffect(() => () => downloadAbort.current?.abort(), [])

  useEffect(() => {
    const request = new AbortController()
    setProblem('')
    loadPlayerExportSessions(supabase, { location, actorId, signal: request.signal })
      .then(rows => {
        if (request.signal.aborted) return
        setSessions(rows)
        setLeagueId(current => rows.some(row => row.id === current)
          ? current : rows.find(row => row.is_working)?.id ?? rows[0]?.id ?? '')
      })
      .catch(error => { if (!request.signal.aborted) setProblem(error.message) })
    return () => request.abort()
  }, [location, actorId, run])

  useEffect(() => {
    if (!leagueId) return undefined
    const request = new AbortController()
    setWeeks(null)
    setWeekId('')
    setSnapshot(null)
    setProblem('')
    loadWeeklyScoreWeeks(supabase, { location, actorId, leagueId, signal: request.signal })
      .then(rows => {
        if (request.signal.aborted) return
        setWeeks(rows)
        setWeekId(rows.find(row => row.status === 'closed')?.id ?? rows[0]?.id ?? '')
      })
      .catch(error => { if (!request.signal.aborted) setProblem(error.message) })
    return () => request.abort()
  }, [location, actorId, leagueId, run])

  useEffect(() => {
    if (!leagueId || !weekId) return undefined
    const request = new AbortController()
    setSnapshot(null)
    setProblem('')
    loadWeeklyScorecard(supabase, { location, actorId, leagueId, eventId: weekId, signal: request.signal })
      .then(result => { if (!request.signal.aborted) setSnapshot(result) })
      .catch(error => { if (!request.signal.aborted) setProblem(error.message) })
    return () => request.abort()
  }, [location, actorId, leagueId, weekId, run])

  function changeLeague(next) {
    setWeekId('')
    setWeeks(null)
    setSnapshot(null)
    setDownloadNote('')
    setLeagueId(next)
  }

  async function download() {
    if (!report?.rows.length || saving || !league || !week) return
    const request = new AbortController()
    downloadAbort.current = request
    setSaving(true)
    setProblem('')
    setDownloadNote('')
    try {
      // Recheck staff access and fetch the current scorecards before delivering the file.
      const current = await loadWeeklyScorecard(supabase, {
        location, actorId, leagueId, eventId: week.id, signal: request.signal,
      })
      if (request.signal.aborted) return
      setSnapshot(current)
      if (!current.rows.length) return
      const blob = new Blob(['\uFEFF', weeklyScoresCsv(current)], { type: 'text/csv;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = weeklyScoreFilename(league.name, current.event, location)
      document.body.append(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      setDownloadNote('Downloaded ' + current.rows.length + ' player rows.')
    } catch (error) {
      if (!request.signal.aborted) { setSnapshot(null); setProblem(error.message || 'The CSV could not be downloaded.') }
    } finally {
      if (!request.signal.aborted) setSaving(false)
    }
  }

  return (
    <section className="weekly-scores" aria-labelledby="weekly-scores-title">
      <Link className="weekly-scores-back" to="/league/admin/reports">‹ Back to Reports</Link>
      <h2 id="weekly-scores-title">Weekly scores export</h2>
      <p>One CSV for everyone on that week’s league roster, across all league days.</p>
      <div className="weekly-scores-choices">
        <label>
          League session
          <select value={leagueId} disabled={saving || !sessions?.length} onChange={e => changeLeague(e.target.value)}>
            {!sessions?.length && <option value="">{sessions ? 'No league sessions' : 'Loading league sessions…'}</option>}
            {sessions?.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
        </label>
        <label>
          League week
          <select value={weekId} disabled={saving || !weeks?.length} onChange={e => {
            setSnapshot(null)
            setDownloadNote('')
            setWeekId(e.target.value)
          }}>
            {!weeks?.length && <option value="">{!leagueId ? 'Select a league' : weeks ? 'No open or closed weeks' : 'Loading weeks…'}</option>}
            {weeks?.map(row => (
              <option key={row.id} value={row.id}>
                Week {row.week_number}{row.name && row.name.toLowerCase() !== 'week ' + row.week_number ? ' · ' + row.name : ''}
                {row.start_date ? ' · ' + dateLabel(row.start_date) : ''}
                {row.status === 'open' ? ' (in progress)' : ''}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="weekly-scores-action">
        <Button size="sm" icon={<Download size={16} />} onClick={download}
          disabled={Boolean(problem) || !report?.rows.length || saving}>
          {saving ? 'Preparing CSV…' : report?.rows.length ? 'Download CSV (' + report.rows.length + ')' : 'Download CSV'}
        </Button>
        {week?.status === 'open' && <span>Week in progress. Only verified results carry scores.</span>}
      </div>
      {downloadNote && <p role="status">{downloadNote}</p>}
      {problem && <div className="weekly-scores-error" role="alert">
        {problem} <Button size="sm" variant="secondary" onClick={() => setRun(value => value + 1)}>Retry</Button>
      </div>}
      {!problem && week && !report && <p role="status">Loading everyone’s scores for Week {week.week_number}…</p>}
      {report && (
        <>
          <p className="weekly-scores-count" role="status">
            {report.rows.length} rostered · {report.verified} verified results
            {report.courseName ? ' · ' + report.courseName : ''}
          </p>
          <p className="weekly-scores-help">
            Handicap used is the value saved on the card, not today’s handicap.
            Missing cards have blank scores. Sub rounds and penalties are labeled.
          </p>
          {report.usesCardSlots && <p className="weekly-scores-help">Course numbering is unavailable for this week. Card slots show the scores in recorded order.</p>}
          {report.rows.length > 0 && <>
            <p className="weekly-scores-help">Preview: {Math.min(previewLimit, report.rows.length)} of {report.rows.length} players. The CSV includes everyone on the roster.</p>
            <div className="weekly-scores-scroll" tabIndex={0} role="region" aria-label="Scrollable weekly scorecard preview">
              <table aria-label="Weekly scorecard preview">
                <thead><tr>{weeklyScoreColumns(report).map(column => <th key={column} scope="col">{column}</th>)}</tr></thead>
                <tbody>{report.rows.slice(0, previewLimit).map(row => (
                  <tr key={row.id}>{weeklyScoreCells(row).map((value, index) => (
                    index === 0 ? <th key={index} scope="row">{value}</th> : <td key={index}>{value ?? ''}</td>
                  ))}</tr>
                ))}</tbody>
              </table>
            </div>
          </>}
        </>
      )}
    </section>
  )
}
