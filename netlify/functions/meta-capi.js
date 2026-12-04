// Netlify Function: Meta Conversions API (Production Quiz-Only Setup)
// Dataset / Pixel ID: 1372682687625290 (Rasha - رشة)
// Required Netlify Environment Variable: META_CAPI_TOKEN
// Optional Netlify Environment Variables: META_PIXEL_ID, META_TEST_EVENT_CODE, META_GRAPH_VERSION, META_ALLOWED_HOSTS

const crypto = require('crypto');

const ALLOWED_EVENTS = new Set([
    'PageView',
    'CompleteRegistration',
    'Lead',
    'Contact',
    'ViewContent',
    'InitiateCheckout',
    'Purchase'
]);

const DEFAULT_ALLOWED_HOSTS = ['rashaa-quz.netlify.app'];
const BOT_UA_REGEX = /bot|crawler|spider|crawling|headless|lighthouse|pagespeed|facebookexternalhit|whatsapp|slurp|bingpreview/i;

function getAllowedHosts() {
    const envHosts = (process.env.META_ALLOWED_HOSTS || '')
        .split(',')
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean);
    return new Set(envHosts.length > 0 ? envHosts : DEFAULT_ALLOWED_HOSTS);
}

function getHeader(headers, key) {
    if (!headers) return '';
    const lower = key.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() === lower && v) return String(v).trim();
    }
    return '';
}

function sha256(val) {
    return crypto.createHash('sha256').update(String(val)).digest('hex');
}

function hashIfNeeded(val) {
    if (!val) return '';
    return /^[a-f0-9]{64}$/.test(val) ? val : sha256(val);
}

function normText(val) {
    return typeof val === 'string' ? val.trim().toLowerCase() : '';
}

function normCity(val) {
    return typeof val === 'string'
        ? val.trim().toLowerCase().replace(/[^a-z0-9\u0600-\u06FF]/g, '')
        : '';
}

function normPhone(val) {
    if (val === undefined || val === null) return '';
    let digits = String(val).replace(/\D/g, '');
    if (!digits) return '';
    if (digits.startsWith('00')) digits = digits.slice(2);
    if (digits.startsWith('0')) digits = '964' + digits.slice(1);
    else if (!digits.startsWith('964') && digits.length === 10) digits = '964' + digits;
    return digits;
}

function cleanClientIp(headers) {
    const rawForwarded = getHeader(headers, 'x-forwarded-for');
    const firstForwarded = rawForwarded ? rawForwarded.split(',')[0].trim() : '';
    let ip =
        getHeader(headers, 'x-nf-client-connection-ip') ||
        firstForwarded ||
        getHeader(headers, 'true-client-ip') ||
        getHeader(headers, 'client-ip') ||
        '';

    if (!ip) return '';
    // Strip accidental IPv4 port suffix (e.g. 1.2.3.4:12345 -> 1.2.3.4) while preserving IPv6
    if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(ip)) {
        ip = ip.split(':')[0];
    }
    return ip.trim();
}

