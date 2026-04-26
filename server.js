const express = require('express');
const path = require('path');

const app = express();
const PORT = 3000;

// Middleware
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ==================== NETVISION CONFIG ====================
const NETVISION_BASE = 'https://netvision.terra.co.id/main';
const MCRM_BASE = 'https://netvision.terra.co.id/mcrm2';

const WAREHOUSES = {
    'G005': { id: 215, name: 'WAREHOUSE AXIOO CAKUNG' },
    'G00G': { id: 587, name: 'Gudang Agres' }
};

// ==================== SESSION MANAGEMENT ====================
let currentCookie = `nv_finance=122drod1u0fvdhofhe9bu50of961f73s`;

// Fungsi: LOGIN OTOMATIS
async function autoLogin() {
    const fetch = (await import('node-fetch')).default;

    const username = Buffer.from('reydi.darmawan').toString('base64');
    const password = Buffer.from('112233').toString('base64');

    try {
        const response = await fetch(`${NETVISION_BASE}/login/do_login`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded'
            },
            body: `username=${username}&password=${password}`
        });

        const setCookie = response.headers.get('set-cookie');
        if (setCookie) {
            const match = setCookie.match(/nv_finance=[^;]+/);
            if (match) {
                currentCookie = match[0];
                console.log('✅ Session di-refresh otomatis');
                return true;
            }
        }

        // Cek apakah login berhasil dari response body
        const text = await response.text();
        if (text === '1') {
            console.log('✅ Login ulang berhasil');
            return true;
        }

        console.log('❌ Login ulang gagal:', text);
        return false;
    } catch (error) {
        console.error('❌ Error saat login:', error.message);
        return false;
    }
}

// Fungsi: CEK SESSION MASIH AKTIF
async function isSessionValid() {
    const fetch = (await import('node-fetch')).default;

    try {
        const response = await fetch(
            `${NETVISION_BASE}/NVB2/bins/report/bin_location/getWarehouseFromLoggedUser`,
            {
                headers: { 'Cookie': currentCookie }
            }
        );

        if (!response.ok) return false;

        const data = await response.json();
        return Array.isArray(data) && data.length > 0;
    } catch {
        return false;
    }
}

// Fungsi: AMBIL DATA DARI NETVISION (dengan auto re-login)
async function fetchFromNetvision(url, method = 'GET', body = null, retryCount = 0) {
    const fetch = (await import('node-fetch')).default;

    const options = {
        method,
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Cookie': currentCookie
        }
    };

    if (body) {
        options.body = new URLSearchParams(body).toString();
    }

    try {
        const response = await fetch(url, options);
        const data = await response.json();

        // Jika unauthorized (cookie expired), auto re-login dan retry
        if ((response.status === 401 || response.status === 403 || !data) && retryCount === 0) {
            console.log('⚠️ Session expired, trying auto re-login...');
            const loginSuccess = await autoLogin();
            if (loginSuccess) {
                // Retry request dengan cookie baru
                return await fetchFromNetvision(url, method, body, retryCount + 1);
            }
        }

        return data;
    } catch (error) {
        console.error('Fetch error:', error.message);
        return null;
    }
}

// Fungsi: CARI ITEM DI GUDANG
async function searchItemInWarehouse(warehouseCode, itemCode) {
    const wh = WAREHOUSES[warehouseCode];
    if (!wh) return null;

    // Tentukan range berdasarkan gudang
    let level1Start, level1End;
    if (warehouseCode === 'G005') {
        level1Start = '13';
        level1End = '17';
    } else if (warehouseCode === 'G00G') {
        level1Start = '18';
        level1End = '18';
    }

    const params = {
        warehouse_id: wh.id,
        level1_start_code: level1Start,
        level1_end_code: level1End,
        level2_start_code: 'A',
        level2_end_code: 'J',
        level3_start_code: '01',
        level3_end_code: warehouseCode === 'G005' ? '05' : '04',
        item_code: itemCode
    };

    const result = await fetchFromNetvision(
        `${MCRM_BASE}/Bin_report/stock`,
        'POST',
        params
    );

    if (!result || !Array.isArray(result)) return null;

    // Filter yang stok > 0
    const withStock = result.filter(r => r.qty_stock > 0);

    return withStock.map(r => ({
        warehouse: warehouseCode,
        warehouseName: wh.name,
        binLocation: r.bin_location.split(' ')[0],
        itemCode: r.item_code,
        itemName: r.item_name,
        unit: r.unit_name,
        stock: r.qty_stock
    }));
}

