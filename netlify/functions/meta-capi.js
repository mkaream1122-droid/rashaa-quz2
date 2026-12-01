// Netlify Function: Meta Conversions API (Server-Side Direct Integration)
// Dataset / Pixel ID: 1372682687625290 (Rasha - رشة)
// Required Netlify Environment Variable: META_CAPI_TOKEN
// Optional Netlify Environment Variables: META_PIXEL_ID, META_TEST_EVENT_CODE

const ALLOWED_EVENTS = new Set([
    'PageView',
    'CompleteRegistration',
    'Lead',
    'Contact',
    'ViewContent',
    'AddToCart',
    'InitiateCheckout',
    'Purchase'
]);

function getHeader(headers, key) {
    if (!headers) return '';
    const lower = key.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() === lower && v) return String(v);
    }
    return '';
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
    const corsHeaders = {
        'Access-Control-Allow-Origin': '*',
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
    const rawForwarded = getHeader(headers, 'x-forwarded-for');
    const clientIp =
        getHeader(headers, 'x-nf-client-connection-ip') ||
        (rawForwarded ? rawForwarded.split(',')[0].trim() : '') ||
        getHeader(headers, 'client-ip');
    const clientUserAgent = getHeader(headers, 'user-agent');

    const userData = {};
    if (clientIp) userData.client_ip_address = clientIp;
    if (clientUserAgent) userData.client_user_agent = clientUserAgent;
    if (typeof body.fbp === 'string' && body.fbp.trim()) userData.fbp = body.fbp.trim();
    if (typeof body.fbc === 'string' && body.fbc.trim()) userData.fbc = body.fbc.trim();

    const nowSec = Math.floor(Date.now() / 1000);
    const reqTime = Number(body.event_time);
    // Meta rejects events older than 7 days or in the future
    const eventTime = (Number.isFinite(reqTime) && reqTime > nowSec - 86400 && reqTime <= nowSec + 60)
        ? Math.floor(reqTime)
        : nowSec;

    const eventId = (typeof body.event_id === 'string' && body.event_id.trim())
        ? body.event_id.trim().slice(0, 128)
        : `rasha_srv_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    const eventSourceUrl = (typeof body.event_source_url === 'string' && /^https?:\/\//i.test(body.event_source_url.trim()))
        ? body.event_source_url.trim().slice(0, 1000)
        : 'https://rashaa-quz.netlify.app/';

    const customData = sanitizeCustomData(body.custom_data, eventName);

    const metaEvent = {
        event_name: eventName,
        event_time: eventTime,
        event_id: eventId,
        action_source: 'website',
        event_source_url: eventSourceUrl,
        user_data: userData
    };
    if (Object.keys(customData).length > 0) {
        metaEvent.custom_data = customData;
    }

    const metaPayload = { data: [metaEvent] };
    if (TEST_EVENT_CODE) {
        metaPayload.test_event_code = TEST_EVENT_CODE;
    }

    try {
        const graphUrl = `https://graph.facebook.com/v21.0/${encodeURIComponent(PIXEL_ID)}/events?access_token=${encodeURIComponent(ACCESS_TOKEN)}`;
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
                events_received: metaData.events_received || 0,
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