function parseNetlifyGeo(headers) {
    const rawGeo = getHeader(headers, 'x-nf-geo');
    if (!rawGeo) return {};
    try {
        const decoded = Buffer.from(rawGeo, 'base64').toString('utf8');
        const parsed = JSON.parse(decoded);
        return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch (e) {
        return {};
    }
}

function isAllowedSourceUrl(urlStr, allowedHosts) {
    try {
        const parsed = new URL(urlStr);
        return parsed.protocol === 'https:' && allowedHosts.has(parsed.hostname.toLowerCase());
    } catch (e) {
        return false;
    }
}

function sanitizeCustomData(raw, eventName) {
    const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
    const out = {};
    if (typeof src.content_name === 'string' && src.content_name.trim()) {
        out.content_name = src.content_name.trim().slice(0, 200);
    }
    if (typeof src.content_category === 'string' && src.content_category.trim()) {
        out.content_category = src.content_category.trim().slice(0, 120);
    }
    if (typeof src.content_type === 'string' && src.content_type.trim()) {
        out.content_type = src.content_type.trim().slice(0, 40);
    }
    if (src.num_items !== undefined && Number.isFinite(Number(src.num_items)) && Number(src.num_items) >= 1) {
        out.num_items = Math.floor(Number(src.num_items));
    }
    if (typeof src.status === 'string' && src.status.trim()) {
        out.status = src.status.trim().slice(0, 60);
    }
    if (src.value !== undefined && Number.isFinite(Number(src.value)) && Number(src.value) > 0) {
        out.value = Number(src.value);
        out.currency = (typeof src.currency === 'string' && /^[A-Za-z]{3}$/.test(src.currency.trim()))
            ? src.currency.trim().toUpperCase()
            : 'IQD';
    } else if (eventName === 'Purchase') {
        // Meta requires a positive numeric value and valid currency on Purchase events
        out.value = 25000;
        out.currency = 'IQD';
    }
    return out;
}

exports.handler = async function (event) {
    const allowedHosts = getAllowedHosts();
    const requestOrigin = getHeader(event.headers, 'origin');
    const corsOrigin = (requestOrigin && isAllowedSourceUrl(requestOrigin, allowedHosts))
        ? requestOrigin
        : 'https://rashaa-quz.netlify.app';

    const corsHeaders = {
        'Access-Control-Allow-Origin': corsOrigin,
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Content-Type': 'application/json; charset=utf-8'
    };

    if (event.httpMethod === 'OPTIONS') {
        return { statusCode: 204, headers: corsHeaders, body: '' };
    }

    if (event.httpMethod !== 'POST') {
        return {
            statusCode: 405,
            headers: corsHeaders,
            body: JSON.stringify({ ok: false, error: 'Method Not Allowed' })
        };
    }

    const ACCESS_TOKEN = (process.env.META_CAPI_TOKEN || '').trim();
    const PIXEL_ID = (process.env.META_PIXEL_ID || '1372682687625290').trim();
    const TEST_EVENT_CODE = (process.env.META_TEST_EVENT_CODE || '').trim();
    const GRAPH_VERSION = (process.env.META_GRAPH_VERSION || 'v25.0').trim();

    if (!ACCESS_TOKEN) {
        return {
            statusCode: 500,
            headers: corsHeaders,
            body: JSON.stringify({ ok: false, error: 'META_CAPI_TOKEN is not configured in Netlify Environment Variables' })
        };
    }

    let body = {};
    try {
        body = JSON.parse(event.body || '{}');
    } catch (e) {
        return {
            statusCode: 400,
            headers: corsHeaders,
            body: JSON.stringify({ ok: false, error: 'Invalid JSON payload' })
        };
    }

    const eventName = typeof body.event_name === 'string' ? body.event_name.trim() : '';
    if (!ALLOWED_EVENTS.has(eventName)) {
        return {
            statusCode: 400,
            headers: corsHeaders,
            body: JSON.stringify({ ok: false, error: 'Unsupported event_name' })
        };
    }

    const headers = event.headers || {};
    const clientUserAgent = getHeader(headers, 'user-agent');
    if (!clientUserAgent || BOT_UA_REGEX.test(clientUserAgent)) {
        return {
            statusCode: 200,
            headers: corsHeaders,
            body: JSON.stringify({ ok: true, skipped: 'bot_or_missing_ua' })
        };
    }

    const rawSourceUrl = typeof body.event_source_url === 'string' ? body.event_source_url.trim().slice(0, 1000) : '';
    const candidateUrl = rawSourceUrl || requestOrigin || getHeader(headers, 'referer');
    if (candidateUrl && !isAllowedSourceUrl(candidateUrl, allowedHosts)) {
        return {
            statusCode: 200,
            headers: corsHeaders,
            body: JSON.stringify({ ok: true, skipped: 'non_production_host' })
        };
    }
    const eventSourceUrl = isAllowedSourceUrl(rawSourceUrl, allowedHosts)
        ? rawSourceUrl
        : 'https://rashaa-quz.netlify.app/';

    const isStaffManual = Boolean(body.is_staff_manual);
    const clientIp = cleanClientIp(headers);
    const geo = isStaffManual ? {} : parseNetlifyGeo(headers);
    const rawUser = (body.user_data && typeof body.user_data === 'object' && !Array.isArray(body.user_data))
        ? body.user_data
        : {};

    const userData = {};
    // للطلبات اليدوية المسجلة من الموظف، لا نرسل IP أو متصفح الموظف حتى لا يختلط ببيانات الزبون
    if (!isStaffManual) {
        if (clientIp) userData.client_ip_address = clientIp;
        userData.client_user_agent = clientUserAgent;
        if (typeof body.fbp === 'string' && body.fbp.trim()) userData.fbp = body.fbp.trim();
        if (typeof body.fbc === 'string' && body.fbc.trim()) userData.fbc = body.fbc.trim();
    }

    const em = normText(rawUser.em || rawUser.email || body.email);
    const ph = normPhone(rawUser.ph || rawUser.phone || body.phone);
    const fn = normText(rawUser.fn || rawUser.first_name || rawUser.firstName || body.first_name);
    const ln = normText(rawUser.ln || rawUser.last_name || rawUser.lastName || body.last_name);
    const ge = normText(rawUser.ge || rawUser.gender || body.gender);
    const db = String(rawUser.db || rawUser.dob || '').replace(/\D/g, '');
    const ct = normCity(rawUser.ct || rawUser.city || body.city || geo.city || '');
    const st = normText(rawUser.st || rawUser.state || body.state || (geo.subdivision && geo.subdivision.code) || '');
    const zp = normText(rawUser.zp || rawUser.zip || body.zip || geo.postalCode || '').replace(/[^a-z0-9]/g, '');
    const countryCode = normText(
        rawUser.country || body.country || (geo.country && geo.country.code) || getHeader(headers, 'x-country') || 'iq'
    );
    const externalId = normText(rawUser.external_id || rawUser.externalId || body.external_id || body.externalId || '');

    if (em) userData.em = [hashIfNeeded(em)];
    if (ph) userData.ph = [hashIfNeeded(ph)];
    if (fn) userData.fn = [hashIfNeeded(fn)];
    if (ln) userData.ln = [hashIfNeeded(ln)];
    if (ge === 'm' || ge === 'f') userData.ge = [hashIfNeeded(ge)];
    if (db.length === 8) userData.db = [hashIfNeeded(db)];
    if (ct) userData.ct = [hashIfNeeded(ct)];
    if (st) userData.st = [hashIfNeeded(st)];
    if (zp) userData.zp = [hashIfNeeded(zp)];
    if (/^[a-z]{2}$/.test(countryCode)) userData.country = [hashIfNeeded(countryCode)];
    if (externalId) userData.external_id = [hashIfNeeded(externalId)];

    const nowSec = Math.floor(Date.now() / 1000);
    const reqTime = Number(body.event_time);
    // Meta rejects events older than 7 days or in the future
    const eventTime = (Number.isFinite(reqTime) && reqTime > nowSec - 86400 && reqTime <= nowSec + 60)
        ? Math.floor(reqTime)
        : nowSec;

    const eventId = (typeof body.event_id === 'string' && body.event_id.trim())
        ? body.event_id.trim().slice(0, 128)
        : `rasha_srv_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    const customData = sanitizeCustomData(body.custom_data, eventName);

    const allowedActionSources = new Set(['website', 'chat', 'phone_call', 'physical_store', 'other']);
    const reqActionSource = typeof body.action_source === 'string' ? body.action_source.trim().toLowerCase() : '';
    const actionSource = isStaffManual
        ? (allowedActionSources.has(reqActionSource) && reqActionSource !== 'website' ? reqActionSource : 'chat')
        : 'website';

    const metaEvent = {
        event_name: eventName,
        event_time: eventTime,
        event_id: eventId,
        action_source: actionSource,
        user_data: userData
    };
    if (actionSource === 'website') {
        metaEvent.event_source_url = eventSourceUrl;
    }
    if (Object.keys(customData).length > 0) {
        metaEvent.custom_data = customData;
    }

    const metaPayload = { data: [metaEvent] };
    if (TEST_EVENT_CODE) {
        metaPayload.test_event_code = TEST_EVENT_CODE;
    }

    try {
        const graphUrl = `https://graph.facebook.com/${encodeURIComponent(GRAPH_VERSION)}/${encodeURIComponent(PIXEL_ID)}/events?access_token=${encodeURIComponent(ACCESS_TOKEN)}`;
        const metaRes = await fetch(graphUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(metaPayload)
        });
        const metaData = await metaRes.json().catch(() => ({}));

        return {
            statusCode: metaRes.ok ? 200 : 502,
            headers: corsHeaders,
            body: JSON.stringify({
                ok: metaRes.ok,
                event_name: eventName,
                event_id: eventId,
                user_data_keys: Object.keys(userData),
                events_received: metaRes.ok ? (metaData.events_received || 0) : 0,
                error: metaRes.ok ? undefined : (metaData.error?.message || 'Meta Graph API error')
            })
        };
    } catch (err) {
        return {
            statusCode: 502,
            headers: corsHeaders,
            body: JSON.stringify({ ok: false, error: 'Failed to reach Meta Graph API' })
        };
    }
};
