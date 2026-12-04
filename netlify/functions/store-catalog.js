// Netlify Function: CDN-Cached Store Catalog Proxy (Eliminates ~99% of Firebase Firestore Reads)
// Project: rasha14-cc7ac (Rasha - رشة)
// Caches perfumes + store_settings/config on Netlify CDN for 1 hour (stale-while-revalidate 24h)
// + 30-minute warm memory fallback, so thousands of ad visitors cost almost 0 Firestore reads.

const PROJECT_ID = (process.env.FIREBASE_PROJECT_ID || 'rasha14-cc7ac').trim();
const FIRESTORE_BASE = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(PROJECT_ID)}/databases/(default)/documents`;

const MEMORY_TTL_MS = 30 * 60 * 1000; // 30 minutes
let memoryCache = null;
let memoryCachedAt = 0;

function decodeFirestoreValue(val) {
    if (!val || typeof val !== 'object') return null;
    if ('stringValue' in val) return val.stringValue;
    if ('booleanValue' in val) return Boolean(val.booleanValue);
    if ('integerValue' in val) return Number(val.integerValue);
    if ('doubleValue' in val) return Number(val.doubleValue);
    if ('nullValue' in val) return null;
    if ('timestampValue' in val) return val.timestampValue;
    if ('arrayValue' in val) {
        const arr = val.arrayValue && Array.isArray(val.arrayValue.values) ? val.arrayValue.values : [];
        return arr.map(decodeFirestoreValue);
    }
    if ('mapValue' in val) {
        const fields = (val.mapValue && val.mapValue.fields) ? val.mapValue.fields : {};
        const out = {};
        for (const [k, v] of Object.entries(fields)) {
            out[k] = decodeFirestoreValue(v);
        }
        return out;
    }
    return null;
}

function decodeFirestoreDoc(docObj) {
    if (!docObj || typeof docObj !== 'object') return null;
    const nameStr = String(docObj.name || '');
    const id = nameStr ? nameStr.split('/').pop() : '';
    const fields = docObj.fields || {};
    const out = { id };
    for (const [k, v] of Object.entries(fields)) {
        out[k] = decodeFirestoreValue(v);
    }
    return out;
}

async function fetchAllPerfumesRest() {
    const all = [];
    let pageToken = '';
    for (let page = 0; page < 5; page++) {
        const url = `${FIRESTORE_BASE}/perfumes?pageSize=300${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
        const res = await fetch(url);
        if (!res.ok) {
            throw new Error(`Firestore perfumes HTTP ${res.status}`);
        }
        const data = await res.json();
        const docs = Array.isArray(data.documents) ? data.documents : [];
        for (const d of docs) {
            const decoded = decodeFirestoreDoc(d);
            if (decoded) all.push(decoded);
        }
        if (!data.nextPageToken) break;
        pageToken = data.nextPageToken;
    }
    return all;
}

async function fetchStoreConfigRest() {
    const url = `${FIRESTORE_BASE}/store_settings/config`;
    const res = await fetch(url);
    if (res.status === 404) return null;
    if (!res.ok) {
        throw new Error(`Firestore config HTTP ${res.status}`);
    }
    const data = await res.json();
    return decodeFirestoreDoc(data);
}

exports.handler = async function (event) {
    const corsHeaders = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Content-Type': 'application/json; charset=utf-8',
        // تخزين على شبكة Netlify CDN لمدة ساعة كاملة مع تقديم النسخة المخزنة حتى 24 ساعة عند الحاجة
        'Cache-Control': 'public, max-age=300, stale-while-revalidate=3600',
        'CDN-Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400',
        'Netlify-CDN-Cache-Control': 'public, durable, max-age=3600, stale-while-revalidate=86400'
    };

    if (event.httpMethod === 'OPTIONS') {
        return { statusCode: 204, headers: corsHeaders, body: '' };
    }

    if (event.httpMethod !== 'GET') {
        return {
            statusCode: 405,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
            body: JSON.stringify({ ok: false, error: 'Method Not Allowed' })
        };
    }

    const now = Date.now();
    const forceRefresh = event.queryStringParameters && event.queryStringParameters.refresh === '1';

    if (!forceRefresh && memoryCache && (now - memoryCachedAt) < MEMORY_TTL_MS) {
        return {
            statusCode: 200,
            headers: corsHeaders,
            body: JSON.stringify({
                ...memoryCache,
                cacheSource: 'memory'
            })
        };
    }

    try {
        const [perfumes, config] = await Promise.all([
            fetchAllPerfumesRest(),
            fetchStoreConfigRest()
        ]);

        const payload = {
            ok: true,
            perfumes,
            config: config || {},
            fetchedAt: now
        };
        memoryCache = payload;
        memoryCachedAt = now;

        return {
            statusCode: 200,
            headers: corsHeaders,
            body: JSON.stringify({
                ...payload,
                cacheSource: 'firestore_refreshed'
            })
        };
    } catch (err) {
        // عند نفاد الحصة اليومية أو بطء الشبكة: أرجع آخر نسخة محفوظة في الذاكرة إن وجدت
        if (memoryCache) {
            return {
                statusCode: 200,
                headers: corsHeaders,
                body: JSON.stringify({
                    ...memoryCache,
                    cacheSource: 'stale_memory_fallback'
                })
            };
        }
        return {
            statusCode: 503,
            headers: {
                'Access-Control-Allow-Origin': '*',
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': 'no-store'
            },
            body: JSON.stringify({
                ok: false,
                error: err && err.message ? err.message : 'Failed to load catalog'
            })
        };
    }
};
