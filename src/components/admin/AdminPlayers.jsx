import React, { useState, useEffect } from 'react'
import { useLocation as useRouterLocation, useNavigate } from 'react-router-dom'
import {
  Users, Upload, User, Lock, Unlock, Target, KeyRound,
  CheckCircle2, BarChart3, Handshake, X, Plus, Inbox, Search, Download,
} from 'lucide-react'
import { supabase } from '../../lib/supabase'
import PlayerProfile from '../PlayerProfile'
import AdminImport from './AdminImport'
import PlayerLoginEditor, { invokePlayerLogin } from './PlayerLoginEditor'
import { useLocation } from '../../context/LocationContext'
import ConfirmDialog from '../ConfirmDialog'
import { Button, Toast, EmptyState, Input } from '../ui'
import { loadWorkingLeague } from '../../lib/leagueUtils'
import { mutationErrorMessage } from '../../lib/rpcErrors'
import { withSeasonSkinsEnrollment } from '../../lib/loadSkinsRound'
import { PLAYER_EXPORT_PATH, hasPlayerExport } from '../../lib/playerExport'

const EMPTY_PLAYER_FORM = { name: '', email: '', handicap: '', in_skins: false, handicap_locked: false, league_password: 'password' }
const EMPTY_TEAM_FORM   = { name: '', player1_id: '', player2_id: '' }

