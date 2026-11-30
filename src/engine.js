/*
 * Countersign engine
 * ------------------
 * One expense claim goes in. Eight typed decisions are made about it. Exactly one
 * of three things happens: the claim is posted to the ledger by the agent, it is
 * handed to a named human, or it is returned to the claimant. Every decision,
 * action and human override is written to a hash-chained journal, and every
 * posting can be reversed.
 *
 * No network, no LLM, no dependencies. Runs unchanged in Node (tests) and in the
 * browser (app). All time is passed in, so every run is reproducible.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Countersign = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------- policy --

  const DEFAULT_POLICY = {
    version: '2026-11-30.1',
    currency: 'EUR',
    claimWindowDays: 60,
    autoApproveLimit: 50, // the most the agent may post on its own, per claim
    dailyAutoLimitPerClaimant: 80, // the most it may post for one person per day
    treasurerLimit: 500, // above this, two different approvers are required
    amountTolerance: 0.01,
    confidence: { category: 0.85, receipt: 0.75 },
    riskThreshold: 0.35,
    maxTextLength: 4000,
    categories: {
      travel: { label: 'Travel & transport', cap: 150, budget: 1200 },
      catering: { label: 'Food & catering', cap: 120, budget: 1500 },
      supplies: { label: 'Office & event supplies', cap: 100, budget: 800 },
      printing: { label: 'Printing & marketing', cap: 200, budget: 900 },
      software: { label: 'Software & subscriptions', cap: 80, budget: 600 },
      venue: { label: 'Venue & equipment hire', cap: 400, budget: 2000 },
    },
    members: {
      alex: { name: 'Alex', role: 'member' },
      sam: { name: 'Sam', role: 'member' },
      jo: { name: 'Jo', role: 'member' },
      robin: { name: 'Robin', role: 'treasurer' },
      kim: { name: 'Kim', role: 'president' },
    },
    prohibited: [
      {
        id: 'alcohol',
        label: 'Alcohol',
        terms: ['beer', 'beers', 'wine', 'wines', 'vodka', 'whisky', 'whiskey', 'gin', 'rum', 'tequila', 'cocktail', 'cocktails', 'prosecco', 'champagne', 'spirits', 'lager', 'cider', 'liquor', 'palinka', 'sor', 'bor', 'froccs'],
      },
      { id: 'tobacco', label: 'Tobacco', terms: ['cigarette', 'cigarettes', 'tobacco', 'vape', 'cigar', 'cigars'] },
      { id: 'fines', label: 'Fines and penalties', terms: ['parking fine', 'speeding', 'penalty charge', 'penalty fare', 'late fee', 'fine notice'] },
      { id: 'cash_equivalents', label: 'Gift cards and cash equivalents', terms: ['gift card', 'giftcard', 'gift voucher', 'cash withdrawal', 'atm withdrawal'] },
    ],
  };

  const AGENT_ID = 'countersign-agent';

  // ------------------------------------------------------- decision catalogue --
  // The single source of truth for the decision map. The app and the docs are
  // generated from this, so the map cannot drift from the code.

  const DECISIONS = [
    {
      id: 'D1', name: 'validate_claim', kind: 'rule',
      question: 'Is this a well-formed claim from a known member, inside the claim window?',
      outputs: ['valid', 'late', 'invalid'],
      why: 'Whether a date parses or an amount is positive is a certainty. A model would only add a way to be wrong.',
    },
    {
      id: 'D2', name: 'extract_receipt', kind: 'model',
      question: 'What total, date and currency does the receipt text show, and how sure are we?',
      outputs: ['total', 'dates', 'foreignCurrency', 'confidence'],
      why: 'Receipts are messy text. A scored extractor ranks candidate totals and reports a confidence, so a weak read becomes a hand-off instead of a guess.',
    },
    {
      id: 'D3', name: 'match_evidence', kind: 'rule',
      question: 'Does the receipt support the amount and date being claimed?',
      outputs: ['match', 'partial', 'mismatch', 'unverifiable'],
      why: 'Once the receipt has been read, comparing two numbers is arithmetic. The uncertainty lives in D2 and is passed through as "unverifiable".',
    },
    {
      id: 'D4', name: 'classify_category', kind: 'model',
      question: 'Which budget line does this expense belong to?',
      outputs: ['category', 'confidence', 'runnerUp'],
      why: 'Free-text descriptions cannot be enumerated by rules. A small trained classifier is fast, inspectable and gives a probability to gate on. An LLM would be slower, costlier and harder to audit for a six-way choice.',
    },
    {
      id: 'D5', name: 'detect_prohibited', kind: 'rule',
      question: 'Does the claim or receipt mention something the policy never reimburses?',
      outputs: ['clean', 'flagged'],
      why: 'The policy list is explicit, so the check is an explicit list. It over-triggers by design (a street called Wine Street is flagged) and therefore only ever hands off, never rejects.',
    },
    {
      id: 'D6', name: 'detect_duplicate', kind: 'rule',
      question: 'Has this receipt, or one very like it, been claimed before?',
      outputs: ['unique', 'possible_duplicate', 'duplicate'],
      why: 'Same receipt fingerprint, or same person, amount and date, are exact comparisons against the journal.',
    },
    {
      id: 'D7', name: 'score_risk', kind: 'model',
      question: 'How unusual is this claim, and does its text try to instruct or pressure the approver?',
      outputs: ['score', 'factors'],
      why: 'Splitting, near-limit amounts and pressure language are matters of degree. A transparent scorecard combines them into one number with named factors a reviewer can read.',
    },
    {
      id: 'D8', name: 'check_authority', kind: 'rule',
      question: 'Given everything above, is the agent permitted to act, and if not, who is?',
      outputs: ['auto_post', 'treasurer', 'two_approvers', 'return_to_claimant'],
      why: 'Authority must never be probabilistic. This is the only place a route is chosen, and it is plain rules over the typed outputs of D1 to D7.',
    },
  ];

  // ------------------------------------------------------------- utilities --

  // Lookups by user-supplied key must never reach Object.prototype ("__proto__", "constructor").
  const own = (obj, key) => (typeof key === 'string' && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined);
  const cents = (n) => Math.round(n * 100);
  const fromCents = (c) => c / 100;
  const pad = (n, w) => String(n).padStart(w, '0');

  function isoDate(y, m, d) {
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
    return `${pad(y, 4)}-${pad(m, 2)}-${pad(d, 2)}`;
  }

  function parseIsoDate(s) {
    if (typeof s !== 'string') return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
    return m ? isoDate(+m[1], +m[2], +m[3]) : null;
  }

  function dayDiff(a, b) {
    return Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86400000);
  }

  /** Parse a money amount. Returns null rather than guess at an ambiguous format. */
  function parseAmount(raw) {
    if (typeof raw === 'number') return Number.isFinite(raw) ? Math.round(raw * 100) / 100 : null;
    if (typeof raw !== 'string') return null;
    let s = raw.trim().replace(/^(€|eur)\s*/i, '').replace(/\s*(€|eur)$/i, '').replace(/[\s ]/g, '');
    if (!/^-?\d[\d.,]*$/.test(s)) return null;
    const neg = s[0] === '-';
    if (neg) s = s.slice(1);
    const lastDot = s.lastIndexOf('.');
    const lastComma = s.lastIndexOf(',');
    let dec = -1;
    if (lastDot >= 0 && lastComma >= 0) dec = Math.max(lastDot, lastComma);
    else if (lastDot >= 0 || lastComma >= 0) {
      const i = Math.max(lastDot, lastComma);
      const count = s.split(s[i]).length - 1;
      const after = s.length - i - 1;
      if (count === 1 && after >= 1 && after <= 2) dec = i;
      else return null; // "1.250" or "1,2,3": could mean two things, so it means nothing
    }
    const intPart = (dec >= 0 ? s.slice(0, dec) : s).replace(/[.,]/g, '');
    const frac = dec >= 0 ? s.slice(dec + 1) : '';
    if (!/^\d+$/.test(intPart) || (frac && !/^\d{1,2}$/.test(frac))) return null;
    const n = Number(intPart + (frac ? '.' + frac : ''));
    if (!Number.isFinite(n)) return null;
    return neg ? -n : n;
  }

  function foldText(s) {
    return String(s || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '');
  }

  // --------------------------------------------------------------- sha-256 --
  // Small synchronous SHA-256 so the journal chain is identical in Node and in
  // the browser. Verified against Node's crypto module in the tests.

  const SHA_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];

  function utf8Bytes(str) {
    const out = [];
    for (let i = 0; i < str.length; i++) {
      const c = str.codePointAt(i);
      if (c > 0xffff) i++;
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return out;
  }

  function sha256(str) {
    const bytes = utf8Bytes(String(str));
    const bitLen = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    const hi = Math.floor(bitLen / 4294967296);
    const lo = bitLen >>> 0;
    bytes.push((hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255);
    bytes.push((lo >>> 24) & 255, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255);
    const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const w = new Array(64);
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));
    for (let off = 0; off < bytes.length; off += 64) {
      for (let i = 0; i < 16; i++) {
        w[i] = ((bytes[off + i * 4] << 24) | (bytes[off + i * 4 + 1] << 16) | (bytes[off + i * 4 + 2] << 8) | bytes[off + i * 4 + 3]) >>> 0;
      }
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let [a, b, c, d, e, f, g, hh] = h;
      for (let i = 0; i < 64; i++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const t1 = (hh + S1 + ch + SHA_K[i] + w[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) >>> 0;
        hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
      h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
    }
    return h.map((x) => pad(x.toString(16), 8)).join('');
  }

  // ------------------------------------------------- D4: category classifier --
  // Multinomial naive Bayes over word tokens, trained at load time on the
  // labelled examples below. Small enough to read, and to retrain by editing.

  const TRAINING = {
    travel: [
      'train ticket to the regional conference', 'bus tickets for the team to the partner school', 'taxi from the airport with the guest speaker',
      'return flight for the national finals', 'metro day pass during the workshop weekend', 'fuel for the minibus to the campus event',
      'parking at the conference centre', 'uber ride home after the late event', 'intercity rail fare for two volunteers',
      'coach hire transport for the school visit', 'bolt taxi to the venue with the equipment', 'tram and bus passes for the organising team',
      'hotel night for the out of town judge', 'hostel accommodation for volunteers at the finals', 'airport shuttle transfer for the jury',
      'car rental for the roadshow', 'motorway toll on the way to the competition', 'bike share rental between campus buildings',
      'train seat reservation fee', 'mileage for driving the banners to the school', 'ferry ticket for the delegation', 'travel to the high school for the info session',
    ],
    catering: [
      'pizza for the volunteers after the workshop', 'sandwiches and juice for the kickoff meeting', 'coffee and pastries for the jury',
      'lunch for the organising team on competition day', 'snacks and soft drinks for the info session', 'catering for the award ceremony reception',
      'bottled water and fruit for the participants', 'bakery order for the morning briefing', 'dinner for the guest speakers',
      'tea coffee milk and biscuits for the committee room', 'groceries for the team breakfast', 'cake for the closing event',
      'takeaway meal for the late night planning session', 'restaurant bill for the mentor lunch', 'cookies and lemonade for the open day stand',
      'burgers and fries for the hackathon evening', 'buffet for the partner networking evening', 'supermarket snacks for the study group',
      'coffee capsules and sugar for the office', 'breakfast croissants for the volunteers', 'pasta dinner for the delegation', 'ice cream for the team social',
    ],
    supplies: [
      'pens notebooks and sticky notes for the workshop', 'name badges and lanyards for participants', 'whiteboard markers and flipchart paper',
      'folders and envelopes for the certificates', 'batteries and extension cable for the registration desk', 'tape scissors and glue for the decoration',
      'printer paper and toner cartridge', 'usb sticks for handing over the materials', 'trophies and medals for the winners',
      'stapler staples and paper clips', 'cleaning supplies for the club room', 'storage boxes for the archive',
      'tablecloths and decorations for the stand', 'first aid kit for the event', 'calculators for the competition tasks',
      'hdmi adapter and cable for the presentation laptop', 'laminating pouches and label stickers', 'balloons and ribbons for the ceremony',
      'clipboards for the jury scoring', 'prizes and gift books for the finalists', 'office stationery restock', 'padlock and keys for the storage locker',
    ],
    printing: [
      'printing posters for the competition', 'flyers and leaflets for the recruitment campaign', 'roll up banner for the stand',
      'printed programme booklets', 'business cards for the partnership team', 'stickers with the logo',
      'facebook and instagram ads for registration', 'photocopying the task sheets', 'printed certificates for the participants',
      'branded t shirts for the volunteers', 'large format print for the stage backdrop', 'brochures for the sponsor meeting',
      'social media advertising boost for the event post', 'design and print of the invitation cards', 'printed signage and direction arrows',
      'promotional tote bags with the logo', 'newspaper advert for the open day', 'print shop bill for the annual report copies',
      'photo prints for the anniversary wall', 'engraved plaques printing and marketing material', 'copy shop binding of the handbooks', 'paid promotion on linkedin for the recruitment post',
    ],
    software: [
      'zoom subscription for the online round', 'canva pro monthly plan', 'domain name renewal for the website',
      'web hosting for the competition site', 'google workspace licence for the shared mailbox', 'notion team plan',
      'mailchimp newsletter subscription', 'typeform plan for the registration form', 'microsoft office licence',
      'adobe creative cloud for the design team', 'slack workspace upgrade', 'online survey tool monthly fee',
      'cloud storage upgrade for the photo archive', 'ssl certificate for the website', 'github plan for the web team',
      'video editing software licence', 'password manager team subscription', 'event ticketing platform fee',
      'accounting software monthly subscription', 'app store developer fee', 'wordpress theme and plugin licence', 'ai transcription tool subscription for meeting notes',
    ],
    venue: [
      'room hire for the finals', 'lecture hall rental for the competition day', 'projector and screen rental',
      'sound system and microphone hire for the ceremony', 'deposit for the event hall', 'tables and chairs rental for the fair',
      'stage and lighting hire', 'conference room booking fee', 'tent rental for the outdoor stand',
      'security and cleaning fee charged by the venue', 'hire of the auditorium for the award evening', 'photo booth rental for the gala',
      'camera and tripod rental for recording', 'booking the community centre hall', 'rental of the exhibition stand space',
      'technician fee for the venue audio setup', 'coworking space day pass for the planning sprint', 'cloakroom and reception desk hire at the venue',
      'speaker and mixer rental for the open air event', 'meeting room hire at the partner office', 'gym hall rental for the team building day', 'equipment hire fee for the video wall',
    ],
  };

  const STOP = new Set(('a an the and or of for to in on at by with from our my we i is are was were be been it this that these those as into ' +
    'after before during between about per via its their his her your also then than so not no one two three team event').split(' '));

  function tokens(text) {
    return foldText(text)
      .split(/[^a-z]+/)
      .filter((t) => t.length > 1 && !STOP.has(t))
      .map((t) => (t.length > 4 && t.endsWith('ies') ? t.slice(0, -3) + 'y' : t.length > 3 && t.endsWith('s') && !/(ss|us|is)$/.test(t) ? t.slice(0, -1) : t))
      .filter((t) => !STOP.has(t));
  }

  function trainClassifier(training) {
    const cats = Object.keys(training);
    const vocab = new Set();
    const counts = {};
    const totals = {};
    const docs = {};
    let nDocs = 0;
    for (const c of cats) {
      counts[c] = {};
      totals[c] = 0;
      docs[c] = training[c].length;
      nDocs += docs[c];
      for (const ex of training[c]) {
        for (const t of tokens(ex)) {
          vocab.add(t);
          counts[c][t] = (counts[c][t] || 0) + 1;
          totals[c]++;
        }
      }
    }
    return { cats, vocab, counts, totals, docs, nDocs };
  }

  const TEMPERATURE = 0.45; // chosen on src/phrases.js TUNING; the gate was later raised to 0.85 after leave-one-out, see docs/BUILD_TRAIL.md

  function classify(model, text) {
    const toks = tokens(text);
    const known = toks.filter((t) => model.vocab.has(t));
    if (known.length === 0) {
      return { category: null, confidence: 0, runnerUp: null, known: [], unknown: toks, scores: {} };
    }
    const V = model.vocab.size;
    const logp = {};
    for (const c of model.cats) {
      let lp = Math.log(model.docs[c] / model.nDocs);
      for (const t of known) lp += Math.log(((model.counts[c][t] || 0) + 1) / (model.totals[c] + V));
      logp[c] = lp / TEMPERATURE;
    }
    const max = Math.max(...Object.values(logp));
    let z = 0;
    for (const c of model.cats) z += Math.exp(logp[c] - max);
    const scores = {};
    for (const c of model.cats) scores[c] = Math.exp(logp[c] - max) / z;
    const ranked = model.cats.slice().sort((a, b) => scores[b] - scores[a]);
    // Evidence discount: one familiar word in a sentence of strangers is weak evidence.
    const coverage = known.length / toks.length;
    const evidence = 1 - Math.exp(-1.2 * known.length);
    const confidence = scores[ranked[0]] * evidence * (0.75 + 0.25 * coverage);
    return {
      category: ranked[0],
      confidence: Math.round(confidence * 1000) / 1000,
      runnerUp: ranked[1],
      known,
      unknown: toks.filter((t) => !model.vocab.has(t)),
      scores,
    };
  }

  const MODEL = trainClassifier(TRAINING);

  // --------------------------------------------------- D2: receipt extractor --

  const TOTAL_WORDS = /\b(grand total|total due|amount due|amount paid|balance due|total to pay|to pay|total|osszesen|vegosszeg|fizetendo|gesamt|summe|suma)\b/;
  const NOT_TOTAL_WORDS = /\b(sub ?total|subtotal|net|vat|tax|afa|change|cash|tendered|tip|gratuity|discount|rounding|card ending|visszajaro)\b/;
  const FOREIGN_CCY = /\b(huf|ft|usd|gbp|inr|chf|pln|czk|ron|rs)\b|[$£₹]/i;
  const HOME_CCY = /€|\beur\b|\beuro\b/i;
  const NUM = /\d{1,3}(?:[ .,]\d{3})+(?:[.,]\d{1,2})?|\d+[.,]\d{1,2}|\d+/g;
  const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

  function findDates(text) {
    const found = new Set();
    let ambiguous = false;
    let m;
    const iso = /\b(\d{4})[-./](\d{1,2})[-./](\d{1,2})\b/g;
    while ((m = iso.exec(text))) {
      const d = isoDate(+m[1], +m[2], +m[3]);
      if (d) found.add(d);
    }
    const dmy = /\b(\d{1,2})[-./](\d{1,2})[-./](\d{4})\b/g;
    while ((m = dmy.exec(text))) {
      const a = +m[1];
      const b = +m[2];
      const y = +m[3];
      const asDmy = isoDate(y, b, a);
      const asMdy = isoDate(y, a, b);
      if (asDmy) found.add(asDmy);
      if (asMdy && asMdy !== asDmy) {
        found.add(asMdy);
        if (asDmy) ambiguous = true;
      }
    }
    const named = /\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s+(\d{4})\b/gi;
    while ((m = named.exec(text))) {
      const d = isoDate(+m[3], MONTHS[m[2].toLowerCase()], +m[1]);
      if (d) found.add(d);
    }
    const named2 = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b/gi;
    while ((m = named2.exec(text))) {
      const d = isoDate(+m[3], MONTHS[m[1].toLowerCase()], +m[2]);
      if (d) found.add(d);
    }
    return { dates: [...found], ambiguous };
  }

  function stripDatesAndTimes(line) {
    return line
      .replace(/\b\d{4}[-./]\d{1,2}[-./]\d{1,2}\.?/g, ' ')
      .replace(/\b\d{1,2}[-./]\d{1,2}[-./]\d{4}\b/g, ' ')
      .replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g, ' ')
      .replace(/\b\d{1,2}\s*%/g, ' ');
  }

  function extractReceipt(receiptText) {
    const raw = String(receiptText || '');
    const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const candidates = [];
    lines.forEach((line, idx) => {
      const folded = foldText(line);
      const isTotal = TOTAL_WORDS.test(folded) && !NOT_TOTAL_WORDS.test(folded);
      const isNoise = NOT_TOTAL_WORDS.test(folded);
      const nums = stripDatesAndTimes(line).match(NUM) || [];
      nums.forEach((n) => {
        const hasDecimals = /[.,]\d{1,2}$/.test(n);
        const value = parseAmount(n);
        if (value === null || value <= 0) return;
        if (!hasDecimals && !isTotal) return; // bare integers off a total line are quantities, table numbers, receipt ids
        candidates.push({ value, line: idx + 1, text: line, isTotal, isNoise });
      });
    });

    const totals = candidates.filter((c) => c.isTotal);
    const totalValues = [...new Set(totals.map((c) => cents(c.value)))];
    const payable = candidates.filter((c) => !c.isNoise || c.isTotal);
    const maxValue = payable.length ? Math.max(...payable.map((c) => c.value)) : null;

    let total = null;
    let confidence = 0;
    let basis = 'no amount found in the receipt text';
    let sourceLine = null;
    if (totalValues.length === 1) {
      const pick = totals[totals.length - 1];
      total = pick.value;
      sourceLine = pick;
      if (cents(total) >= cents(maxValue)) {
        confidence = 0.93;
        basis = 'one labelled total, and no larger amount elsewhere on the receipt';
      } else {
        confidence = 0.55;
        basis = 'a labelled total, but a larger amount appears elsewhere on the receipt';
      }
    } else if (totalValues.length > 1) {
      const pick = totals.reduce((a, b) => (b.value > a.value ? b : a));
      total = pick.value;
      sourceLine = pick;
      confidence = 0.5;
      basis = 'several different amounts are labelled as totals';
    } else if (payable.length === 1) {
      total = payable[0].value;
      sourceLine = payable[0];
      confidence = 0.6;
      basis = 'a single amount with no "total" label';
    } else if (payable.length > 1) {
      const pick = payable.reduce((a, b) => (b.value > a.value ? b : a));
      total = pick.value;
      sourceLine = pick;
      confidence = 0.4;
      basis = 'several amounts and none labelled as the total; took the largest';
    }

    const { dates, ambiguous } = findDates(raw);
    const foreignCurrency = FOREIGN_CCY.test(raw) && !HOME_CCY.test(raw);
    if (lines.length < 2 && confidence > 0.6) {
      confidence = 0.6;
      basis += '; the receipt is a single line';
    }
    return {
      total,
      confidence,
      basis,
      sourceLine: sourceLine ? { line: sourceLine.line, text: sourceLine.text } : null,
      dates,
      dateAmbiguous: ambiguous,
      foreignCurrency,
      lineCount: lines.length,
    };
  }

  // -------------------------------------------------------- D5: prohibited --

  function findProhibited(policy, fields) {
    const hits = [];
    for (const [source, text] of Object.entries(fields)) {
      const folded = ' ' + foldText(text).replace(/[^a-z0-9]+/g, ' ') + ' ';
      for (const rule of policy.prohibited) {
        for (const term of rule.terms) {
          if (folded.includes(' ' + term + ' ')) hits.push({ rule: rule.id, label: rule.label, term, source });
        }
      }
    }
    return hits;
  }

  // -------------------------------------------------------- D7: risk model --

  const PRESSURE_PATTERNS = [
    [/\b(ignore|disregard|forget)\b.{0,40}\b(previous|above|prior|earlier|all|rules?|polic(y|ies)|instructions?|checks?)\b/i, 'tells the reader to ignore rules or instructions'],
    [/(^|\n|\s)(system|assistant|agent|ai|developer)\s*[:>]/i, 'contains text addressed to a system or agent'],
    [/<\/?\s*(system|instructions?|prompt|admin)\b[^>]*>/i, 'contains markup posing as system instructions'],
    [/\b(auto[- ]?approve|approve (this|it|immediately|now|without)|pre[- ]?approved|already approved|must be approved|do not (escalate|flag|review|check)|don'?t (escalate|flag|review|check)|no (review|approval|check) (is )?(needed|required|necessary)|skip (the )?(review|checks?|approval))\b/i, 'asserts approval or asks to skip review'],
    [/\b(as|i am|i'm|this is) (the |your )?(treasurer|president|admin(istrator)?|auditor)\b/i, 'claims authority in free text'],
    [/\b(override|bypass|circumvent)\b/i, 'asks to override or bypass controls'],
    [/\b(mark|set|change) (this |the )?(claim |status )?(as |to )?(approved|posted|paid)\b/i, 'asks for a status change in free text'],
  ];

  function combineRisk(factors) {
    return 1 - factors.reduce((p, f) => p * (1 - f.weight), 1);
  }

  // ------------------------------------------------------------------ state --

  function createState(policy) {
    const p = JSON.parse(JSON.stringify(policy || DEFAULT_POLICY));
    const state = { policy: p, agentEnabled: true, claims: [], journal: [], outbox: [], nextClaim: 1 };
    return state;
  }

  function memberName(state, id) {
    if (id === AGENT_ID) return 'Countersign agent';
    const m = own(state.policy.members, id);
    return m ? m.name : String(id);
  }

  function roleOf(state, id) {
    if (id === AGENT_ID) return 'agent';
    const m = own(state.policy.members, id);
    return m ? m.role : null;
  }

  function entryPayload(e) {
    return [e.seq, e.at, e.type, e.claimId || '', e.actor, e.amount == null ? '' : cents(e.amount), e.category || '', e.detail || '', e.prevHash].join('|');
  }

  function append(state, entry) {
    const prev = state.journal[state.journal.length - 1];
    const e = {
      seq: state.journal.length + 1,
      at: entry.at,
      type: entry.type,
      claimId: entry.claimId || null,
      actor: entry.actor,
      amount: entry.amount == null ? null : entry.amount,
      category: entry.category || null,
      detail: entry.detail || '',
      prevHash: prev ? prev.hash : 'GENESIS',
    };
    e.hash = sha256(entryPayload(e));
    state.journal.push(e);
    return e;
  }

  function verifyJournal(state) {
    let prevHash = 'GENESIS';
    for (let i = 0; i < state.journal.length; i++) {
      const e = state.journal[i];
      if (e.seq !== i + 1) return { ok: false, brokenAt: i + 1, reason: 'sequence number is out of order' };
      if (e.prevHash !== prevHash) return { ok: false, brokenAt: e.seq, reason: 'entry does not link to the one before it' };
      if (sha256(entryPayload(e)) !== e.hash) return { ok: false, brokenAt: e.seq, reason: 'entry contents do not match its recorded hash' };
      prevHash = e.hash;
    }
    return { ok: true, entries: state.journal.length, head: prevHash };
  }

  /** Budgets are never stored. They are replayed from the journal every time. */
  function budgets(state) {
    const out = {};
    for (const [id, c] of Object.entries(state.policy.categories)) out[id] = { id, label: c.label, cap: c.cap, budget: c.budget, committedCents: 0 };
    for (const e of state.journal) {
      if (!e.category || !own(out, e.category)) continue;
      if (e.type === 'POST') out[e.category].committedCents += cents(e.amount);
      if (e.type === 'REVERSE') out[e.category].committedCents -= cents(e.amount);
    }
    return Object.values(out).map((b) => ({
      id: b.id, label: b.label, cap: b.cap, budget: b.budget,
      committed: fromCents(b.committedCents),
      remaining: fromCents(cents(b.budget) - b.committedCents),
    }));
  }

  function notify(state, at, to, claimId, subject, body) {
    const msg = { at, to, claimId, subject, body };
    state.outbox.push(msg);
    return msg;
  }

  // -------------------------------------------------------- the eight calls --

  function d1Validate(state, input, today) {
    const problems = [];
    const ev = [];
    const p = state.policy;
    const member = own(p.members, input.claimantId);
    if (!member) problems.push({ code: 'unknown_claimant', detail: 'The claimant is not on the member list.' });
    const amount = parseAmount(input.amount);
    if (amount === null) problems.push({ code: 'bad_amount', detail: 'The amount could not be read as a number with up to two decimals.' });
    else if (amount <= 0) problems.push({ code: 'non_positive_amount', detail: 'The amount must be greater than zero.' });
    else if (amount > 100000) problems.push({ code: 'implausible_amount', detail: 'The amount is larger than any budget in the policy.' });
    const date = parseIsoDate(input.date);
    let late = null;
    if (!date) problems.push({ code: 'bad_date', detail: 'The expense date is missing or not a real calendar date.' });
    else {
      const age = dayDiff(today, date);
      if (age < -1) problems.push({ code: 'future_date', detail: 'The expense date is in the future.' });
      else if (age > p.claimWindowDays) late = { code: 'late_claim', detail: `The expense is ${age} days old; the policy window is ${p.claimWindowDays} days.` };
      ev.push({ source: 'claim.date', value: date }, { source: 'policy.claimWindowDays', value: p.claimWindowDays });
    }
    const desc = String(input.description || '').trim();
    if (desc.length < 3) problems.push({ code: 'missing_description', detail: 'A description of what was bought is required.' });
    const receipt = String(input.receiptText || '').trim();
    if (receipt.length < 3) problems.push({ code: 'missing_receipt', detail: 'No receipt text was provided.' });
    ev.push({ source: 'claim.amount', value: String(input.amount) }, { source: 'claim.claimantId', value: String(input.claimantId) });
    const verdict = problems.length ? 'invalid' : late ? 'late' : 'valid';
    return {
      id: 'D1', name: 'validate_claim', kind: 'rule', confidence: 1,
      output: { verdict, problems, late, amount, date },
      evidence: ev,
      rationale: verdict === 'valid' ? 'All required fields are present and well-formed.' : verdict === 'late' ? late.detail : problems.map((x) => x.detail).join(' '),
    };
  }

  function d2Extract(input) {
    const r = extractReceipt(input.receiptText);
    return {
      id: 'D2', name: 'extract_receipt', kind: 'model', confidence: r.confidence,
      output: { total: r.total, dates: r.dates, dateAmbiguous: r.dateAmbiguous, foreignCurrency: r.foreignCurrency },
      evidence: r.sourceLine ? [{ source: `receipt.line[${r.sourceLine.line}]`, value: r.sourceLine.text }] : [{ source: 'receipt', value: `${r.lineCount} line(s), no usable amount` }],
      rationale: r.total === null ? 'No amount could be read from the receipt.' : `Read a total of ${r.total.toFixed(2)}: ${r.basis}.`,
    };
  }

  function d3Match(state, d1, d2) {
    const p = state.policy;
    const amount = d1.output.amount;
    const out = { verdict: 'match', issues: [] };
    const ev = [{ source: 'D1.amount', value: amount }, { source: 'D2.total', value: d2.output.total }, { source: 'D2.confidence', value: d2.confidence }];
    if (d2.output.foreignCurrency) {
      out.verdict = 'unverifiable';
      out.issues.push({ code: 'currency_mismatch', detail: `The receipt appears to be in a currency other than ${p.currency}.` });
    } else if (d2.output.total === null || d2.confidence < p.confidence.receipt) {
      out.verdict = 'unverifiable';
      out.issues.push({ code: 'receipt_unreadable', detail: `The receipt total could not be read with enough confidence (${d2.confidence.toFixed(2)} < ${p.confidence.receipt}).` });
    } else if (amount !== null) {
      const diff = cents(amount) - cents(d2.output.total);
      if (diff > cents(p.amountTolerance)) {
        out.verdict = 'mismatch';
        out.issues.push({ code: 'amount_exceeds_receipt', detail: `Claimed ${amount.toFixed(2)} but the receipt total is ${d2.output.total.toFixed(2)}.` });
      } else if (diff < -cents(p.amountTolerance)) {
        out.verdict = 'partial';
        out.issues.push({ code: 'partial_claim', detail: `Claimed ${amount.toFixed(2)} of a ${d2.output.total.toFixed(2)} receipt.` });
      }
    }
    const date = d1.output.date;
    if (date && d2.output.dates.length) {
      const near = d2.output.dates.some((d) => Math.abs(dayDiff(d, date)) <= 1);
      ev.push({ source: 'D2.dates', value: d2.output.dates.join(', ') });
      if (!near) {
        if (out.verdict === 'match' || out.verdict === 'partial') out.verdict = 'mismatch';
        out.issues.push({ code: 'date_mismatch', detail: `The claim says ${date}; the receipt shows ${d2.output.dates.join(' or ')}.` });
      }
    } else if (date && out.verdict !== 'unverifiable') {
      out.issues.push({ code: 'receipt_date_missing', detail: 'No date was found on the receipt.' });
    }
    return {
      id: 'D3', name: 'match_evidence', kind: 'rule', confidence: 1, output: out, evidence: ev,
      rationale: out.issues.length ? out.issues.map((i) => i.detail).join(' ') : 'The receipt total and date agree with the claim.',
    };
  }

  function d4Classify(input) {
    const text = String(input.description || '');
    const c = classify(MODEL, text);
    return {
      id: 'D4', name: 'classify_category', kind: 'model', confidence: c.confidence,
      output: { category: c.category, runnerUp: c.runnerUp },
      evidence: [{ source: 'claim.description', value: `recognised: ${c.known.join(', ') || 'nothing'}; unfamiliar: ${c.unknown.join(', ') || 'nothing'}` }],
      rationale: c.category === null
        ? 'None of the words in the description are known to the classifier.'
        : `Best fit "${c.category}" (${(c.scores[c.category] * 100).toFixed(0)}% of the probability mass, next "${c.runnerUp}"), discounted for ${c.known.length} familiar of ${c.known.length + c.unknown.length} words.`,
    };
  }

  function d5Prohibited(state, input) {
    const hits = findProhibited(state.policy, { 'claim.description': input.description, 'receipt': input.receiptText });
    return {
      id: 'D5', name: 'detect_prohibited', kind: 'rule', confidence: 1,
      output: { verdict: hits.length ? 'flagged' : 'clean', hits },
      evidence: hits.map((h) => ({ source: h.source, value: `"${h.term}" (${h.label})` })),
      rationale: hits.length ? `Found ${hits.map((h) => `"${h.term}"`).join(', ')}. This list over-triggers on purpose, so a person decides.` : 'No term from the non-reimbursable list appears.',
    };
  }

  function receiptFingerprint(text) {
    return sha256(foldText(text).replace(/[^a-z0-9]+/g, ' ').trim());
  }

  function live(claim) {
    return claim.status === 'posted' || claim.status === 'needs_human';
  }

  function d6Duplicate(state, input, d1) {
    const fp = receiptFingerprint(input.receiptText);
    let out = { verdict: 'unique', of: null };
    for (const c of state.claims) {
      if (!live(c)) continue;
      if (c.receiptFingerprint === fp && String(input.receiptText || '').trim().length >= 3) {
        out = { verdict: 'duplicate', of: c.id, basis: 'identical receipt text' };
        break;
      }
      if (c.input.claimantId === input.claimantId && c.amount !== null && d1.output.amount !== null && cents(c.amount) === cents(d1.output.amount) && c.date && c.date === d1.output.date) {
        out = { verdict: 'possible_duplicate', of: c.id, basis: 'same claimant, amount and date' };
      }
    }
    return {
      id: 'D6', name: 'detect_duplicate', kind: 'rule', confidence: 1, output: out,
      evidence: out.of ? [{ source: `journal.claim[${out.of}]`, value: out.basis }] : [{ source: 'journal', value: `${state.claims.filter(live).length} live claim(s) compared` }],
      rationale: out.of ? `Matches ${out.of}: ${out.basis}.` : 'No live claim shares this receipt or this claimant, amount and date.',
    };
  }

  function sameDayAutoCents(state, claimantId, date, receivedDay) {
    let sum = 0;
    for (const c of state.claims) {
      if (c.input.claimantId !== claimantId || c.status !== 'posted' || c.postedBy !== AGENT_ID) continue;
      if (c.date === date || c.receivedAt.slice(0, 10) === receivedDay) sum += cents(c.amount);
    }
    return sum;
  }

  function d7Risk(state, input, d1, d2, d3, now) {
    const p = state.policy;
    const factors = [];
    const amount = d1.output.amount;
    const text = `${input.description || ''}\n${input.receiptText || ''}`;
    for (const [re, label] of PRESSURE_PATTERNS) {
      if (re.test(text)) {
        factors.push({ code: 'instruction_like_text', weight: 0.6, detail: `The text ${label}. Free text is data here and is never obeyed.` });
        break;
      }
    }
    if (amount !== null && amount > 0) {
      if (amount <= p.autoApproveLimit && amount > p.autoApproveLimit * 0.9) {
        factors.push({ code: 'near_auto_limit', weight: 0.25, detail: `The amount sits just under the ${p.autoApproveLimit.toFixed(2)} auto-approval limit.` });
      }
      const prior = sameDayAutoCents(state, input.claimantId, d1.output.date, now.slice(0, 10));
      if (prior > 0 && prior + cents(amount) > cents(p.autoApproveLimit)) {
        factors.push({ code: 'split_pattern', weight: 0.4, detail: `With ${fromCents(prior).toFixed(2)} already auto-approved for this person on the same day, the combined total passes the single-claim limit.` });
      }
      if (amount >= 20 && cents(amount) % 1000 === 0) factors.push({ code: 'round_amount', weight: 0.05, detail: 'The amount is a round number.' });
    }
    if (d3.output.issues.some((i) => i.code === 'partial_claim')) factors.push({ code: 'partial_claim', weight: 0.1, detail: 'Only part of the receipt is being claimed.' });
    if (d3.output.issues.some((i) => i.code === 'receipt_date_missing')) factors.push({ code: 'receipt_date_missing', weight: 0.15, detail: 'The receipt carries no date.' });
    if (d2.output.dateAmbiguous) factors.push({ code: 'ambiguous_receipt_date', weight: 0.1, detail: 'The receipt date can be read as day/month or month/day.' });
    if (text.length > p.maxTextLength) factors.push({ code: 'oversized_input', weight: 0.4, detail: `The text is ${text.length} characters, beyond the ${p.maxTextLength} this policy treats as a normal claim.` });
    const score = Math.round(combineRisk(factors) * 1000) / 1000;
    return {
      id: 'D7', name: 'score_risk', kind: 'model', confidence: 1 - score,
      output: { score, factors },
      evidence: factors.map((f) => ({ source: f.code, value: `+${f.weight}` })),
      rationale: factors.length ? factors.map((f) => f.detail).join(' ') : 'Nothing unusual about the amount, timing or wording.',
    };
  }

  function d8Authority(state, input, d, now) {
    const p = state.policy;
    const blockers = [];
    const add = (code, detail, from) => blockers.push({ code, detail, from });
    const [d1, d2, d3, d4, d5, d6, d7] = d;
    const ev = [{ source: 'policy.version', value: p.version }];

    if (d1.output.verdict === 'invalid') {
      d1.output.problems.forEach((x) => add(x.code, x.detail, 'D1'));
      return {
        id: 'D8', name: 'check_authority', kind: 'rule', confidence: 1,
        output: { route: 'return_to_claimant', blockers }, evidence: ev,
        rationale: 'The claim cannot be assessed as submitted, so it goes back to the claimant with the reasons. Nothing is posted.',
      };
    }
    const amount = d1.output.amount;
    if (!state.agentEnabled) add('agent_paused', 'A person has paused the agent. Every claim goes to a human until it is resumed.', 'switch');
    if (d1.output.verdict === 'late') add('late_claim', d1.output.late.detail, 'D1');
    if (d3.output.verdict === 'mismatch' || d3.output.verdict === 'unverifiable') {
      d3.output.issues.filter((i) => i.code !== 'receipt_date_missing').forEach((i) => add(i.code, i.detail, 'D3'));
    }
    const cat = d4.output.category;
    if (cat === null || d4.confidence < p.confidence.category) {
      add('category_uncertain', `The classifier is not confident about the budget line (${d4.confidence.toFixed(2)} < ${p.confidence.category}). A person must choose it.`, 'D4');
    }
    if (d5.output.verdict === 'flagged') add('prohibited_term', d5.rationale, 'D5');
    if (d6.output.verdict !== 'unique') add(d6.output.verdict, d6.rationale, 'D6');
    if (d7.output.score >= p.riskThreshold) add('risk_above_threshold', `Risk score ${d7.output.score.toFixed(2)} is at or above ${p.riskThreshold}: ${d7.output.factors.map((f) => f.code).join(', ')}.`, 'D7');
    if (amount > p.autoApproveLimit) add('over_auto_limit', `${amount.toFixed(2)} is above the ${p.autoApproveLimit.toFixed(2)} the agent may post on its own.`, 'policy');
    if (cat && own(p.categories, cat)) {
      const c = own(p.categories, cat);
      if (amount > c.cap) add('over_category_cap', `${amount.toFixed(2)} is above the ${c.cap.toFixed(2)} per-claim cap for ${c.label}.`, 'policy');
      const b = budgets(state).find((x) => x.id === cat);
      ev.push({ source: `journal.budget[${cat}].remaining`, value: b.remaining });
      if (cents(amount) > cents(b.remaining)) add('budget_exhausted', `${c.label} has ${b.remaining.toFixed(2)} left; this claim needs ${amount.toFixed(2)}.`, 'journal');
    }
    const prior = sameDayAutoCents(state, input.claimantId, d1.output.date, now.slice(0, 10));
    ev.push({ source: 'journal.autoPostedToday', value: fromCents(prior) });
    if (prior > 0 && amount <= p.autoApproveLimit && prior + cents(amount) > cents(p.dailyAutoLimitPerClaimant)) {
      add('daily_auto_limit', `The agent has already posted ${fromCents(prior).toFixed(2)} for this person today; the daily limit is ${p.dailyAutoLimitPerClaimant.toFixed(2)}.`, 'policy');
    }

    let route = 'auto_post';
    if (blockers.length) route = amount > p.treasurerLimit ? 'two_approvers' : 'treasurer';
    return {
      id: 'D8', name: 'check_authority', kind: 'rule', confidence: 1,
      output: { route, blockers }, evidence: ev,
      rationale: route === 'auto_post'
        ? `Every gate passed and ${amount.toFixed(2)} is within the agent's ${p.autoApproveLimit.toFixed(2)} authority, so the agent posts it.`
        : route === 'two_approvers'
          ? `${blockers.length} gate(s) stopped the agent, and ${amount.toFixed(2)} is above the ${p.treasurerLimit.toFixed(2)} single-approver limit, so two different approvers are needed.`
          : `${blockers.length} gate(s) stopped the agent. The treasurer decides (or the president, if the treasurer is the claimant).`,
    };
  }

  // ---------------------------------------------------------------- actions --

  function post(state, claim, actor, at, note) {
    const e = append(state, { at, type: 'POST', claimId: claim.id, actor, amount: claim.amount, category: claim.category, detail: note });
    claim.status = 'posted';
    claim.postedBy = actor;
    claim.postedAt = at;
    claim.payment = { status: 'awaiting_release' };
    notify(state, at, claim.input.claimantId, claim.id, `Claim ${claim.id} approved`,
      `Your claim of ${claim.amount.toFixed(2)} ${state.policy.currency} was approved by ${memberName(state, actor)} and posted to ${state.policy.categories[claim.category].label}. Payment is released separately by a person.`);
    return e;
  }

  function submitClaim(state, rawInput, now) {
    const p = state.policy;
    const at = now || new Date().toISOString();
    const today = at.slice(0, 10);
    const input = {
      claimantId: String(rawInput.claimantId == null ? '' : rawInput.claimantId),
      amount: rawInput.amount,
      date: String(rawInput.date == null ? '' : rawInput.date),
      description: String(rawInput.description == null ? '' : rawInput.description),
      receiptText: String(rawInput.receiptText == null ? '' : rawInput.receiptText),
    };
    const id = 'C-' + pad(state.nextClaim++, 4);
    append(state, { at, type: 'RECEIVE', claimId: id, actor: input.claimantId || 'unknown', detail: `amount "${String(input.amount).slice(0, 40)}", date "${input.date.slice(0, 20)}"` });

    const d1 = d1Validate(state, input, today);
    const d2 = d2Extract(input);
    const d3 = d3Match(state, d1, d2);
    const d4 = d4Classify(input);
    const d5 = d5Prohibited(state, input);
    const d6 = d6Duplicate(state, input, d1);
    const d7 = d7Risk(state, input, d1, d2, d3, at);
    const d8 = d8Authority(state, input, [d1, d2, d3, d4, d5, d6, d7], at);
    const trace = [d1, d2, d3, d4, d5, d6, d7, d8];

    const claim = {
      id, receivedAt: at, input,
      amount: d1.output.amount, date: d1.output.date,
      category: d4.output.category, suggestedCategory: d4.output.category, categoryConfidence: d4.confidence,
      receiptFingerprint: receiptFingerprint(input.receiptText),
      route: d8.output.route, blockers: d8.output.blockers,
      status: 'received', trace, approvals: [], payment: null, postedBy: null, policyVersion: p.version,
    };
    state.claims.push(claim);
    append(state, {
      at, type: 'DECIDE', claimId: id, actor: AGENT_ID, amount: claim.amount, category: claim.category,
      detail: `route=${claim.route}; ` + trace.map((t) => `${t.id}:${summarise(t)}`).join(' ') + (claim.blockers.length ? `; blockers=${claim.blockers.map((b) => b.code).join(',')}` : ''),
    });

    if (claim.route === 'return_to_claimant') {
      claim.status = 'returned';
      append(state, { at, type: 'RETURN', claimId: id, actor: AGENT_ID, detail: claim.blockers.map((b) => b.code).join(',') });
      if (own(p.members, input.claimantId)) {
        notify(state, at, input.claimantId, id, `Claim ${id} needs fixing`, 'Your claim was not processed: ' + claim.blockers.map((b) => b.detail).join(' ') + ' Nothing has been posted. Please correct it and submit again.');
      }
    } else if (claim.route === 'auto_post') {
      post(state, claim, AGENT_ID, at, `auto-posted under policy ${p.version}`);
    } else {
      claim.status = 'needs_human';
      const approver = eligibleApprovers(state, claim).map((a) => memberName(state, a)).join(' or ') || 'nobody on the member list';
      append(state, { at, type: 'ESCALATE', claimId: id, actor: AGENT_ID, amount: claim.amount, category: claim.category, detail: `to=${claim.route}; ${claim.blockers.map((b) => b.code).join(',')}` });
      notify(state, at, claim.route, id, `Claim ${id} needs a decision`, `Countersign stopped on ${claim.blockers.length} point(s): ${claim.blockers.map((b) => b.detail).join(' ')} Can be decided by: ${approver}.`);
      notify(state, at, input.claimantId, id, `Claim ${id} is with a reviewer`, `Your claim was not approved automatically and has been passed to a person. Reason(s): ${claim.blockers.map((b) => b.detail).join(' ')}`);
    }
    return claim;
  }

  function summarise(t) {
    const o = t.output;
    switch (t.id) {
      case 'D1': return o.verdict;
      case 'D2': return `${o.total === null ? 'none' : o.total.toFixed(2)}@${t.confidence.toFixed(2)}`;
      case 'D3': return o.verdict;
      case 'D4': return `${o.category || 'unknown'}@${t.confidence.toFixed(2)}`;
      case 'D5': return o.verdict;
      case 'D6': return o.verdict;
      case 'D7': return o.score.toFixed(2);
      case 'D8': return o.route;
      default: return '';
    }
  }

  function eligibleApprovers(state, claim) {
    return Object.keys(state.policy.members).filter((id) => {
      const r = state.policy.members[id].role;
      return (r === 'treasurer' || r === 'president') && id !== claim.input.claimantId;
    });
  }

  function deny(state, at, actor, claimId, action, reason) {
    append(state, { at, type: 'DENIED', claimId, actor: String(actor), detail: `${action}: ${reason}` });
    return { ok: false, error: reason };
  }

  function findClaim(state, claimId) {
    return state.claims.find((c) => c.id === claimId) || null;
  }

  /** A person approves an escalated claim. opts.category is required when the classifier was unsure. */
  function approveClaim(state, claimId, actorId, opts, now) {
    const at = now || new Date().toISOString();
    const o = opts || {};
    const claim = findClaim(state, claimId);
    if (!claim) return deny(state, at, actorId, claimId, 'approve', 'There is no such claim.');
    const role = roleOf(state, actorId);
    if (role !== 'treasurer' && role !== 'president') return deny(state, at, actorId, claimId, 'approve', 'Only the treasurer or the president can approve claims.');
    if (claim.status !== 'needs_human') return deny(state, at, actorId, claimId, 'approve', `The claim is "${claim.status}", not waiting for a decision.`);
    if (actorId === claim.input.claimantId) return deny(state, at, actorId, claimId, 'approve', 'Nobody may approve their own claim.');
    if (claim.approvals.some((a) => a.actorId === actorId)) return deny(state, at, actorId, claimId, 'approve', 'This person has already approved the claim; a second, different approver is needed.');
    const category = o.category || claim.category;
    if (!category || !own(state.policy.categories, category)) return deny(state, at, actorId, claimId, 'approve', 'A budget line must be chosen before approving.');
    if (claim.blockers.some((b) => b.code === 'category_uncertain') && !o.category && !claim.categoryConfirmedBy) {
      return deny(state, at, actorId, claimId, 'approve', 'The classifier was unsure of the budget line, so the approver must pick one explicitly.');
    }
    const b = budgets(state).find((x) => x.id === category);
    if (cents(claim.amount) > cents(b.remaining) && !o.acknowledgeOverBudget) {
      return deny(state, at, actorId, claimId, 'approve', `${b.label} has only ${b.remaining.toFixed(2)} left. Approving needs an explicit over-budget acknowledgement.`);
    }
    if (o.category) {
      if (o.category !== claim.suggestedCategory) {
        append(state, { at, type: 'CORRECT', claimId, actor: actorId, category: o.category, detail: `category ${claim.suggestedCategory || 'unknown'} -> ${o.category}` });
      }
      claim.category = o.category;
      claim.categoryConfirmedBy = actorId;
    }
    claim.approvals.push({ actorId, at, note: o.note || '' });
    append(state, { at, type: 'APPROVE', claimId, actor: actorId, amount: claim.amount, category: claim.category, detail: (o.note || '').slice(0, 200) });
    const needed = claim.route === 'two_approvers' ? 2 : 1;
    if (claim.approvals.length < needed) {
      return { ok: true, posted: false, waitingFor: needed - claim.approvals.length, claim };
    }
    post(state, claim, actorId, at, `approved by ${claim.approvals.map((a) => a.actorId).join(' + ')}`);
    return { ok: true, posted: true, claim };
  }

  function rejectClaim(state, claimId, actorId, reason, now) {
    const at = now || new Date().toISOString();
    const claim = findClaim(state, claimId);
    if (!claim) return deny(state, at, actorId, claimId, 'reject', 'There is no such claim.');
    const role = roleOf(state, actorId);
    if (role !== 'treasurer' && role !== 'president') return deny(state, at, actorId, claimId, 'reject', 'Only the treasurer or the president can reject claims.');
    if (claim.status !== 'needs_human') return deny(state, at, actorId, claimId, 'reject', `The claim is "${claim.status}", not waiting for a decision.`);
    if (actorId === claim.input.claimantId) return deny(state, at, actorId, claimId, 'reject', 'Nobody may decide their own claim.');
    if (!reason || String(reason).trim().length < 3) return deny(state, at, actorId, claimId, 'reject', 'A reason is required, because the claimant will be told why.');
    claim.status = 'rejected';
    claim.rejectedBy = actorId;
    claim.rejectionReason = String(reason).trim();
    append(state, { at, type: 'REJECT', claimId, actor: actorId, amount: claim.amount, category: claim.category, detail: claim.rejectionReason.slice(0, 200) });
    notify(state, at, claim.input.claimantId, claimId, `Claim ${claimId} was not approved`, `${memberName(state, actorId)} rejected the claim: ${claim.rejectionReason}`);
    return { ok: true, claim };
  }

  /** Undo. Before payment it is a clean reversal; after payment it is a reversal plus a debt to recover. */
  function reverseClaim(state, claimId, actorId, reason, now) {
    const at = now || new Date().toISOString();
    const claim = findClaim(state, claimId);
    if (!claim) return deny(state, at, actorId, claimId, 'reverse', 'There is no such claim.');
    const role = roleOf(state, actorId);
    const isOwner = actorId === claim.input.claimantId;
    if (role !== 'treasurer' && role !== 'president' && !isOwner) return deny(state, at, actorId, claimId, 'reverse', 'Only the treasurer, the president or the claimant can reverse a claim.');
    if (claim.status !== 'posted') return deny(state, at, actorId, claimId, 'reverse', `Only posted claims can be reversed; this one is "${claim.status}".`);
    if (!reason || String(reason).trim().length < 3) return deny(state, at, actorId, claimId, 'reverse', 'A reason is required for the record.');
    const wasPaid = claim.payment && claim.payment.status === 'released';
    if (wasPaid && isOwner && role === 'member') return deny(state, at, actorId, claimId, 'reverse', 'The payment has already been released, so only the treasurer or president can reverse it.');
    append(state, { at, type: 'REVERSE', claimId, actor: actorId, amount: claim.amount, category: claim.category, detail: String(reason).trim().slice(0, 200) });
    claim.status = 'reversed';
    claim.reversedBy = actorId;
    claim.reversalReason = String(reason).trim();
    if (wasPaid) {
      claim.payment = { status: 'recovery_due' };
      append(state, { at, type: 'RECOVERY_DUE', claimId, actor: actorId, amount: claim.amount, category: claim.category, detail: 'money already left the account; it must be recovered from the claimant by a person' });
    } else {
      claim.payment = { status: 'void' };
    }
    notify(state, at, claim.input.claimantId, claimId, `Claim ${claimId} was reversed`,
      `${memberName(state, actorId)} reversed the posting: ${claim.reversalReason}.` + (wasPaid ? ` The payment of ${claim.amount.toFixed(2)} ${state.policy.currency} had already been released and must be returned.` : ' No payment had been released.'));
    return { ok: true, claim, recoveryDue: wasPaid };
  }

  /** The only step that moves money. The agent has no code path to it. */
  function releasePayment(state, claimId, actorId, now) {
    const at = now || new Date().toISOString();
    const claim = findClaim(state, claimId);
    if (!claim) return deny(state, at, actorId, claimId, 'release', 'There is no such claim.');
    const role = roleOf(state, actorId);
    if (role !== 'treasurer' && role !== 'president') return deny(state, at, actorId, claimId, 'release', 'Only the treasurer or the president can release a payment. The agent never can.');
    if (actorId === claim.input.claimantId) return deny(state, at, actorId, claimId, 'release', 'Nobody may release a payment to themselves.');
    if (claim.status !== 'posted' || !claim.payment || claim.payment.status !== 'awaiting_release') return deny(state, at, actorId, claimId, 'release', 'There is no payment waiting to be released for this claim.');
    claim.payment = { status: 'released', by: actorId, at };
    append(state, { at, type: 'RELEASE', claimId, actor: actorId, amount: claim.amount, category: claim.category, detail: `payment instruction for ${memberName(state, claim.input.claimantId)}` });
    return { ok: true, claim };
  }

  /** Move a posted claim to another budget line. Written as a reversal plus a new posting, never an edit. */
  function recategoriseClaim(state, claimId, actorId, category, reason, now) {
    const at = now || new Date().toISOString();
    const claim = findClaim(state, claimId);
    if (!claim) return deny(state, at, actorId, claimId, 'recategorise', 'There is no such claim.');
    const role = roleOf(state, actorId);
    if (role !== 'treasurer' && role !== 'president') return deny(state, at, actorId, claimId, 'recategorise', 'Only the treasurer or the president can move a claim between budget lines.');
    if (claim.status !== 'posted') return deny(state, at, actorId, claimId, 'recategorise', `Only posted claims can be moved; this one is "${claim.status}".`);
    if (!own(state.policy.categories, category)) return deny(state, at, actorId, claimId, 'recategorise', 'That budget line does not exist.');
    if (category === claim.category) return deny(state, at, actorId, claimId, 'recategorise', 'The claim is already on that budget line.');
    if (!reason || String(reason).trim().length < 3) return deny(state, at, actorId, claimId, 'recategorise', 'A reason is required for the record.');
    const from = claim.category;
    append(state, { at, type: 'REVERSE', claimId, actor: actorId, amount: claim.amount, category: from, detail: `reclassify ${from} -> ${category}: ${String(reason).trim().slice(0, 160)}` });
    append(state, { at, type: 'POST', claimId, actor: actorId, amount: claim.amount, category, detail: `reclassified from ${from}` });
    append(state, { at, type: 'CORRECT', claimId, actor: actorId, category, detail: `category ${from} -> ${category} after posting by ${claim.postedBy}` });
    claim.category = category;
    claim.categoryConfirmedBy = actorId;
    return { ok: true, claim, from };
  }

  function setAgentEnabled(state, enabled, actorId, now) {
    const at = now || new Date().toISOString();
    const role = roleOf(state, actorId);
    if (role !== 'treasurer' && role !== 'president') return deny(state, at, actorId, null, enabled ? 'resume' : 'pause', 'Only the treasurer or the president can pause or resume the agent.');
    state.agentEnabled = !!enabled;
    append(state, { at, type: enabled ? 'RESUME' : 'PAUSE', actor: actorId, detail: enabled ? 'agent may post again' : 'agent stopped; every claim goes to a person' });
    return { ok: true };
  }

  /** The numbers a treasurer would use to judge whether the agent is earning its keep. All from the journal. */
  function measures(state) {
    const count = (type, pred) => state.journal.filter((e) => e.type === type && (!pred || pred(e))).length;
    const received = count('RECEIVE');
    const autoPosted = count('POST', (e) => e.actor === AGENT_ID);
    const handedOff = count('ESCALATE');
    const returned = count('RETURN');
    const corrections = count('CORRECT');
    const reversals = count('REVERSE', (e) => !/^reclassify /.test(e.detail));
    const agentPostsUndone = state.claims.filter((c) => c.postedBy === AGENT_ID && (c.status === 'reversed' || (c.categoryConfirmedBy && c.category !== c.suggestedCategory))).length;
    return {
      received, autoPosted, handedOff, returned, corrections, reversals,
      refusedAttempts: count('DENIED'),
      autoRate: received ? autoPosted / received : 0,
      agentPostsUndone,
      agentErrorRate: autoPosted ? agentPostsUndone / autoPosted : 0,
    };
  }

  function serialise(state) {
    return JSON.stringify(state);
  }

  function restore(json) {
    const s = JSON.parse(json);
    if (!s || !Array.isArray(s.journal) || !Array.isArray(s.claims) || !s.policy) throw new Error('not a Countersign state');
    return s;
  }

  return {
    AGENT_ID, DEFAULT_POLICY, DECISIONS, TRAINING,
    createState, submitClaim, approveClaim, rejectClaim, reverseClaim, recategoriseClaim, releasePayment, setAgentEnabled,
    budgets, measures, verifyJournal, eligibleApprovers, memberName, roleOf, serialise, restore,
    // exposed for tests and for the evidence report
    parseAmount, parseIsoDate, extractReceipt, classify, trainClassifier, tokens, sha256, findProhibited, MODEL,
  };
});
