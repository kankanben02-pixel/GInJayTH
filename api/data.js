const { getCol, getSession } = require('./_lib');

const ADMIN_KEYS  = ['TICKETS', 'SERIES', 'MERCH', 'TRAVEL', 'BW_ORD', 'BW_WISH', 'CUSTOM_TPL', 'TRENDS'];
const HEAD_KEYS   = ['ABOUT', 'CUSTOM_ADMINS', 'BW_GIFTS', 'SITE_BG', 'SITE_VIDEO', 'PROFILE'];
const OPEN_KEYS   = ['EVENTS', 'COMMU', 'SEATMAPS'];
const MEMBER_KEYS = ['EVENTS', 'COMMU', 'SEATMAPS']; // ต้องล็อกอินจริง
const OBJ_KEYS    = ['CUSTOM_TPL', 'PROFILE'];
const STR_KEYS    = ['SITE_BG', 'SITE_VIDEO'];
const KNOWN = [...ADMIN_KEYS, ...HEAD_KEYS, ...OPEN_KEYS];

// ช่วงเปิดรับคำอวยพรเจน่า (เวลาไทย) ต้องตรงกับ J_OPEN / J_CLOSE ใน index.html
const J_OPEN  = Date.parse('2026-12-17T00:00:00+07:00');
const J_CLOSE = Date.parse('2027-02-18T00:00:00+07:00');
const MAX_WISH = 10000;

const ID = /^[A-Za-z0-9_-]{1,40}$/;
const URLRE = /^https?:\/\/[^\s"'<>]{1,500}$/;
const str = (v, n) => typeof v === 'string'
  ? v.slice(0, n).replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;') : '';

const clean = {
  EVENTS(it) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(it.d || '')) return null;
    const o = { id: it.id, d: it.d, artist: ['duo', 'ginny', 'jayna'].includes(it.artist) ? it.artist : 'duo' };
    for (const k of ['time', 'th_t', 'en_t', 'th_c', 'en_c', 'th_v', 'en_v', 'map_q', 'tag', 'kw'])
      if (typeof it[k] === 'string') o[k] = str(it[k], 200);
    if (typeof it.note === 'string') o.note = str(it.note, 600);
    if (URLRE.test(it.img || '')) o.img = it.img;
    if (URLRE.test(it.link || '')) o.link = it.link;
    return o.th_t ? o : null;
  },
  COMMU(it) {
    const o = { id: it.id, type: it.type === 'ride' ? 'ride' : 'ticket' };
    for (const k of ['th_b', 'en_b', 'th_t', 'en_t', 'th_d', 'en_d'])
      if (typeof it[k] === 'string') o[k] = str(it[k], 300);
    if (ID.test(String(it.tk))) o.tk = it.tk; // รหัสรายการกดบัตรที่ประกาศนี้ผูกอยู่
    return (o.th_t && o.th_d) ? o : null;
  },
  BW_WISH(it) {
    const name = str(it.name, 60), text = str(it.text, 1000);
    if (!name || !text) return null;
    return {
      id: it.id, name, text,
      gift: ID.test(String(it.gift)) ? it.gift : 'sunflower',
      to: ['jayna', 'ginjay'].includes(it.to) ? it.to : 'jayna',
      at: Date.now(), // ใช้เวลาของเซิร์ฟเวอร์เท่านั้น
      col: it.col === 'white' ? 'white' : 'yellow'
    };
  }
};

// เพิ่มพร 1 ใบแบบ atomic: ส่งพร้อมกันหลายคนก็ไม่ทับกัน
async function addWish(col, it) {
  if (!it || typeof it !== 'object' || !ID.test(String(it.id))) return false;
  const wish = clean.BW_WISH(it);
  if (!wish) return false;
  try {
    await col.updateOne({ _id: 'BW_WISH' }, { $setOnInsert: { value: [] } }, { upsert: true });
  } catch (e) {
    if (e.code !== 11000) throw e; // มีคนสร้างเอกสารพร้อมกันพอดี
  }
  const r = await col.updateOne(
    { _id: 'BW_WISH', 'value.id': { $ne: wish.id }, [`value.${MAX_WISH - 1}`]: { $exists: false } },
    { $push: { value: wish } }
  );
  return r.modifiedCount === 1;
}

// สมาชิกจองที่นั่งได้อย่างเดียว ชื่อบนที่นั่งใช้ชื่อบัญชีที่ล็อกอินจริง
function mergeSeats(old, inc, sess) {
  const who = sess ? sess.u : 'Guest';
  return old.map(om => {
    const nm = inc.find(m => m && m.evId === om.evId);
    if (!nm || !nm.seats || typeof nm.seats !== 'object') return om;
    const seats = { ...(om.seats || {}) };
    let n = 0;
    for (const [k, v] of Object.entries(nm.seats)) {
      if (n >= 3) break;
      if (k in seats || !ID.test(k) || !v || typeof v !== 'object') continue;
      seats[k] = { user: who, flag: str(v.flag, 8), msg: str(v.msg, 60) };
      n++;
    }
    return { ...om, seats };
  });
}