export default function AdminPlayers() {
  const { locationId, location } = useLocation()
  const [players, setPlayers]         = useState([])
  const [teams, setTeams]             = useState([])
  const [loading, setLoading]         = useState(true)
  const [showPlayerForm, setShowPlayerForm] = useState(false)
  const [playerForm, setPlayerForm]   = useState(EMPTY_PLAYER_FORM)
  const [editingPlayer, setEditingPlayer] = useState(null)
  const [loginPlayer, setLoginPlayer] = useState(null)
  const [showTeamForm, setShowTeamForm]   = useState(false)
  const [teamForm, setTeamForm]       = useState(EMPTY_TEAM_FORM)
  const [editingTeam, setEditingTeam] = useState(null)
  const [swapForm, setSwapForm]       = useState({ out: '', in: '', date: '' })
  const [saving, setSaving]           = useState(false)
  const [toast, setToast]             = useState(null)
  const [dialog, setDialog]           = useState(null)
  const [search, setSearch]           = useState('')
  const [workingLeague, setWorkingLeague] = useState(null)

  // ── URL-driven sub-view state ────────────────────────────────────────────
  // /league/admin/players            → main list + teams (default)
  // /league/admin/players/import     → CSV importer
  // /league/admin/players/:playerId  → admin-mode player profile
  //
  // Keeping this derived from the URL (instead of local state) means admins
  // can deep-link to a specific player's stats, reload without losing the
  // view, and the browser back button behaves as expected.
  const routerLocation = useRouterLocation()
  const navigate       = useNavigate()
  const subPathMatch   = routerLocation.pathname.match(/\/league\/admin\/players\/?([^/?#]*)/)
  const subPath        = (subPathMatch && subPathMatch[1]) || ''
  const isImportView   = subPath === 'import'
  const viewingProfileId = (subPath && !isImportView) ? subPath : null

  useEffect(() => { if (locationId) loadAll() }, [locationId])

  async function loadAll() {
    let league
    try { league = await loadWorkingLeague(supabase, locationId) }
    catch (error) { showToast(error.message, 'error'); setLoading(false); return }
    setWorkingLeague(league)
    const [{ data: plrs, error: plrErr }, { data: tms, error: teamErr }] = await Promise.all([
      supabase.from('players').select('*').eq('location_id', locationId).order('name'),
      supabase.from('teams').select('id, name, player1_id, player2_id').eq('location_id', locationId).eq('league_id', league.id).order('created_at', { ascending: true }),
    ])
    if (plrErr || teamErr) {
      showToast('Players and teams could not be loaded. Reload to try again.', 'error')
      setLoading(false)
      return
    }
    try {
      const enrolledPlayers = await withSeasonSkinsEnrollment(supabase, league.id, locationId, plrs || [])
      // Assignment belongs to the working league. The legacy player.team_id
      // can be stale after an edit or refer to another season.
      const teamByPlayer = new Map((tms || []).flatMap(team =>
        [team.player1_id, team.player2_id].filter(Boolean).map(id => [id, team.id])
      ))
      setPlayers(enrolledPlayers.map(player => ({ ...player, team_id: teamByPlayer.get(player.id) || null })))
    } catch (error) {
      showToast(error.message || 'Skins enrollment could not be loaded.', 'error')
      setLoading(false)
      return
    }
    setTeams(tms || [])
    setLoading(false)
  }

  function showToast(msg, type = 'success') {
    setToast({ msg, type })
    setTimeout(() => setToast(null), 3500)
  }

  // ── Player CRUD ──────────────────────────────────────────────────────────

  async function handleSavePlayer(e) {
    e.preventDefault()

    // Handicap is required by the form; still truncate + clamp on save as
    // defense in depth so a manually typed decimal or out-of-range value
    // can't sneak into the DB. Spec: integers only, [-2, 27]. If you want
    // different rules for a future league, change the floor/ceil here and
    // the defaults in handicapCalc.js DEFAULT_SETTINGS in tandem.
    const rawHcp = parseFloat(playerForm.handicap)
    const handicap = Number.isFinite(rawHcp)
      ? Math.max(-2, Math.min(27, Math.floor(rawHcp)))
      : null

    const payload = {
      name: playerForm.name.trim(),
      ...(!editingPlayer?.user_id ? { email: playerForm.email.trim().toLowerCase() || null } : {}),
      handicap,
      in_skins: playerForm.in_skins,
      handicap_locked: playerForm.handicap_locked,
      ...(!editingPlayer?.user_id ? { league_password: playerForm.league_password.trim() || 'password' } : {}),
    }

    if (editingPlayer) {
      setSaving(true)
      // Linked login: a changed email goes through the same reviewed
      // correction Manage Login uses, so roster and login change together.
      const newEmail = playerForm.email.trim().toLowerCase()
      if (editingPlayer.user_id && newEmail !== (editingPlayer.email || '').trim().toLowerCase()) {
        try {
          const { review } = await invokePlayerLogin(editingPlayer.id, 'preview', { email: newEmail })
          await invokePlayerLogin(editingPlayer.id, 'apply', { review, confirmed: true })
        } catch (err) {
          setSaving(false)
          showToast('Email not changed: ' + err.message, 'error')
          return
        }
      }
      const { error } = await supabase.rpc('admin_update_player', {
        p_player_id: editingPlayer.id,
        p_payload: payload,
      })
      setSaving(false)
      if (error) { showToast('Error: ' + mutationErrorMessage(error, 'update this player'), 'error'); return }
      showToast('Player updated!')
      setShowPlayerForm(false); setEditingPlayer(null); setPlayerForm(EMPTY_PLAYER_FORM)
      loadAll()
      return
    }

    // ── New-player duplicate check ──────────────────────────────────────────
    // Bugs this prevents: admin accidentally adds "Mike" when "Michael" already
    // exists, or re-types a name a second time thinking the first try failed.
    // We match against state (already loaded in loadAll), so no extra DB round
    // trip for the 99% of cases where there's no duplicate.
    //
    // Match rules (either one triggers the warning):
    //   • Email exact match, case-insensitive (stored lowercased, so this is
    //     effectively ==).
    //   • Name match after lowercase + collapsed whitespace.
    const trimmedName = payload.name.toLowerCase().replace(/\s+/g, ' ').trim()
    const matches = players.filter(p => {
      if (payload.email && p.email && p.email.toLowerCase().trim() === payload.email) return true
      if (trimmedName && p.name && p.name.toLowerCase().replace(/\s+/g, ' ').trim() === trimmedName) return true
      return false
    })

    if (matches.length) {
      const matchList = matches.map(p => {
        const parts = [p.name]
        if (p.email) parts.push(p.email)
        if (p.handicap != null) parts.push(`HCP ${p.handicap}`)
        return `• ${parts.join(' — ')}`
      }).join('\n')

      setDialog({
        message:
          `Heads up: a player with a matching name or email already exists in this league:\n\n` +
          `${matchList}\n\n` +
          `Add ${payload.name} anyway?`,
        confirmLabel: 'Add Anyway',
        destructive: false,
        onConfirm: () => doInsertNewPlayer(payload),
      })
      return
    }

    await doInsertNewPlayer(payload)
  }

  // Extracted insert path — called either directly (no duplicate) or from
  // the "Add Anyway" branch of the duplicate-detection dialog. Keeps the
  // Edge Function call, toast choice, and form reset all in one place.
  async function doInsertNewPlayer(payload) {
    setSaving(true)

    const { data: newPlayerId, error: insertError } = await supabase.rpc('admin_create_player', {
      p_location_id: locationId,
      p_payload: payload,
    })

    setSaving(false)
    if (insertError) { showToast('Error: ' + insertError.message, 'error'); return }

    // Automatically create a login account if an email was provided
    if (payload.email && newPlayerId) {
      try {
        // Forward the caller's access token so the Edge Function verifies
        // we're an admin for this player's location before creating anything.
        const { data: { session } } = await supabase.auth.getSession()
        const accessToken = session?.access_token
        if (!accessToken) throw new Error('You are not signed in.')

        const fnRes = await fetch(
          import.meta.env.VITE_SUPABASE_URL + '/functions/v1/create-player-account',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': 'Bearer ' + accessToken,
            },
            body: JSON.stringify({
              player_id: newPlayerId,
              email:     payload.email,
              password:  payload.league_password || 'password',
            }),
          }
        )
        const fnBody = await fnRes.json()
        if (!fnRes.ok || fnBody?.error) {
          showToast(`Player added, but account creation failed: ${fnBody?.error || fnRes.status}`, 'error')
        } else {
          showToast(`Player added & account created! They can sign in now.`)
        }
      } catch (e) {
        showToast(`Player added, but account creation failed: ${e.message}`, 'error')
      }
    } else {
      showToast('Player added! (No email — add one later to create a login.)')
    }

    setShowPlayerForm(false); setEditingPlayer(null); setPlayerForm(EMPTY_PLAYER_FORM)
    loadAll()
  }

  // Cascaded player delete.
  //
  // Previously this only unlinked team membership and attempted `.delete()` on
  // the player row — which Postgres refused because `scores.player_id`,
  // `subs.player_id`, `follows.*_id`, and `messages.*_id` all FK into
  // `players` with ON DELETE NO ACTION. That left admins with "update or
  // delete on table players violates foreign key constraint …" errors and no
  // way forward short of hand-running SQL.
  //
  // New flow: count children up front so the confirm dialog tells the admin
  // exactly what's about to vanish, then delete them in dependency order
  // inside the confirm handler. Each step checks for an error and aborts on
  // failure — we never want a half-deleted player row.
  async function handleDeletePlayer(player) {
    // Count every child table that references this player. `head: true, count: 'exact'`
    // asks Postgres for the row count without returning the rows themselves.
    let counts = { scores: 0, subs: 0, follows: 0, messages: 0 }
    try {
      const [scoresRes, subsRes, followsRes, messagesRes] = await Promise.all([
        supabase.from('scores')
          .select('id', { count: 'exact', head: true })
          .eq('player_id', player.id),
        supabase.from('subs')
          .select('id', { count: 'exact', head: true })
          .or(`player_id.eq.${player.id},sub_player_id.eq.${player.id}`),
        supabase.from('follows')
          .select('follower_id', { count: 'exact', head: true })
          .or(`follower_id.eq.${player.id},following_id.eq.${player.id}`),
        supabase.from('messages')
          .select('id', { count: 'exact', head: true })
          .or(`sender_id.eq.${player.id},recipient_id.eq.${player.id}`),
      ])
      counts = {
        scores:   scoresRes.count   ?? 0,
        subs:     subsRes.count     ?? 0,
        follows:  followsRes.count  ?? 0,
        messages: messagesRes.count ?? 0,
      }
    } catch (e) {
      // If the pre-count fails (RLS, network), fall through with zeros; the
      // admin still gets a confirm dialog and the delete will attempt anyway.
      console.warn('Pre-delete child count failed:', e)
    }

    const childLines = []
    if (counts.scores)   childLines.push(`${counts.scores} score row${counts.scores === 1 ? '' : 's'}`)
    if (counts.subs)     childLines.push(`${counts.subs} sub request${counts.subs === 1 ? '' : 's'}`)
    if (counts.follows)  childLines.push(`${counts.follows} friendship link${counts.follows === 1 ? '' : 's'}`)
    if (counts.messages) childLines.push(`${counts.messages} message${counts.messages === 1 ? '' : 's'}`)

    const preamble = `Remove ${player.name}? This cannot be undone.`
    const message  = childLines.length
      ? `${preamble}\n\nThe following will also be permanently deleted:\n• ${childLines.join('\n• ')}`
      : `${preamble}\n\nNo scores, subs, or social activity are attached to this player.`

    setDialog({
      message,
      confirmLabel: 'Remove Player',
      destructive: true,
      onConfirm: async () => {
        const { error } = await supabase.rpc('admin_delete_player', { p_player_id: player.id })
        if (error) { showToast('Error: ' + mutationErrorMessage(error, 'remove this player'), 'error'); return }
        showToast(`${player.name} and all related data removed.`)
        loadAll()
      },
    })
  }

  function handleCreateAccount(player) {
    if (!player.email) {
      showToast('Add an email address for this player first.', 'error'); return
    }
    setDialog({
      message: `Create a login account for ${player.name}?\n\nEmail: ${player.email}\nPassword: ${player.league_password || 'password'}\n\nThey can sign in immediately after this.`,
      confirmLabel: 'Create Account',
      destructive: false,
      onConfirm: async () => {
        try {
          // Forward the caller's access token so the Edge Function can verify
          // we're an admin for this player's location.
          const { data: { session } } = await supabase.auth.getSession()
          const accessToken = session?.access_token
          if (!accessToken) throw new Error('You are not signed in.')

          const fnRes = await fetch(
            import.meta.env.VITE_SUPABASE_URL + '/functions/v1/create-player-account',
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + accessToken,
              },
              body: JSON.stringify({
                player_id: player.id,
                email:     player.email,
                password:  player.league_password || 'password',
              }),
            }
          )
          const fnBody = await fnRes.json()
          if (!fnRes.ok || fnBody?.error) {
            showToast('Error: ' + (fnBody?.error || fnRes.status), 'error')
          } else {
            showToast(`Account created for ${player.name}! They can now sign in.`)
            loadAll()
          }
        } catch (e) {
          showToast('Error: ' + e.message, 'error')
        }
      },
    })
  }

  function startEditPlayer(player) {
    setPlayerForm({ name: player.name || '', email: player.email || '', handicap: (player.starting_handicap ?? player.handicap) != null ? String(player.starting_handicap ?? Math.round(player.handicap)) : '', in_skins: player.in_skins || false, handicap_locked: player.handicap_locked || false, league_password: player.league_password || 'password' })
    setEditingPlayer(player)
    setShowPlayerForm(true)
    setShowTeamForm(false)
  }

  // ── Team CRUD ────────────────────────────────────────────────────────────

  async function handleSaveTeam(e) {
    e.preventDefault()
    if (teamForm.player1_id && teamForm.player1_id === teamForm.player2_id) {
      showToast('Player 1 and Player 2 must be different.', 'error'); return
    }
    setSaving(true)

    const teamName = teamForm.name.trim() || buildAutoName()

    const payload = {
      name: teamName,
      player1_id: teamForm.player1_id || null,
      player2_id: teamForm.player2_id || null,
    }

    if (!workingLeague) { setSaving(false); showToast('Choose a working league first.', 'error'); return }
    if (!payload.player1_id || !payload.player2_id) {
      setSaving(false); showToast('A team requires exactly two players.', 'error'); return
    }
    const { error } = await supabase.rpc('admin_save_team', {
      p_team_id: editingTeam?.id || null,
      p_league_id: workingLeague.id,
      p_name: payload.name,
      p_player_ids: [payload.player1_id, payload.player2_id],
    })

    setSaving(false)
    if (error) { showToast('Error: ' + mutationErrorMessage(error, 'save this team'), 'error'); return }
    showToast(editingTeam ? 'Team updated!' : 'Team created!')
    setShowTeamForm(false); setEditingTeam(null); setTeamForm(EMPTY_TEAM_FORM)
    loadAll()
  }

  function handleDeleteTeam(team) {
    const p1 = players.find(p => p.id === team.player1_id)
    const p2 = players.find(p => p.id === team.player2_id)
    const names = [p1?.name, p2?.name].filter(Boolean).join(' & ')
    setDialog({
      message: `Delete Team ${teamNumber(team)} "${team.name}"${names ? ` (${names})` : ''}? Players will become unassigned.`,
      confirmLabel: 'Delete Team',
      onConfirm: async () => {
        const { error } = await supabase.rpc('admin_delete_team', { p_team_id: team.id })
        if (error) { showToast('Error: ' + mutationErrorMessage(error, 'delete this team'), 'error'); return }
        showToast('Team deleted.')
        loadAll()
      },
    })
  }

  async function handleMidSeasonSwap() {
    const { error } = await supabase.rpc('admin_swap_team_member', {
      p_team_id: editingTeam.id,
      p_out_player_id: swapForm.out,
      p_in_player_id: swapForm.in,
      p_effective_date: swapForm.date,
    })
    if (error) { showToast('Error: ' + mutationErrorMessage(error, 'swap players'), 'error'); return }
    showToast('Swap saved — past weeks stay with the outgoing player.')
    setSwapForm({ out: '', in: '', date: '' })
    setShowTeamForm(false); setEditingTeam(null)
    loadAll()
  }

  function startEditTeam(team) {
    setTeamForm({ name: team.name || '', player1_id: team.player1_id || '', player2_id: team.player2_id || '' })
    setSwapForm({ out: '', in: '', date: '' })
    setEditingTeam(team)
    setShowTeamForm(true)
    setShowPlayerForm(false)
  }

  function buildAutoName() {
    const p1 = players.find(p => p.id === teamForm.player1_id)
    const p2 = players.find(p => p.id === teamForm.player2_id)
    const lastName = n => n?.trim().split(' ').pop() || ''
    if (p1 && p2) return `${lastName(p1.name)}/${lastName(p2.name)}`
    if (p1) return lastName(p1.name)
    return `Team ${teams.length + 1}`
  }

  function teamNumber(team) {
    return teams.findIndex(t => t.id === team.id) + 1
  }

  // Players available for team assignment (unassigned, or already on this team)
  function availablePlayers(slot) {
    const currentTeamId = editingTeam?.id
    const otherSlot = slot === 'p1' ? teamForm.player2_id : teamForm.player1_id
    return players.filter(p =>
      (!p.team_id || p.team_id === currentTeamId) && p.id !== otherSlot
    )
  }

  const searchTerm = search.trim().toLowerCase()
  const filtered = players.filter(p =>
    p.name?.toLowerCase().includes(searchTerm) ||
    p.email?.toLowerCase().includes(searchTerm)
  )
  const matchingPlayerIds = new Set(filtered.map(p => p.id))
  const filteredTeams = teams.filter(team =>
    !searchTerm || team.name?.toLowerCase().includes(searchTerm) ||
    matchingPlayerIds.has(team.player1_id) || matchingPlayerIds.has(team.player2_id)
  )

  const unassigned = players.filter(p => !p.team_id)

  if (loading) return <div style={styles.loading}>Loading…</div>

  // ── Admin player profile view ────────────────────────────────────────────
  if (viewingProfileId) {
    return (
      <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
        <PlayerProfile
          session={null}
          playerId={viewingProfileId}
          onBack={() => navigate('/league/admin/players')}
        />
      </div>
    )
  }

  // ── Import sub-view ──────────────────────────────────────────────────────
  if (isImportView) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        <div style={styles.subNav}>
          <button
            style={{ ...styles.subNavBtn, ...(!isImportView ? styles.subNavActive : {}) }}
            onClick={() => navigate('/league/admin/players')}
          >
            <Users size={15} strokeWidth={2.25} style={{ verticalAlign: '-3px', marginRight: 6 }} />
            Players &amp; Teams
          </button>
          <button
            style={{ ...styles.subNavBtn, ...(isImportView ? styles.subNavActive : {}) }}
            onClick={() => navigate('/league/admin/players/import')}
          >
            <Upload size={15} strokeWidth={2.25} style={{ verticalAlign: '-3px', marginRight: 6 }} />
            Import from CSV
          </button>
        </div>
        <div style={{ flex: 1, overflowY: 'auto' }}>
        <AdminImport leagueId={workingLeague?.id || null} leagueName={workingLeague?.name} />
        </div>
      </div>
    )
  }

  return (
    <div style={styles.container}>
      {dialog && (
        <ConfirmDialog
          {...dialog}
          onConfirm={() => { dialog.onConfirm(); setDialog(null) }}
          onCancel={() => setDialog(null)}
        />
      )}
      {/* Sub-nav toggle */}
      <div style={styles.subNav}>
        <button
          style={{ ...styles.subNavBtn, ...(!isImportView ? styles.subNavActive : {}) }}
          onClick={() => navigate('/league/admin/players')}
        >
          <Users size={15} strokeWidth={2.25} style={{ verticalAlign: '-3px', marginRight: 6 }} />
          Players &amp; Teams
        </button>
        <button
          style={{ ...styles.subNavBtn, ...(isImportView ? styles.subNavActive : {}) }}
          onClick={() => navigate('/league/admin/players/import')}
        >
          <Upload size={15} strokeWidth={2.25} style={{ verticalAlign: '-3px', marginRight: 6 }} />
          Import from CSV
        </button>
      </div>
      <Toast toast={toast} />

      {/* ── PLAYERS SECTION ── */}
      {hasPlayerExport(location) && (
        <div>
          <Button variant="secondary" size="sm" icon={<Download size={15} />} onClick={() => navigate(PLAYER_EXPORT_PATH)}>
            Export players
          </Button>
        </div>
      )}
      {loginPlayer && loginPlayer.location_id === locationId && (
        <PlayerLoginEditor
          key={locationId + ':' + loginPlayer.id}
          playerId={loginPlayer.id}
          onClose={() => setLoginPlayer(null)}
          onSaved={() => loadAll()}
        />
      )}
      <div style={styles.sectionHeader}>
        <h2 style={styles.sectionTitle}>
          <User size={18} strokeWidth={2} style={{ verticalAlign: '-4px', marginRight: 8, color: 'var(--green-dark)' }} />
          Players
        </h2>
        <Button
          variant="primary"
          size="sm"
          icon={<Plus size={15} strokeWidth={2.5} />}
          onClick={() => { setShowPlayerForm(true); setEditingPlayer(null); setPlayerForm(EMPTY_PLAYER_FORM); setShowTeamForm(false) }}
        >
          Add Player
        </Button>
      </div>

      {showPlayerForm && (
        <div style={styles.card}>
          <h3 style={styles.cardTitle}>{editingPlayer ? 'Edit Player' : 'New Player'}</h3>
          <form onSubmit={handleSavePlayer} style={styles.form}>
            <div style={styles.fieldGroup}>
              <label style={styles.label}>Full Name *</label>
              <input style={styles.input} value={playerForm.name} onChange={e => setPlayerForm(f => ({ ...f, name: e.target.value }))} placeholder="John Smith" required />
            </div>
            <div style={styles.fieldGroup}>
              <label style={styles.label} htmlFor="player-roster-email">Roster Email</label>
              <input id="player-roster-email" type="email" style={styles.input} value={playerForm.email} required={!!editingPlayer?.user_id} onChange={e => setPlayerForm(f => ({ ...f, email: e.target.value }))} placeholder="john@example.com" />
              {editingPlayer?.user_id && <>
                <span style={styles.hint}>Changing this email also updates the player’s login. Their password stays the same.</span>
                <Button type="button" variant="secondary" size="sm" onClick={() => { setLoginPlayer(editingPlayer); setShowPlayerForm(false) }}>Manage Login</Button>
              </>}
            </div>
            {!editingPlayer?.user_id && <div style={styles.fieldGroup}>
              <label style={styles.label}>Login Password</label>
              <input
                type="text"
                style={styles.input}
                value={playerForm.league_password}
                onChange={e => setPlayerForm(f => ({ ...f, league_password: e.target.value }))}
                placeholder="password"
                autoComplete="off"
              />
              <span style={styles.hint}>Default is "password" — player can change this after logging in.</span>
            </div>}
            <div style={styles.fieldGroup}>
              <label style={styles.label}>Registered handicap</label>
              <input
                type="number"
                step="1"
                min="-2"
                max="27"
                required
                style={styles.input}
                value={playerForm.handicap}
                onChange={e => setPlayerForm(f => ({ ...f, handicap: e.target.value }))}
                placeholder="e.g. 12"
              />
              <span style={styles.hint}>Whole numbers only, -2 to 27. Counts as one round in the handicap average{editingPlayer ? ` · current playing handicap: ${editingPlayer.handicap ?? '—'}` : ''}.</span>
            </div>

            {/* Handicap Lock Toggle */}
            <div
              style={{
                ...styles.lockToggleRow,
                background: playerForm.handicap_locked ? '#fff0f0' : 'var(--gray-100)',
                border: `1.5px solid ${playerForm.handicap_locked ? '#c53030' : 'var(--gray-200)'}`,
              }}
              onClick={() => setPlayerForm(f => ({ ...f, handicap_locked: !f.handicap_locked }))}
            >
              <div style={styles.skinsToggleLeft}>
                <span style={{ display: 'flex', alignItems: 'center', color: playerForm.handicap_locked ? '#c53030' : 'var(--gray-500)' }}>
                  {playerForm.handicap_locked
                    ? <Lock size={18} strokeWidth={2} />
                    : <Unlock size={18} strokeWidth={2} />}
                </span>
                <div>
                  <div style={styles.skinsToggleLabel}>Lock Handicap</div>
                  <div style={styles.skinsToggleSub}>
                    {playerForm.handicap_locked
                      ? 'Locked — auto-recalculation will not change this handicap'
                      : 'Unlocked — handicap will update when recalculated'}
                  </div>
                </div>
              </div>
              <div style={{ ...styles.skinsToggleSwitch, background: playerForm.handicap_locked ? '#c53030' : 'var(--gray-200)' }}>
                <div style={{ ...styles.skinsToggleKnob, transform: playerForm.handicap_locked ? 'translateX(18px)' : 'translateX(0)' }} />
              </div>
            </div>

            {/* Skins Toggle */}
            <div
              style={{
                ...styles.skinsToggleRow,
                background: playerForm.in_skins ? '#fff8e1' : 'var(--gray-100)',
                border: `1.5px solid ${playerForm.in_skins ? '#f6c90e' : 'var(--gray-200)'}`,
              }}
              onClick={() => setPlayerForm(f => ({ ...f, in_skins: !f.in_skins }))}
            >
              <div style={styles.skinsToggleLeft}>
                <span style={{ display: 'flex', alignItems: 'center', color: playerForm.in_skins ? '#b45309' : 'var(--gray-500)' }}>
                  <Target size={18} strokeWidth={2} />
                </span>
                <div>
                  <div style={styles.skinsToggleLabel}>In Skins Game</div>
                  <div style={styles.skinsToggleSub}>Player's scores count toward weekly skins</div>
                </div>
              </div>
              <div style={{ ...styles.skinsToggleSwitch, background: playerForm.in_skins ? '#f6c90e' : 'var(--gray-200)' }}>
                <div style={{ ...styles.skinsToggleKnob, transform: playerForm.in_skins ? 'translateX(18px)' : 'translateX(0)' }} />
              </div>
            </div>

            <div style={styles.formActions}>
              <Button type="submit" variant="primary" fullWidth loading={saving} loadingText="Saving…">
                {editingPlayer ? 'Update Player' : 'Add Player'}
              </Button>
              <Button type="button" variant="secondary" fullWidth onClick={() => { setShowPlayerForm(false); setEditingPlayer(null) }}>
                Cancel
              </Button>
            </div>
          </form>
        </div>
      )}

      <div style={styles.card}>
        <div style={styles.cardTitleRow}>
          <div style={styles.searchWrap}>
            <Input
              type="search"
              placeholder="Search players or teams…"
              prefixIcon={<Search size={14} strokeWidth={2.25} />}
              size="sm"
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </div>
          <span style={styles.count}>{search.trim() ? filtered.length : players.length}</span>
        </div>
        {!search.trim() ? (
          <EmptyState
            icon={<Search size={36} strokeWidth={1.5} />}
            title="Search to find a player"
            description="Start typing a name or email above to see matching players."
          />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={<Inbox size={36} strokeWidth={1.5} />}
            title="No matches"
            description={`No players match "${search}".`}
          />
        ) : (
          filtered.map(player => {
            const team = player.team_id ? teams.find(t => t.id === player.team_id) : null
            const num  = team ? teamNumber(team) : null
            return (
              <div key={player.id} style={styles.playerRow}>
                <div style={styles.playerAvatar}>{(player.name || '?')[0].toUpperCase()}</div>
                <div style={styles.playerInfo}>
                  <div style={styles.playerName}>{player.name}</div>
                  <div style={styles.playerMeta}>
                    {player.email && <span>{player.email}</span>}
                    {player.handicap != null && (
                      <span>
                        · HCP {player.handicap}
                        {player.handicap_locked && (
                          <span style={styles.lockBadge} title="Handicap locked">
                            <Lock size={11} strokeWidth={2.5} />
                          </span>
                        )}
                      </span>
                    )}
                    {team
                      ? <span style={styles.teamPill}>Team {num}: {team.name}</span>
                      : <span style={styles.unpairPill}>Unassigned</span>
                    }
                    {player.in_skins
                      ? <span style={styles.skinsPill}>
                          <Target size={11} strokeWidth={2.5} style={{ verticalAlign: '-1px', marginRight: 4 }} />
                          Skins
                        </span>
                      : <span style={styles.noSkinsPill}>No Skins</span>
                    }
                    {player.user_id && <Button variant="secondary" size="sm" onClick={() => { setLoginPlayer(player); setShowPlayerForm(false) }}>Manage Login</Button>}
                  </div>
                  <div style={styles.playerMeta}>
                    {player.user_id
                      ? <span style={styles.loginPill}>
                          <CheckCircle2 size={12} strokeWidth={2.5} style={{ verticalAlign: '-2px', marginRight: 4 }} />
                          Account linked
                        </span>
                      : (
                        <Button
                          variant="primary"
                          size="sm"
                          icon={<KeyRound size={13} strokeWidth={2.25} />}
                          onClick={() => handleCreateAccount(player)}
                          style={{ background: 'var(--green-dark)', borderColor: 'var(--green-dark)', padding: '3px 10px', fontSize: 11, borderRadius: 10 }}
                        >
                          Create Account
                        </Button>
                      )
                    }
                  </div>
                </div>
                <div style={styles.rowActions}>
                  <Button variant="secondary" size="sm" onClick={() => navigate('/league/admin/players/' + player.id)} aria-label="View profile" icon={<BarChart3 size={16} strokeWidth={2} />} />
                  <Button variant="secondary" size="sm" onClick={() => startEditPlayer(player)} style={{ background: 'var(--green-xlight)', color: 'var(--green)', borderColor: 'var(--green-xlight)' }}>
                    Edit
                  </Button>
                  <Button variant="danger" size="sm" onClick={() => handleDeletePlayer(player)} aria-label="Delete player" icon={<X size={15} strokeWidth={2.5} />} />
                </div>
              </div>
            )
          })
        )}
      </div>

      {/* ── TEAMS SECTION ── */}
      <div style={styles.sectionHeader}>
        <h2 style={styles.sectionTitle}>
          <Handshake size={18} strokeWidth={2} style={{ verticalAlign: '-4px', marginRight: 8, color: 'var(--green-dark)' }} />
          Teams
        </h2>
        <Button
          variant="primary"
          size="sm"
          icon={<Plus size={15} strokeWidth={2.5} />}
          onClick={() => { setShowTeamForm(true); setEditingTeam(null); setTeamForm(EMPTY_TEAM_FORM); setShowPlayerForm(false) }}
        >
          Create Team
        </Button>
      </div>

      {showTeamForm && (
        <div style={styles.card}>
          <h3 style={styles.cardTitle}>
            {editingTeam ? `Edit Team ${teamNumber(editingTeam)}` : `New Team ${teams.length + 1}`}
          </h3>
          <form onSubmit={handleSaveTeam} style={styles.form}>
            <div style={styles.fieldGroup}>
              <label style={styles.label}>Team Name</label>
              <input
                style={styles.input}
                value={teamForm.name}
                onChange={e => setTeamForm(f => ({ ...f, name: e.target.value }))}
                placeholder={`e.g. Smith/Jones (auto-filled if blank)`}
              />
              <span style={styles.hint}>Leave blank to auto-generate from player last names</span>
            </div>
            <div style={styles.row}>
              <div style={{ ...styles.fieldGroup, flex: 1 }}>
                <label style={styles.label}>Player 1</label>
                <select style={styles.select} value={teamForm.player1_id} onChange={e => setTeamForm(f => ({ ...f, player1_id: e.target.value }))}>
                  <option value="">— Select —</option>
                  {availablePlayers('p1').map(p => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </div>
              <div style={{ ...styles.fieldGroup, flex: 1 }}>
                <label style={styles.label}>Player 2</label>
                <select style={styles.select} value={teamForm.player2_id} onChange={e => setTeamForm(f => ({ ...f, player2_id: e.target.value }))}>
                  <option value="">— Select —</option>
                  {availablePlayers('p2').map(p => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </div>
            </div>
            {unassigned.length === 0 && !editingTeam && (
              <div style={styles.infoNote}>All players are already assigned to teams.</div>
            )}
            <div style={styles.formActions}>
              <Button type="submit" variant="primary" fullWidth loading={saving} loadingText="Saving…">
                {editingTeam ? 'Update Team' : 'Create Team'}
              </Button>
              <Button type="button" variant="secondary" fullWidth onClick={() => { setShowTeamForm(false); setEditingTeam(null) }}>
                Cancel
              </Button>
            </div>
          </form>

          {/* Mid-season swap: history stays with the outgoing player; the team
              slot changes only from the effective date forward. Team edit above
              instead corrects the roster from the start of the season. */}
          {editingTeam && (
            <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px dashed var(--gray-200)' }}>
              <div style={{ ...styles.label, marginBottom: 8 }}>Mid-season swap (keeps past weeks with the outgoing player)</div>
              <div style={styles.row}>
                <select style={{ ...styles.select, flex: 1 }} value={swapForm.out} onChange={e => setSwapForm(f => ({ ...f, out: e.target.value }))}>
                  <option value="">— out —</option>
                  {[editingTeam.player1_id, editingTeam.player2_id].filter(Boolean).map(id => (
                    <option key={id} value={id}>{players.find(p => p.id === id)?.name || '?'}</option>
                  ))}
                </select>
                <select style={{ ...styles.select, flex: 1 }} value={swapForm.in} onChange={e => setSwapForm(f => ({ ...f, in: e.target.value }))}>
                  <option value="">— in —</option>
                  {unassigned.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                <input type="date" style={{ ...styles.input, width: 140 }} value={swapForm.date}
                  onChange={e => setSwapForm(f => ({ ...f, date: e.target.value }))} />
              </div>
              <Button type="button" variant="secondary" size="sm" style={{ marginTop: 8 }}
                disabled={!swapForm.out || !swapForm.in || !swapForm.date}
                onClick={handleMidSeasonSwap}>
                Swap from this date
              </Button>
            </div>
          )}
        </div>
      )}

      <div style={styles.card}>
        {teams.length === 0 ? (
          <EmptyState
            icon={<Handshake size={36} strokeWidth={1.5} />}
            title="No teams yet"
            description='Click "Create Team" above to pair players up for the league.'
          />
        ) : filteredTeams.length === 0 ? (
          <EmptyState
            icon={<Inbox size={36} strokeWidth={1.5} />}
            title="No matching teams"
            description={`No teams match "${search}".`}
          />
        ) : (
          filteredTeams.map(team => {
            const p1 = players.find(p => p.id === team.player1_id)
            const p2 = players.find(p => p.id === team.player2_id)
            // Handicaps are integers per league spec, so the sum is already an
            // integer — don't slap a trailing ".0" on it via toFixed(1).
            const combinedHcp = (p1?.handicap != null && p2?.handicap != null)
              ? String(p1.handicap + p2.handicap) : null
            return (
              <div key={team.id} style={styles.teamRow}>
                <div style={styles.teamNum}>{teamNumber(team)}</div>
                <div style={styles.teamInfo}>
                  <div style={styles.teamName}>{team.name || 'Unnamed Team'}</div>
                  <div style={styles.teamPlayers}>
                    <span>{p1 ? p1.name : <em style={{ color: 'var(--gray-300)' }}>Empty slot</em>}</span>
                    <span style={styles.ampersand}>&amp;</span>
                    <span>{p2 ? p2.name : <em style={{ color: 'var(--gray-300)' }}>Empty slot</em>}</span>
                    {combinedHcp && <span style={styles.teamHcp}>· Combined HCP {combinedHcp}</span>}
                  </div>
                </div>
                <div style={styles.rowActions}>
                  <Button variant="secondary" size="sm" onClick={() => startEditTeam(team)} style={{ background: 'var(--green-xlight)', color: 'var(--green)', borderColor: 'var(--green-xlight)' }}>
                    Edit
                  </Button>
                  <Button variant="danger" size="sm" onClick={() => handleDeleteTeam(team)} aria-label="Delete team" icon={<X size={15} strokeWidth={2.5} />} />
                </div>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}

const styles = {
  container: { padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px' },
  subNav: { display: 'flex', background: 'var(--white)', borderBottom: '1px solid var(--gray-200)', padding: '10px 16px', gap: '8px', flexShrink: 0 },
  subNavBtn: { padding: '7px 18px', borderRadius: '20px', fontSize: '13px', fontWeight: 500, color: 'var(--gray-600)', border: '1.5px solid var(--gray-200)', background: 'var(--white)', cursor: 'pointer', transition: 'all 0.15s' },
  subNavActive: { background: 'var(--green)', color: 'var(--white)', border: '1.5px solid var(--green)', fontWeight: 700 },
  loading: { padding: '40px', textAlign: 'center', color: 'var(--gray-400)' },
  sectionHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '4px' },
  sectionTitle: { fontSize: '15px', fontWeight: 700, color: 'var(--green-dark)' },
  card: { background: 'var(--white)', borderRadius: 'var(--radius)', padding: '16px', boxShadow: 'var(--shadow)', border: '1px solid var(--gray-200)' },
  cardTitleRow: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' },
  cardTitle: { fontSize: '14px', fontWeight: 700, color: 'var(--green-dark)', textTransform: 'uppercase', letterSpacing: '0.4px', marginBottom: '4px' },
  count: { fontSize: '13px', fontWeight: 700, color: 'var(--green)', background: 'var(--green-xlight)', padding: '2px 10px', borderRadius: '20px' },
  searchWrap: { flex: 1, marginRight: '10px' },
  form: { display: 'flex', flexDirection: 'column', gap: '14px' },
  fieldGroup: { display: 'flex', flexDirection: 'column', gap: '5px' },
  row: { display: 'flex', gap: '12px' },
  label: { fontSize: '11px', fontWeight: 600, color: 'var(--gray-600)', textTransform: 'uppercase', letterSpacing: '0.4px' },
  hint: { fontSize: '11px', color: 'var(--gray-400)', marginTop: '2px' },
  input: { padding: '10px 12px', borderRadius: 'var(--radius-sm)', border: '1.5px solid var(--gray-200)', fontSize: '14px', background: 'var(--gray-100)', color: 'var(--black)' },
  select: { padding: '10px 12px', borderRadius: 'var(--radius-sm)', border: '1.5px solid var(--gray-200)', fontSize: '14px', background: 'var(--gray-100)', color: 'var(--black)' },
  formActions: { display: 'flex', gap: '10px' },
  infoNote: { fontSize: '12px', color: 'var(--gray-400)', fontStyle: 'italic' },
  playerRow: { display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 0', borderBottom: '1px solid var(--gray-100)' },
  playerAvatar: { width: '36px', height: '36px', background: 'var(--green)', color: 'var(--white)', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '15px', fontWeight: 700, flexShrink: 0 },
  playerInfo: { flex: 1, minWidth: 0 },
  playerName: { fontSize: '14px', fontWeight: 600, color: 'var(--black)' },
  playerMeta: { fontSize: '12px', color: 'var(--gray-400)', display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '2px', alignItems: 'center' },
  teamPill: { fontSize: '11px', fontWeight: 600, color: 'var(--green-dark)', background: 'var(--green-xlight)', padding: '1px 7px', borderRadius: '10px' },
  unpairPill: { fontSize: '11px', fontWeight: 600, color: '#7a5c00', background: '#fff8e1', padding: '1px 7px', borderRadius: '10px' },
  rowActions: { display: 'flex', gap: '6px', flexShrink: 0 },
  teamRow: { display: 'flex', alignItems: 'center', gap: '12px', padding: '12px 0', borderBottom: '1px solid var(--gray-100)' },
  teamNum: { width: '28px', height: '28px', background: 'var(--green)', color: 'var(--white)', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '13px', fontWeight: 800, flexShrink: 0 },
  teamInfo: { flex: 1, minWidth: 0 },
  teamName: { fontSize: '14px', fontWeight: 700, color: 'var(--black)' },
  teamPlayers: { fontSize: '12px', color: 'var(--gray-500)', marginTop: '3px', display: 'flex', gap: '5px', alignItems: 'center', flexWrap: 'wrap' },
  ampersand: { color: 'var(--gray-300)', fontWeight: 700 },
  teamHcp: { fontSize: '11px', color: 'var(--gray-400)' },
  skinsPill:   { fontSize: '11px', fontWeight: 600, color: '#7a5c00', background: '#fff8e1', padding: '1px 7px', borderRadius: '10px', border: '1px solid #f6c90e' },
  noSkinsPill: { fontSize: '11px', fontWeight: 500, color: 'var(--gray-400)', background: 'var(--gray-100)', padding: '1px 7px', borderRadius: '10px' },
  loginPill:        { fontSize: '11px', fontWeight: 600, color: '#166534', background: '#d8f3dc', padding: '2px 9px', borderRadius: '10px' },
  skinsToggleRow:   { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 14px', borderRadius: 'var(--radius-sm)', cursor: 'pointer', userSelect: 'none', gap: '12px' },
  skinsToggleLeft:  { display: 'flex', alignItems: 'center', gap: '10px' },
  skinsToggleLabel: { fontSize: '13px', fontWeight: 700, color: 'var(--black)' },
  skinsToggleSub:   { fontSize: '11px', color: 'var(--gray-400)', marginTop: '1px' },
  skinsToggleSwitch: { width: '38px', height: '20px', borderRadius: '20px', padding: '2px', flexShrink: 0, transition: 'background 0.2s', position: 'relative' },
  skinsToggleKnob:   { width: '16px', height: '16px', background: 'white', borderRadius: '50%', boxShadow: '0 1px 3px rgba(0,0,0,0.2)', transition: 'transform 0.2s' },
  lockToggleRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 14px', borderRadius: 'var(--radius-sm)', cursor: 'pointer', userSelect: 'none', gap: '12px' },
  lockBadge: { display: 'inline-flex', alignItems: 'center', marginLeft: '6px', color: '#c53030' },
}
