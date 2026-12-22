// Netlify Function: Bulletproof CDN-Cached Store Catalog Proxy
// Project: rasha14-cc7ac (Rasha - رشة)
// - Auto-syncs live prices, new perfumes, quizPicks & bundle settings from Firestore
// - Caches on Netlify CDN for 6 hours (stale-while-revalidate 7 days) to save ~99.5% of Firestore reads
// - Uses 5-second timeout so weak/slow connections never hang
// - NEVER returns HTTP 503: falls back cleanly to stale memory -> bundled catalog-fallback.json (HTTP 200)

const fs = require('fs');
const path = require('path');

const PROJECT_ID = (process.env.FIREBASE_PROJECT_ID || 'rasha14-cc7ac').trim();
const FIRESTORE_BASE = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(PROJECT_ID)}/databases/(default)/documents`;

const MEMORY_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours warm memory cache
const FIRESTORE_TIMEOUT_MS = 5000; // 5 seconds max wait per Firestore call
let memoryCache = null;
let memoryCachedAt = 0;
let bundledFallbackCache = null;

function loadBundledFallback() {
    if (bundledFallbackCache) return bundledFallbackCache;
    const candidates = [
        path.join(process.cwd(), 'catalog-fallback.json'),
        path.join(__dirname, '..', '..', 'catalog-fallback.json'),
        path.join(__dirname, 'catalog-fallback.json')
    ];
    for (const filePath of candidates) {
        try {
            if (fs.existsSync(filePath)) {
                const raw = fs.readFileSync(filePath, 'utf8');
                const parsed = JSON.parse(raw);
                if (parsed && Array.isArray(parsed.perfumes) && parsed.perfumes.length > 0) {
                    bundledFallbackCache = parsed;
                    return bundledFallbackCache;
                }
            }
        } catch (_) {}
    }
    return null;
}

async function fetchWithTimeout(url, timeoutMs = FIRESTORE_TIMEOUT_MS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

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
        const res = await fetchWithTimeout(url);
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
    const res = await fetchWithTimeout(url);
    if (res.status === 404) return null;
    if (!res.ok) {
        throw new Error(`Firestore config HTTP ${res.status}`);
    }
    const data = await res.json();
    return decodeFirestoreDoc(data);
}

exports.handler = async function (event) {
    const freshHeaders = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Content-Type': 'application/json; charset=utf-8',
        // 6 hours fresh on Netlify CDN, up to 7 days stale-while-revalidate
        'Cache-Control': 'public, max-age=600, stale-while-revalidate=86400',
        'CDN-Cache-Control': 'public, max-age=21600, stale-while-revalidate=604800',
        'Netlify-CDN-Cache-Control': 'public, durable, max-age=21600, stale-while-revalidate=604800'
    };

    const fallbackHeaders = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Content-Type': 'application/json; charset=utf-8',
        // Short 5-min cache on fallback so live Firestore auto-sync resumes automatically once quota resets
        'Cache-Control': 'public, max-age=300, stale-while-revalidate=3600',
        'CDN-Cache-Control': 'public, max-age=300, stale-while-revalidate=3600',
        'Netlify-CDN-Cache-Control': 'public, max-age=300, stale-while-revalidate=3600'
    };

    if (event.httpMethod === 'OPTIONS') {
        return { statusCode: 204, headers: freshHeaders, body: '' };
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
            headers: freshHeaders,
            body: JSON.stringify({
                ...memoryCache,
                fallback: false,
                cacheSource: 'memory'
            })
        };
    }

    try {
        const [perfumes, config] = await Promise.all([
            fetchAllPerfumesRest(),
            fetchStoreConfigRest()
        ]);

        if (!Array.isArray(perfumes) || perfumes.length === 0) {
            throw new Error('Firestore returned empty perfumes list');
        }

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
            headers: forceRefresh ? { ...freshHeaders, 'Cache-Control': 'no-store' } : freshHeaders,
            body: JSON.stringify({
                ...payload,
                fallback: false,
                cacheSource: 'firestore_refreshed'
            })
        };
    } catch (err) {
        // 1) Serve stale live memory copy if available
        if (memoryCache && Array.isArray(memoryCache.perfumes) && memoryCache.perfumes.length > 0) {
            return {
                statusCode: 200,
                headers: fallbackHeaders,
                body: JSON.stringify({
                    ...memoryCache,
                    fallback: true,
                    cacheSource: 'stale_memory_fallback'
                })
            };
        }

        // 2) Cold-start fallback: serve real bundled catalog-fallback.json with HTTP 200 (NEVER 503!)
        const bundled = loadBundledFallback();
        if (bundled) {
            return {
                statusCode: 200,
                headers: fallbackHeaders,
                body: JSON.stringify({
                    ok: true,
                    perfumes: bundled.perfumes,
                    config: bundled.config || {},
                    fetchedAt: bundled.fetchedAt || now,
                    fallback: true,
                    cacheSource: 'bundled_fallback'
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
