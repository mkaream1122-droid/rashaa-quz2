// Netlify Function: Instant Mobile Push Alert for New RASHA Store & Quiz Orders
// Uses ntfy.sh (free, works in Iraq without VPN, Android & iOS app available)
// Netlify Environment Variable: NTFY_TOPIC (e.g. rasha2-ka)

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

    const rawId = String(body.orderId || 'RS-NEW').slice(0, 40);
    const safeAsciiId = rawId.replace(/[^\x20-\x7E]/g, '').trim() || 'RASHA-14';
    const customMessage = String(body.customMessage || '').trim();

    let msgLines = '';
    if (customMessage) {
        msgLines = customMessage.slice(0, 2000);
    } else {
        const source = String(body.source || '').trim();
        const title = String(body.title || 'طلب جديد').slice(0, 140);
        const meta = String(body.meta || '').trim().slice(0, 1200);
        const size = String(body.size || '').replace(/30\s*مل/g, '35 مل').replace(/50\s*مل/g, '60 مل').slice(0, 60);
        const numItems = Number(body.numItems) || 0;
        const subtotal = Number(body.subtotal) || 0;
        const delivery = Number.isFinite(Number(body.delivery)) && body.delivery !== undefined && body.delivery !== '' ? Number(body.delivery) : null;
        const total = Number(body.total) || 0;
        const phone = String(body.phone || '').slice(0, 40);
        const address = String(body.address || '').slice(0, 300);

        const lines = [];
        if (source) lines.push(`المصدر: ${source}${numItems > 0 ? ` | عدد القطع: ${numItems}` : ''}`);
        lines.push(`الطلب: ${title}${size ? ` (${size})` : ''}`);
        if (meta) {
            lines.push(`التفاصيل والقطع:`);
            lines.push(meta);
        }
        if (subtotal > 0) lines.push(`سعر المنتجات: ${subtotal.toLocaleString('en-US')} د.ع`);
        if (delivery !== null) lines.push(`التوصيل: ${delivery === 0 ? 'مجاني' : `${delivery.toLocaleString('en-US')} د.ع`}`);
        if (total > 0) lines.push(`المجموع النهائي: ${total.toLocaleString('en-US')} د.ع`);
        if (phone) lines.push(`الهاتف: ${phone}`);
        if (address) lines.push(`المنطقة والعنوان: ${address}`);
        msgLines = lines.join('\n');
    }

    try {
        const res = await fetch(`https://ntfy.sh/${encodeURIComponent(topic)}`, {
            method: 'POST',
            headers: {
                'Title': `RASHA Order ${safeAsciiId}`,
                'Priority': 'high',
                'Tags': 'shopping_bags,bell',
                'Click': 'https://rashaa-orders.m-kaream1122.workers.dev/',
                'Content-Type': 'text/plain; charset=utf-8'
            },
            body: msgLines
        });

        return {
            statusCode: 200,
            headers: corsHeaders,
            body: JSON.stringify({ ok: res.ok, status: res.status })
        };
    } catch (err) {
        return {
            statusCode: 200,
            headers: corsHeaders,
            body: JSON.stringify({ ok: false, error: 'Push failed' })
        };
    }
};
