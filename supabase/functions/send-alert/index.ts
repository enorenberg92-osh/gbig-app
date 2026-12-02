// Supabase Edge Function — send-alert
//
// Sends a broadcast push notification + writes an `alerts` row.
// Scoped to the caller's location: the function resolves location from the
// caller's `location_admins` row rather than trusting client input.
//
// Auth:  caller must pass their user's JWT in the `Authorization` header.
//        Non-admins get 403.
//
// Deploy:  supabase functions deploy send-alert --project-ref mtuzmasicpcxcvtslevm
// Secrets: supabase secrets set VAPID_PRIVATE_KEY=<key> VAPID_PUBLIC_KEY=<key> VAPID_EMAIL=<email>

import { createClient } from 'npm:@supabase/supabase-js@2'
import webpush from 'npm:web-push@3.6.7'
import { eventDay, venueDay } from '../_shared/appEventDate.mjs'

const CORS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const json = (obj: unknown, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  try {
    const input = await req.json()
    const { eventId, locationId: requestedLocation, expiresAt } = input
    let { title, body, sentBy } = input
    if (eventId && !requestedLocation) return json({ error: 'Event location required' }, 400)
    if (!eventId && (!title || !body)) return json({ error: 'title and body required' }, 400)

    // expiresAt is optional. Must be ISO-8601 or null. Reject obvious garbage
    // so we don't DB-write a string that Postgres will choke on later.
    if (expiresAt != null) {
      if (typeof expiresAt !== 'string' || Number.isNaN(Date.parse(expiresAt))) {
        return json({ error: 'expiresAt must be an ISO timestamp or null' }, 400)
      }
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const serviceKey  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    const vapidPub    = Deno.env.get('VAPID_PUBLIC_KEY')!
    const vapidPriv   = Deno.env.get('VAPID_PRIVATE_KEY')!
    const vapidEmail  = Deno.env.get('VAPID_EMAIL')
    // Fail loudly if VAPID_EMAIL is unset. Android FCM + Apple Web Push
    // treat placeholder domains as suspicious sender identity and can
    // silently drop or spam-bucket the push. Require a real contact email.
    if (!vapidEmail || vapidEmail.endsWith('example.com') || !vapidEmail.includes('@')) {
      return json({ error: 'VAPID_EMAIL secret must be set to a real admin email' }, 500)
    }

    // ── 1. Identify the caller from their JWT ───────────────────────────────
    const authHeader = req.headers.get('Authorization') || ''
    const jwt = authHeader.replace(/^Bearer\s+/i, '').trim()
    if (!jwt) return json({ error: 'Missing Authorization header' }, 401)

    // Use the anon key here so we can call getUser(jwt) to verify the token
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: `Bearer ${jwt}` } },
    })
    const { data: userData, error: userErr } = await userClient.auth.getUser(jwt)
    if (userErr || !userData?.user) return json({ error: 'Invalid session' }, 401)
    const userId = userData.user.id

    // ── 2. Verify caller is an admin for some location ──────────────────────
    // (Service-role client bypasses RLS to look up the admin row.)
    const admin = createClient(supabaseUrl, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    })

    const { data: adminRows, error: adminErr } = await admin
      .from('location_admins')
      .select('location_id, role')
      .eq('user_id', userId)

    if (adminErr) throw adminErr
    if (!adminRows?.length) return json({ error: 'Not an admin for any location' }, 403)

    const locationId = requestedLocation || (adminRows.length === 1 ? adminRows[0].location_id : null)
    if (!locationId) return json({ error: 'Select a location and try again.' }, 400)
    if (!adminRows.some(row => row.location_id === locationId)) return json({ error: 'Not an admin for this location' }, 403)

    // Per-location push branding: icon convention /branding/<slug>-icon-192.png.
    const { data: locRow, error: locErr } = await admin
      .from('locations')
      .select('slug, name, timezone')
      .eq('id', locationId)
      .maybeSingle()
    if (locErr) throw locErr
    if (eventId) {
      if (locRow?.slug !== 'gbig') return json({ error: 'Event announcements are enabled for Green Bay.' }, 403)
      const { data: event, error } = await admin.from('app_events')
        .select('title, description, event_date')
        .eq('id', eventId).eq('location_id', locationId).eq('is_published', true).maybeSingle()
      if (error) throw error
      if (!event) return json({ error: 'Published event not found at this location.' }, 404)
      const timezone = locRow.timezone || 'America/Chicago'
      const day = eventDay(event.event_date, timezone)
      if (day < venueDay(new Date(), timezone)) return json({ error: 'Choose an upcoming event.' }, 400)
      const label = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' })
        .format(new Date(day + 'T12:00:00Z'))
      title = event.title
      body = `${label} · ${event.description?.trim() || 'Open Events for details and signup.'}`.slice(0, 180)
      sentBy = locRow.name
    }
    const iconPath = locRow?.slug ? `/branding/${locRow.slug}-icon-192.png` : '/icon-192.png'

    // ── 3. Configure web-push and record the alert ──────────────────────────
    webpush.setVapidDetails(`mailto:${vapidEmail}`, vapidPub, vapidPriv)

    const { data: subs, error: subErr } = await admin
      .from('push_subscriptions')
      .select('endpoint, p256dh, auth_key')
      .eq('location_id', locationId)
    if (subErr) throw subErr

    const { error: insertErr } = await admin
      .from('alerts')
      .insert({
        // A single alert per event also guards concurrent or repeated sends.
        ...(eventId ? { id: eventId } : {}),
        title,
        body,
        sent_by:     sentBy || 'Admin',
        location_id: locationId,
        // Null = never expires. Anything else is an ISO timestamp the
        // client-side expiry picker computed (24h / 7d / 30d / never).
        expires_at:  expiresAt || null,
      })
    if (eventId && insertErr?.code === '23505') {
      return json({ error: 'An announcement for this event has already been posted.' }, 409)
    }
    if (insertErr) throw insertErr

    // ── 4. Load subscriptions FOR THIS LOCATION ONLY ────────────────────────
    console.log(`[send-alert] location=${locationId} subs=${subs?.length ?? 0}`)

    if (!subs || subs.length === 0) {
      return json({ ok: true, sent: 0, fails: 0, message: 'No subscribers yet' })
    }

    // ── 5. Fan out ──────────────────────────────────────────────────────────
    // Payload mirrors what public/sw.js reads: title, body, tag, url, icon.
    // Without these, iOS + Android renderers fall back to a generic
    // "unknown app" style that push gateways can silently classify down.
    const payload = JSON.stringify({
      title,
      body,
      tag:  eventId ? `event-${eventId}` : 'league-alert',
      url:  eventId ? '/events' : '/alerts',
      icon: iconPath,
    })

    // webpush options: TTL (offline queue, 24h) + urgency=high (league alerts
    // are user-visible and time-sensitive, not marketing blasts).
    const pushOptions = { TTL: 60 * 60 * 24, urgency: 'high' as const }

    const results = await Promise.allSettled(
      subs.map(s =>
        webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth_key } },
          payload,
          pushOptions
        )
      )
    )

    // ── 6. Clean up expired (410) subscriptions ─────────────────────────────
    const expired: string[] = []
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') {
        console.log(`[send-alert] sub ${i}: statusCode=${r.value.statusCode}`)
      } else {
        const code = (r.reason as { statusCode?: number })?.statusCode
        console.error(`[send-alert] sub ${i} failed: statusCode=${code}`)
        if (code === 410 || code === 404) expired.push(subs[i].endpoint)
      }
    })

    if (expired.length) {
      await admin.from('push_subscriptions').delete().eq('location_id', locationId).in('endpoint', expired)
      console.log(`[send-alert] removed ${expired.length} expired subscription(s)`)
    }

    const sent  = results.filter(r => r.status === 'fulfilled').length
    const fails = results.filter(r => r.status === 'rejected').length
    return json({ ok: true, sent, fails })

  } catch (e) {
    console.error('[send-alert] fatal:', String(e))
    return json({ error: String(e) }, 500)
  }
})
