// Netlify Function: Instant Mobile Push Alert for New RASHA Quiz Orders
// Uses ntfy.sh (free, works in Iraq without VPN, Android & iOS app available)
// Optional Netlify Environment Variable: NTFY_TOPIC (e.g. rasha-orders-secret-2026)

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
        return { statusCode: 405, headers: corsHeaders, body: JSON.stringify({ ok: false }) };
    }

    const topic = (process.env.NTFY_TOPIC || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
    if (!topic) {
        return {
            statusCode: 200,
            headers: corsHeaders,
            body: JSON.stringify({ ok: true, skipped: 'NTFY_TOPIC not configured' })
        };
    }

    let body = {};
    try {
        body = JSON.parse(event.body || '{}');
    } catch (e) {
        return { statusCode: 400, headers: corsHeaders, body: JSON.stringify({ ok: false, error: 'Invalid JSON' }) };
    }

    const orderId = String(body.orderId || 'RS-NEW').slice(0, 30);
    const title = String(body.title || 'طلب جديد').slice(0, 120);
    const size = String(body.size || '').slice(0, 50);
    const total = Number(body.total) || 0;
    const phone = String(body.phone || '').slice(0, 30);
    const address = String(body.address || '').slice(0, 220);

    const msgLines = [
        `الطلب: ${title}${size ? ` (${size})` : ''}`,
        `المجموع مع التوصيل: ${total.toLocaleString('en-US')} د.ع`,
        `الهاتف: ${phone}`,
        `العنوان: ${address}`
    ].join('\n');

    try {
        const res = await fetch(`https://ntfy.sh/${encodeURIComponent(topic)}`, {
            method: 'POST',
            headers: {
                'Title': `New RASHA Order ${orderId}`,
                'Priority': 'high',
                'Tags': 'shopping_bags,bell',
                'Click': 'https://rashaa-quz.netlify.app/orders.html',
                'Content-Type': 'text/plain; charset=utf-8'
            },
            body: msgLines
        });

        return {
            statusCode: 200,
            headers: corsHeaders,
            body: JSON.stringify({ ok: res.ok })
        };
    } catch (err) {
        return {
            statusCode: 200,
            headers: corsHeaders,
            body: JSON.stringify({ ok: false, error: 'Push failed' })
        };
    }
};