// คนที่ไม่ใช่แอดมิน: เพิ่มได้อย่างเดียว ลบ/แก้ของเดิมไม่ได้
function mergeOpen(key, old, inc, sess) {
  if (!Array.isArray(inc)) return null;
  if (key === 'SEATMAPS') return Array.isArray(old) ? mergeSeats(old, inc, sess) : null;

  const base = Array.isArray(old) ? old : [];
  if (base.length >= 500) return null;
  const have = new Set(base.map(x => x && x.id));
  const fresh = [];
  for (const it of inc) {
    if (fresh.length >= 5) break;
    if (!it || typeof it !== 'object' || !ID.test(String(it.id)) || have.has(it.id)) continue;
    const c = clean[key](it);
    if (c) { fresh.push(c); have.add(c.id); }
  }
  return key === 'COMMU' ? [...fresh, ...base] : [...base, ...fresh];
}

module.exports = async (req, res) => {
  try {
    const col = await getCol();
    const sess = getSession(req);
    const role = sess ? sess.role : 'guest';
    const isHead = role === 'head_admin';
    const isAdmin = isHead || role === 'admin';

    if (req.method === 'GET') {
      const docs = await col.find({}).toArray();
      const out = {};
      for (const d of docs) {
        if (!KNOWN.includes(d._id)) continue;                 // ไม่ปล่อยข้อมูลส่วนตัว เช่น แพลนของสมาชิก
        if (d._id === 'CUSTOM_ADMINS' && !isHead) continue;  // รหัสแอดมินเสริม เห็นเฉพาะ Head Admin
        if (d._id === 'SEATMAPS' && !sess) continue;          // ผังที่นั่งเห็นเฉพาะคนที่ล็อกอิน
        out[d._id] = d.value;
      }
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json(out);
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return res.status(400).json({ error: 'Bad request' });

    // ส่งพรใหม่ (ทุกคน เฉพาะช่วงเวลาที่เปิด)
    if ('BW_NEW' in body) {
      const now = Date.now();
      if (now < J_OPEN || now >= J_CLOSE) return res.status(403).json({ error: 'Closed' });
      if (!(await addWish(col, body.BW_NEW))) return res.status(400).json({ error: 'Wish not saved' });
      return res.status(200).json({ saved: ['BW_WISH'], denied: [] });
    }

    // ลบพร 1 ใบ (แอดมิน) โดยไม่เขียนทับทั้งชุด
    if ('BW_DEL' in body) {
      if (!isAdmin || !ID.test(String(body.BW_DEL))) return res.status(403).json({ error: 'Forbidden' });
      await col.updateOne({ _id: 'BW_WISH' }, { $pull: { value: { id: String(body.BW_DEL) } } });
      return res.status(200).json({ saved: ['BW_WISH'], denied: [] });
    }

    const saved = [], denied = [];
    for (const key of Object.keys(body)) {
      const inc = body[key];
      if (!KNOWN.includes(key)) { denied.push(key); continue; }

      const okType = STR_KEYS.includes(key)
        ? (typeof inc === 'string' && (inc === '' || /^https:\/\/res\.cloudinary\.com\/[^\s"'<>()\\]{1,500}$/.test(inc)))
        : OBJ_KEYS.includes(key)
          ? (inc && typeof inc === 'object' && !Array.isArray(inc))
          : Array.isArray(inc);

      if (!okType || JSON.stringify(inc).length > (isAdmin ? 4000000 : 1500000)) { denied.push(key); continue; }

      const doc = await col.findOne({ _id: key });
      const old = doc ? doc.value : undefined;
      if (JSON.stringify(old) === JSON.stringify(inc)) continue;

      let value;
      if (HEAD_KEYS.includes(key)) {
        if (!isHead) { denied.push(key); continue; }
        value = inc;
      } else if (ADMIN_KEYS.includes(key)) {
        if (!isAdmin) { denied.push(key); continue; }
        value = inc;
      } else {
        if (!isAdmin && MEMBER_KEYS.includes(key) && !sess) { denied.push(key); continue; }
        value = isAdmin ? inc : mergeOpen(key, old, inc, sess);
        if (value === null) { denied.push(key); continue; }
      }
      if (JSON.stringify(old) === JSON.stringify(value)) continue;

      await col.updateOne({ _id: key }, { $set: { value } }, { upsert: true });
      saved.push(key);
    }

    if (denied.length && !saved.length) return res.status(403).json({ error: 'Forbidden', denied });
    return res.status(200).json({ saved, denied });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Server error' });
  }
};
