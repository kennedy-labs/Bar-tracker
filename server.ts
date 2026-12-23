import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import { createHash, timingSafeEqual } from 'crypto';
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

  const hashSaltedCredential = (credential: string, salt: string) =>
    createHash('sha256').update(`${salt}:${credential}:${salt}`).digest('hex');

  const safeHexEqual = (a: string, b: string) => {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) return false;
    return timingSafeEqual(bufA, bufB);
  };

  // Same-origin server-side authentication relay (ensures sign-in works even when browser WebChannel to Firestore is blocked)
  app.post('/api/auth/login', async (req, res) => {
    try {
      const { businessName, username, password } = req.body || {};
      const cleanBizInput = String(businessName || '').trim().slice(0, 200);
      const rawUserInput = String(username || '').trim().toLowerCase().slice(0, 100);
      const cleanCredential = String(password || '').trim().slice(0, 200);

      if (!rawUserInput || !cleanCredential) {
        return res.status(400).json({ success: false, error: 'Username and password are required.' });
      }

      const db = getServerFirestore();

      let matchBiz: any = null;
      if (cleanBizInput) {
        const cleanBizLower = cleanBizInput.toLowerCase();
        const compactBizLower = cleanBizLower.replace(/[^a-z0-9]/g, '');
        const bSnap = await getDocs(query(collection(db, 'businesses'), limit(200)));
        matchBiz = bSnap.docs
          .map((d) => d.data())
          .find((b: any) => {
            const bName = String(b?.name || '').trim().toLowerCase();
            const compactB = bName.replace(/[^a-z0-9]/g, '');
            return bName === cleanBizLower || compactB === compactBizLower;
          });
        if (!matchBiz) {
          return res.status(404).json({
            success: false,
            code: 'BAR_NOT_FOUND',
            error: `Bar "${cleanBizInput}" not found. Please check spelling.`,
          });
        }
      }

      const uQuery = matchBiz
        ? query(collection(db, 'users'), where('businessId', '==', matchBiz.id), limit(200))
        : query(collection(db, 'users'), where('username', '==', rawUserInput), limit(20));
      const uSnap = await getDocs(uQuery);

      const normalizedInput = rawUserInput.replace(/[_.-]/g, ' ').replace(/\s+/g, ' ').trim();
      const compactInput = rawUserInput.replace(/[\s_.-]/g, '');

      const candidates = uSnap.docs
        .map((d) => d.data() as any)
        .filter((u) => {
          if (!u || u.isArchived) return false;
          if (matchBiz && u.businessId && u.businessId !== matchBiz.id) return false;

          const userUName = String(u.username || '').toLowerCase();
          const userName = String(u.name || '').toLowerCase().replace(/\s*\(.*?\)\s*/g, '').trim();
          const normUName = userUName.replace(/[_.-]/g, ' ').replace(/\s+/g, ' ').trim();
          const compactUName = userUName.replace(/[\s_.-]/g, '');
          const normName = userName.replace(/[_.-]/g, ' ').replace(/\s+/g, ' ').trim();
          const compactName = userName.replace(/[\s_.-]/g, '');

          return (
            userUName === rawUserInput ||
            userName === rawUserInput ||
            normUName === normalizedInput ||
            compactUName === compactInput ||
            normName === normalizedInput ||
            compactName === compactInput
          );
        });

      const verifyUser = (u: any) => {
        if (u.password && u.passwordSalt) {
          if (safeHexEqual(hashSaltedCredential(cleanCredential, String(u.passwordSalt)), String(u.password))) {
            return true;
          }
        } else if (u.password && safeHexEqual(String(u.password), cleanCredential)) {
          return true;
        }

        if (u.pinCode && u.pinSalt) {
          if (safeHexEqual(hashSaltedCredential(cleanCredential, String(u.pinSalt)), String(u.pinCode))) {
            return true;
          }
        } else if (u.pinCode && safeHexEqual(String(u.pinCode), cleanCredential)) {
          return true;
        }

        return false;
      };

      const matchedUser = candidates.find(verifyUser);
      if (!matchedUser) {
        return res.status(401).json({ success: false, error: 'Wrong username or password.' });
      }

      if (!matchBiz && matchedUser.businessId) {
        const bSnap = await getDocs(query(collection(db, 'businesses'), where('id', '==', matchedUser.businessId), limit(1)));
        if (!bSnap.empty) {
          matchBiz = bSnap.docs[0].data();
        }
      }

      const sanitizedUser = {
        id: matchedUser.id,
        businessId: matchedUser.businessId,
        name: matchedUser.name,
        username: matchedUser.username,
        role: matchedUser.role,
        createdAt: matchedUser.createdAt,
        ...(matchedUser.isArchived !== undefined ? { isArchived: matchedUser.isArchived } : {}),
      };

      return res.json({
        success: true,
        user: sanitizedUser,
        business: matchBiz || null,
      });
    } catch (err: any) {
      console.error('POST /api/auth/login error:', err?.message || err);
      return res.status(500).json({ success: false, error: 'Authentication service temporarily unavailable.' });
    }
  });

  // Same-origin authoritative user verification (sanitized — never exposes credentials/hashes/salts)
  app.get('/api/auth/user/:userId', async (req, res) => {
    try {
      const cleanUserId = sanitizeDocId(req.params.userId);
      if (!cleanUserId) {
        return res.status(400).json({ success: false, error: 'Invalid user ID.' });
      }
      const db = getServerFirestore();
      const uSnap = await getDocs(query(collection(db, 'users'), where('id', '==', cleanUserId), limit(1)));
      if (uSnap.empty) {
        return res.status(404).json({ success: false, notFound: true, error: 'User not found.' });
      }
      const u = uSnap.docs[0].data() as any;
      return res.json({
        success: true,
        user: {
          id: u.id,
          businessId: u.businessId,
          name: u.name,
          username: u.username,
          role: u.role,
          createdAt: u.createdAt,
          ...(u.isArchived !== undefined ? { isArchived: u.isArchived } : {}),
        },
      });
    } catch (err: any) {
      console.error('GET /api/auth/user/:userId error:', err?.message || err);
      return res.status(500).json({ success: false, error: 'Verification service temporarily unavailable.' });
    }
  });

  // --- Single Source of Truth: Same-origin tenant Firestore relay ---
  // Ensures preview browsers (where direct WebChannel/gRPC may be blocked) read and write
  // the exact same Firestore database as mobile clients, with actor + tenant + role checks.
  const sanitizeUser = (u: any) => ({
    id: u.id,
    businessId: u.businessId,
    name: u.name,
    username: u.username,
    role: u.role,
    createdAt: u.createdAt,
    ...(u.updatedAt ? { updatedAt: u.updatedAt } : {}),
    ...(u.isArchived !== undefined ? { isArchived: u.isArchived } : {}),
  });

  async function verifyTenantActor(db: ReturnType<typeof getServerFirestore>, bizId: string, actorUserId: string) {
    const cleanActorId = sanitizeDocId(actorUserId || '');
    if (!cleanActorId) return null;
    const uSnap = await getDocs(query(collection(db, 'users'), where('id', '==', cleanActorId), limit(1)));
    if (uSnap.empty) return null;
    const actor = uSnap.docs[0].data() as any;
    if (!actor || actor.isArchived) return null;
    if (actor.businessId && actor.businessId !== bizId) return null;
    return actor;
  }

  const WRITABLE_TENANT_COLLECTIONS = new Set([
    'businesses',
    'users',
    'products',
    'inventory',
    'shifts',
    'shiftStockItems',
    'stockAdditions',
    'stockMovements',
    'expenses',
    'discrepancies',
    'events',
    'mpesaAccounts',
    'interTransfers',
    'partners',
    'handoverDrafts',
    'loans',
  ]);

  const DELETABLE_TENANT_COLLECTIONS = new Set([
    'products',
    'inventory',
    'stockAdditions',
    'expenses',
    'partners',
    'handoverDrafts',
    'loans',
  ]);

  const OWNER_ONLY_DELETE_COLLECTIONS = new Set(['products', 'inventory', 'partners']);

  app.get('/api/tenant/:bizId/snapshot', async (req, res) => {
    try {
      const bizId = sanitizeDocId(req.params.bizId);
      const actorUserId = String(req.header('x-actor-user-id') || req.query.actorUserId || '');
      if (!bizId) {
        return res.status(400).json({ success: false, error: 'Invalid business ID.' });
      }
      const db = getServerFirestore();
      const actor = await verifyTenantActor(db, bizId, actorUserId);
      if (!actor) {
        return res.status(403).json({ success: false, error: 'Unauthorized actor for this business.' });
      }

      const [
        bizSnap,
        usersSnap,
        productsSnap,
        invSnap,
        shiftsSnap,
        addSnap,
        expSnap,
        discSnap,
        evtSnap,
        mpesaSnap,
        inTrfSnap,
        outTrfSnap,
        loansSnap,
        partnersSnap,
      ] = await Promise.all([
        getDocs(query(collection(db, 'businesses'), where('id', '==', bizId), limit(1))),
        getDocs(query(collection(db, 'users'), where('businessId', '==', bizId), limit(200))),
        getDocs(query(collection(db, 'products'), where('businessId', '==', bizId), limit(500))),
        getDocs(query(collection(db, 'inventory'), where('businessId', '==', bizId), limit(500))),
        getDocs(query(collection(db, 'shifts'), where('businessId', '==', bizId), limit(200))),
        getDocs(query(collection(db, 'stockAdditions'), where('businessId', '==', bizId), limit(500))),
        getDocs(query(collection(db, 'expenses'), where('businessId', '==', bizId), limit(500))),
        getDocs(query(collection(db, 'discrepancies'), where('businessId', '==', bizId), limit(500))),
        getDocs(query(collection(db, 'events'), where('businessId', '==', bizId), limit(200))),
        getDocs(query(collection(db, 'mpesaAccounts'), where('businessId', '==', bizId), limit(100))),
        getDocs(query(collection(db, 'interTransfers'), where('toBusinessId', '==', bizId), limit(200))),
        getDocs(query(collection(db, 'interTransfers'), where('fromBusinessId', '==', bizId), limit(200))),
        getDocs(query(collection(db, 'loans'), where('businessId', '==', bizId), limit(200))),
        getDocs(query(collection(db, 'partners'), where('businessId', '==', bizId), limit(100))),
      ]);

      const shifts = shiftsSnap.docs
        .map((d) => d.data() as any)
        .filter((s) => s && s.id && s.status !== 'DISCARDED')
        .sort((a, b) => new Date(b.openedAt || 0).getTime() - new Date(a.openedAt || 0).getTime());

      // Scope shiftStockItems strictly by shiftId (active + last 5 closed) so Busy Bee & larger bars
      // never silently hit the 500-document collection ceiling and lose active shift counts.
      const targetShiftIds = Array.from(
        new Set([
          ...shifts.filter((s) => s.status === 'ACTIVE' || s.status === 'OPENING_VERIFICATION').map((s) => s.id),
          ...shifts.slice(0, 6).map((s) => s.id),
        ])
      ).slice(0, 8);

      const ssiSnaps = await Promise.all(
        targetShiftIds.map((shiftId) =>
          getDocs(query(collection(db, 'shiftStockItems'), where('shiftId', '==', shiftId), limit(500)))
        )
      );
      const ssiMap = new Map<string, any>();
      ssiSnaps.forEach((snap) => {
        snap.docs.forEach((d) => {
          const item = d.data() as any;
          if (item && item.id) ssiMap.set(item.id, item);
        });
      });

      const trfMap = new Map<string, any>();
      [...inTrfSnap.docs, ...outTrfSnap.docs].forEach((d) => {
        const t = d.data() as any;
        if (t && t.id) trfMap.set(t.id, t);
      });

      const allShiftDocs = shiftsSnap.docs.map((d) => d.data() as any).filter((s) => s && s.id);
      const discardedShiftIds = new Set<string>(
        allShiftDocs.filter((s) => s.status === 'DISCARDED').map((s) => s.id)
      );

      return res.json({
        success: true,
        businessId: bizId,
        fetchedAt: new Date().toISOString(),
        source: 'firestore_relay',
        business: bizSnap.empty ? null : bizSnap.docs[0].data(),
        users: usersSnap.docs.map((d) => sanitizeUser(d.data())),
        products: productsSnap.docs.map((d) => d.data()),
        inventory: invSnap.docs.map((d) => d.data()),
        shifts,
        shiftStockItems: Array.from(ssiMap.values()),
        stockAdditions: addSnap.docs.map((d) => d.data()).filter((a: any) => !discardedShiftIds.has(a?.shiftId)),
        expenses: expSnap.docs.map((d) => d.data()).filter((e: any) => !discardedShiftIds.has(e?.shiftId)),
        discrepancies: discSnap.docs.map((d) => d.data()).filter((disc: any) => !discardedShiftIds.has(disc?.shiftId)),
        events: evtSnap.docs
          .map((d) => d.data() as any)
          .sort((a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime())
          .slice(0, 120),
        mpesaAccounts: mpesaSnap.docs.map((d) => d.data()),
        interTransfers: Array.from(trfMap.values()),
        loans: loansSnap.docs.map((d) => d.data()),
        partners: partnersSnap.docs.map((d) => d.data()),
      });
    } catch (err: any) {
      console.error('GET /api/tenant/:bizId/snapshot error:', err?.message || err);
      return res.status(500).json({ success: false, error: 'Failed to load authoritative business state.' });
    }
  });

  app.post('/api/tenant/:bizId/write', async (req, res) => {
    try {
      const bizId = sanitizeDocId(req.params.bizId);
      const actorUserId = String(req.header('x-actor-user-id') || req.body?.actorUserId || '');
      const { collection: coll, docId, data } = req.body || {};
      if (!bizId || !WRITABLE_TENANT_COLLECTIONS.has(String(coll || '')) || !docId || !data || typeof data !== 'object') {
        return res.status(400).json({ success: false, error: 'Invalid write payload.' });
      }
      const db = getServerFirestore();
      const actor = await verifyTenantActor(db, bizId, actorUserId);
      if (!actor) {
        return res.status(403).json({ success: false, error: 'Unauthorized actor for this business.' });
      }

      // Role capability guard: workers cannot alter business profile or other staff accounts
      if (coll === 'businesses' && actor.role !== 'OWNER') {
        return res.status(403).json({ success: false, error: 'Only the owner can update business settings.' });
      }
      if (coll === 'users' && actor.role !== 'OWNER' && sanitizeDocId(docId) !== sanitizeDocId(actor.id)) {
        return res.status(403).json({ success: false, error: 'Insufficient permission to modify another user.' });
      }

      const cleanId = sanitizeDocId(docId);
      const cleanData: Record<string, any> = JSON.parse(JSON.stringify(data));
      if (coll !== 'businesses' && coll !== 'interTransfers') {
        cleanData.businessId = bizId;
      }
      if (coll === 'businesses') {
        if (cleanId !== bizId) {
          return res.status(403).json({ success: false, error: 'Cannot write to another business profile.' });
        }
        cleanData.id = bizId;
      }
      if (!cleanData.updatedAt) {
        cleanData.updatedAt = new Date().toISOString();
      }
      // Prevent workers from escalating their own role via relay write
      if (coll === 'users' && actor.role !== 'OWNER') {
        cleanData.role = actor.role;
      }

      await setDoc(doc(db, coll, cleanId), cleanData, { merge: true });
      return res.json({ success: true, collection: coll, docId: cleanId, updatedAt: cleanData.updatedAt });
    } catch (err: any) {
      console.error('POST /api/tenant/:bizId/write error:', err?.message || err);
      return res.status(500).json({ success: false, error: 'Failed to persist record.' });
    }
  });

  app.post('/api/tenant/:bizId/delete', async (req, res) => {
    try {
      const bizId = sanitizeDocId(req.params.bizId);
      const actorUserId = String(req.header('x-actor-user-id') || req.body?.actorUserId || '');
      const { collection: coll, docId } = req.body || {};
      if (!bizId || !DELETABLE_TENANT_COLLECTIONS.has(String(coll || '')) || !docId) {
        return res.status(400).json({ success: false, error: 'Invalid or protected delete target.' });
      }
      const db = getServerFirestore();
      const actor = await verifyTenantActor(db, bizId, actorUserId);
      if (!actor) {
        return res.status(403).json({ success: false, error: 'Unauthorized actor for this business.' });
      }
      if (OWNER_ONLY_DELETE_COLLECTIONS.has(coll) && actor.role !== 'OWNER') {
        return res.status(403).json({ success: false, error: 'Only the owner can delete catalog records.' });
      }
      const cleanId = sanitizeDocId(docId);
      await deleteDoc(doc(db, coll, cleanId));
      return res.json({ success: true, collection: coll, docId: cleanId });
    } catch (err: any) {
      console.error('POST /api/tenant/:bizId/delete error:', err?.message || err);
      return res.status(500).json({ success: false, error: 'Failed to delete record.' });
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
