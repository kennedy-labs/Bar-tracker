import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import { initializeApp, getApps } from 'firebase/app';
import {
  getFirestore,
  collection,
  doc,
  getDocs,
  setDoc,
  deleteDoc,
  query,
  where,
  limit,
  writeBatch,
} from 'firebase/firestore';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function getServerFirestore() {
  const cfgPath = path.join(__dirname, 'firebase-applet-config.json');
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  const app = getApps().length > 0 ? getApps()[0] : initializeApp(cfg);
  return getFirestore(app, cfg.firestoreDatabaseId);
}

const sanitizeDocId = (raw: string) =>
  String(raw || '')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 128);

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '50mb' }));

  const importPath = path.join(__dirname, 'src', 'data', 'imported_stock.json');

  // --- Same-origin Firestore relay for Developer Setup (resilient fallback when browser WebChannel is blocked) ---
  app.get('/api/dev/general-products', async (_req, res) => {
    try {
      const db = getServerFirestore();
      const snap = await getDocs(query(collection(db, 'generalProducts'), limit(500)));
      const items = snap.docs
        .map((d) => d.data())
        .filter((x: any) => x && x.id && x.name)
        .sort((a: any, b: any) => String(a.name).localeCompare(String(b.name)));
      return res.json({ success: true, items });
    } catch (err: any) {
      console.error('GET /api/dev/general-products error:', err?.message || err);
      return res.status(500).json({ success: false, error: 'Failed to load general drinks' });
    }
  });

  app.post('/api/dev/general-products', async (req, res) => {
    try {
      const { id, name, buyingPrice, sellingPrice, category, unit, updatedAt } = req.body || {};
      const cleanName = String(name || '').trim().slice(0, 150);
      const cleanBuy = Math.max(0, Number(buyingPrice) || 0);
      const cleanSell = Math.max(0, Number(sellingPrice) || 0);
      if (!cleanName || cleanSell <= 0) {
        return res.status(400).json({ success: false, error: 'Valid name and sellingPrice > 0 required' });
      }
      const cleanId = sanitizeDocId(id || `gen-${Date.now().toString(36)}`);
      const payload = {
        id: cleanId,
        name: cleanName,
        buyingPrice: cleanBuy,
        sellingPrice: cleanSell,
        category: String(category || 'BEER').slice(0, 50),
        unit: String(unit || 'BOTTLE').slice(0, 50),
        updatedAt: String(updatedAt || new Date().toISOString()).slice(0, 64),
      };
      const db = getServerFirestore();
      await setDoc(doc(db, 'generalProducts', cleanId), payload, { merge: true });
      return res.json({ success: true, item: payload });
    } catch (err: any) {
      console.error('POST /api/dev/general-products error:', err?.message || err);
      return res.status(500).json({ success: false, error: 'Failed to save drink' });
    }
  });

  app.delete('/api/dev/general-products/:id', async (req, res) => {
    try {
      const cleanId = sanitizeDocId(req.params.id);
      if (!cleanId) return res.status(400).json({ success: false, error: 'Invalid ID' });
      const db = getServerFirestore();
      await deleteDoc(doc(db, 'generalProducts', cleanId));
      return res.json({ success: true });
    } catch (err: any) {
      console.error('DELETE /api/dev/general-products error:', err?.message || err);
      return res.status(500).json({ success: false, error: 'Failed to delete drink' });
    }
  });

  app.get('/api/dev/businesses', async (_req, res) => {
    try {
      const db = getServerFirestore();
      const snap = await getDocs(query(collection(db, 'businesses'), limit(200)));
      const items = snap.docs
        .map((d) => d.data())
        .filter((b: any) => b && b.id && b.name)
        .sort((a: any, b: any) => String(a.name).localeCompare(String(b.name)));
      return res.json({ success: true, items });
    } catch (err: any) {
      console.error('GET /api/dev/businesses error:', err?.message || err);
      return res.status(500).json({ success: false, error: 'Failed to load businesses' });
    }
  });

  app.get('/api/dev/businesses/:bizId/products', async (req, res) => {
    try {
      const bizId = sanitizeDocId(req.params.bizId);
      if (!bizId) return res.status(400).json({ success: false, error: 'Invalid business ID' });
      const db = getServerFirestore();
      const snap = await getDocs(
        query(collection(db, 'products'), where('businessId', '==', bizId), limit(500))
      );
      const items = snap.docs.map((d) => d.data()).filter((p: any) => p && p.id);
      return res.json({ success: true, items });
    } catch (err: any) {
      console.error('GET /api/dev/businesses/:bizId/products error:', err?.message || err);
      return res.status(500).json({ success: false, error: 'Failed to load bar products' });
    }
  });

  app.post('/api/dev/save-records', async (req, res) => {
    try {
      const { operations } = req.body || {};
      if (!Array.isArray(operations) || operations.length === 0) {
        return res.status(400).json({ success: false, error: 'operations array required' });
      }
      const allowedCollections = new Set(['businesses', 'users', 'products', 'inventory', 'generalProducts']);
      const db = getServerFirestore();
      for (let i = 0; i < operations.length; i += 200) {
        const chunk = operations.slice(i, i + 200);
        const batch = writeBatch(db);
        for (const op of chunk) {
          if (!op || !allowedCollections.has(op.coll) || !op.id || !op.data) continue;
          const cleanId = sanitizeDocId(op.id);
          batch.set(doc(db, op.coll, cleanId), op.data, { merge: true });
        }
        await batch.commit();
      }
      return res.json({ success: true, count: operations.length });
    } catch (err: any) {
      console.error('POST /api/dev/save-records error:', err?.message || err);
      return res.status(500).json({ success: false, error: 'Failed to save records' });
    }
  });

  // Admin endpoint to import stock list into Mary's joypub
  app.post('/api/admin/import-stock', async (req, res) => {
    try {
      const { businessName = "Mary's joypub", items } = req.body;
      if (!Array.isArray(items)) {
        return res.status(400).json({ error: 'Items array required' });
      }

      console.log(`Importing ${items.length} items into business: ${businessName}`);

      const results = items.map((item: any, idx: number) => {
        const name = (item.name || '').trim();
        const opening = parseQty(item.opening);
        const added = parseQty(item.added || 0);
        const hasClosing = item.closing !== undefined && item.closing !== null && item.closing !== '' && item.closing !== '-' && item.closing !== '—';
        const closing = hasClosing ? parseQty(item.closing) : undefined;
        return {
          id: `prod-import-${Date.now()}-${idx}`,
          businessName,
          name,
          opening,
          added,
          ...(closing !== undefined ? { closing } : {}),
          sellingPrice: item.sellingPrice || 0,
        };
      });

      if (!fs.existsSync(path.dirname(importPath))) {
        fs.mkdirSync(path.dirname(importPath), { recursive: true });
      }
      fs.writeFileSync(importPath, JSON.stringify(results, null, 2));

      return res.json({
        success: true,
        message: `Successfully processed ${results.length} items for ${businessName}`,
        importedCount: results.length,
        items: results,
      });
    } catch (err: any) {
      console.error('Import stock error:', err);
      return res.status(500).json({ error: err.message || 'Internal error' });
    }
  });

  // Endpoint for client app to fetch imported stock for Mary's joypub
  app.get('/api/admin/imported-stock', (req, res) => {
    try {
      if (fs.existsSync(importPath)) {
        const data = JSON.parse(fs.readFileSync(importPath, 'utf8'));
        return res.json({ success: true, items: data });
      }
      return res.json({ success: true, items: [] });
    } catch (err: any) {
      return res.status(500).json({ error: err.message });
    }
  });

  function parseQty(val: any): number {
    if (val === undefined || val === null || val === '—' || val === '-' || val === '') return 0;
    const str = String(val).trim();
    if (str === '—' || str === '-') return 0;
    if (str.includes('1/2')) {
      const parts = str.split(' ');
      if (parts.length === 2) {
        return parseFloat(parts[0]) + 0.5;
      }
      return 0.5;
    }
    const num = parseFloat(str);
    return isNaN(num) ? 0 : num;
  }

  // Vite middleware for development (HMR disabled in container environment)
  const vite = await createViteServer({
    server: { middlewareMode: true, hmr: false },
    appType: 'spa',
  });

  app.use(vite.middlewares);

  const port = 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${port}`);
  });
}

startServer();