// ==================== API ROUTES ====================

// Homepage
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Search API (single code via ?code=)
app.get('/api/search', async (req, res) => {
    const codesParam = (req.query.codes || '').trim();
    const itemCode = (req.query.code || '').trim().toUpperCase();

    // Batch OCR search via ?codes=comma,separated,list
    if (codesParam) {
        const codes = codesParam.split(',').map(c => c.trim().toUpperCase()).filter(Boolean);
        if (codes.length === 0) return res.status(400).json({ error: 'Kode item harus diisi' });

        console.log(`\n🔍 OCR Batch search: ${codes.length} kode`);

        const results = await Promise.all(codes.map(async (code) => {
            const [g005, g00g] = await Promise.all([
                searchItemInWarehouse('G005', code),
                searchItemInWarehouse('G00G', code)
            ]);
            return {
                code,
                found: (g005?.length > 0) || (g00g?.length > 0),
                matches: [
                    ...(g005 || []).map(r => ({ ...r, source: 'G005' })),
                    ...(g00g || []).map(r => ({ ...r, source: 'G00G' }))
                ]
            };
        }));

        const totalFound = results.filter(r => r.found).length;
        console.log(`📊 ${totalFound}/${codes.length} kode ditemukan`);

        return res.json({ results });
    }

    // Single code search (existing behavior)
    if (!itemCode) {
        return res.status(400).json({ error: 'Kode item harus diisi' });
    }

    console.log(`\n🔍 Searching: ${itemCode}`);

    const results = [];

    // Cari di G005
    console.log('📦 Searching di G005...');
    const g005Results = await searchItemInWarehouse('G005', itemCode);
    if (g005Results && g005Results.length > 0) {
        results.push(...g005Results);
        console.log(`   ✅ G005: ${g005Results.length} ditemukan`);
    } else {
        console.log(`   ❌ G005: tidak ditemukan`);
    }

    // Cari di G00G
    console.log('📦 Searching di G00G...');
    const g00gResults = await searchItemInWarehouse('G00G', itemCode);
    if (g00gResults && g00gResults.length > 0) {
        results.push(...g00gResults);
        console.log(`   ✅ G00G: ${g00gResults.length} ditemukan`);
    } else {
        console.log(`   ❌ G00G: tidak ditemukan`);
    }

    console.log(`📊 Total hasil: ${results.length}`);

    res.json({
        itemCode,
        totalFound: results.length,
        results
    });
});

// OCR batch search (POST with JSON body)
app.post('/api/ocr-search', async (req, res) => {
    const { codes } = req.body;

    if (!Array.isArray(codes) || codes.length === 0) {
        return res.status(400).json({ error: 'codes harus array non-kosong' });
    }

    const normalizedCodes = codes.map(c => String(c).trim().toUpperCase()).filter(Boolean);
    if (normalizedCodes.length === 0) {
        return res.status(400).json({ error: 'codes tidak valid' });
    }

    console.log(`\n🔍 OCR POST Batch search: ${normalizedCodes.length} kode`);

    const results = await Promise.all(normalizedCodes.map(async (code) => {
        const [g005, g00g] = await Promise.all([
            searchItemInWarehouse('G005', code),
            searchItemInWarehouse('G00G', code)
        ]);
        return {
            code,
            found: (g005?.length > 0) || (g00g?.length > 0),
            matches: [
                ...(g005 || []).map(r => ({ ...r, source: 'G005' })),
                ...(g00g || []).map(r => ({ ...r, source: 'G00G' }))
            ]
        };
    }));

    const totalFound = results.filter(r => r.found).length;
    console.log(`📊 ${totalFound}/${normalizedCodes.length} kode ditemukan`);

    res.json({ results });
});

// Get warehouse list
app.get('/api/warehouses', (req, res) => {
    res.json(Object.entries(WAREHOUSES).map(([code, data]) => ({
        code,
        id: data.id,
        name: data.name
    })));
});

// Start server
app.listen(PORT, () => {
    console.log(`
╔═══════════════════════════════════════════╗
║   PENCARI GUDANG INSTANT - NETVISION     ║
╠═══════════════════════════════════════════╣
║   🌐 http://localhost:${PORT}              ║
║   📦 Gudang: G005, G00G                  ║
╚═══════════════════════════════════════════╝
    `);
});