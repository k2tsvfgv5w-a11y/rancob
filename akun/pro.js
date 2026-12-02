// Web Pro & Team billing, seat management, and Supervisor Dashboard client
// (no DOM, tested in Node with fake fetch).
// Talks only to Supabase REST/RPC and the `create-web-checkout` Edge Function;
// never embeds payment provider secrets.

export const PRO_PLANS = [
  { id: 'pro_semester', priceIdr: 89000, months: 6, seats: 1 },
  { id: 'pro_year', priceIdr: 149000, months: 12, seats: 1, best: true },
];

export const TEAM_ADDON_PRICE = {
  semester: 55000,
  year: 89000,
};

/** Prorates a single add-on seat to the remaining days until `proUntil` (min Rp10.000). */
export function prorateAddonSeatIdr(proUntil, now = new Date()) {
  const expiryMs = proUntil ? Date.parse(proUntil) : NaN;
  if (!Number.isFinite(expiryMs) || expiryMs <= now.getTime()) return TEAM_ADDON_PRICE.year;
  const remainingDays = Math.max(1, Math.ceil((expiryMs - now.getTime()) / 86_400_000));
  return Math.min(
    TEAM_ADDON_PRICE.year,
    Math.max(10000, Math.ceil((remainingDays / 365) * TEAM_ADDON_PRICE.year)),
  );
}

export const TEAM_TIERS = [
  {
    tier: 'team_3',
    seats: 3,
    semesterId: 'team_3_semester',
    yearId: 'team_3_year',
    semesterIdr: 219000,
    yearIdr: 349000,
  },
  {
    tier: 'team_6',
    seats: 6,
    popular: true,
    semesterId: 'team_6_semester',
    yearId: 'team_6_year',
    semesterIdr: 369000,
    yearIdr: 599000,
  },
  {
    tier: 'team_12',
    seats: 12,
    semesterId: 'team_12_semester',
    yearId: 'team_12_year',
    semesterIdr: 599000,
    yearIdr: 999000,
  },
];

export const ALL_PLAN_IDS = new Set([
  'pro_semester',
  'pro_year',
  'team_3_semester',
  'team_3_year',
  'team_6_semester',
  'team_6_year',
  'team_12_semester',
  'team_12_year',
  'team_addon_semester',
  'team_addon_year',
]);

/** Recommends the best-value team bundle for `people` (min 3) and `period`. */
export function recommendTeamBundle(people, period = 'year') {
  const n = Math.max(3, Math.min(50, Math.round(Number(people) || 3)));
  const isYear = period === 'year';
  const indivPrice = isYear ? 149000 : 89000;
  const addonRate = isYear ? TEAM_ADDON_PRICE.year : TEAM_ADDON_PRICE.semester;

  let chosen = TEAM_TIERS[0];
  let extraSeats = 0;
  if (n <= 3) {
    chosen = TEAM_TIERS[0];
  } else if (n <= 6) {
    chosen = TEAM_TIERS[1];
  } else if (n <= 12) {
    chosen = TEAM_TIERS[2];
  } else {
    chosen = TEAM_TIERS[2];
    extraSeats = n - 12;
  }

  return priceTeamSelection(chosen.tier, extraSeats, period, indivPrice, addonRate);
}

/** Calculates pricing & savings vs Pro Individual for any tier + extraSeats. */
export function priceTeamSelection(
  tier,
  extraSeats = 0,
  period = 'year',
  indivPriceOverride = null,
  addonRateOverride = null,
) {
  const spec = TEAM_TIERS.find((x) => x.tier === tier) ?? TEAM_TIERS[1];
  const isYear = period === 'year';
  const months = isYear ? 12 : 6;
  const extra = Math.max(0, Math.min(30, Math.round(Number(extraSeats) || 0)));
  const indivPrice = indivPriceOverride ?? (isYear ? 149000 : 89000);
  const addonRate = addonRateOverride ?? (isYear ? TEAM_ADDON_PRICE.year : TEAM_ADDON_PRICE.semester);
  const basePrice = isYear ? spec.yearIdr : spec.semesterIdr;
  const totalSeats = spec.seats + extra;
  const totalIdr = basePrice + extra * addonRate;
  const retailIdr = indivPrice * totalSeats;
  const savedIdr = Math.max(0, retailIdr - totalIdr);
  const savePct = retailIdr > 0 ? Math.round((savedIdr / retailIdr) * 100) : 0;
  const perSeatIdr = Math.round(totalIdr / totalSeats);
  const perSeatMonthIdr = Math.round(perSeatIdr / months);

  return {
    tier: spec.tier,
    planId: isYear ? spec.yearId : spec.semesterId,
    period: isYear ? 'year' : 'semester',
    months,
    baseSeats: spec.seats,
    extraSeats: extra,
    totalSeats,
    basePriceIdr: basePrice,
    addonRateIdr: addonRate,
    totalIdr,
    retailIdr,
    savedIdr,
    savePct,
    perSeatIdr,
    perSeatMonthIdr,
  };
}

/** Summarizes & groups experiments by PIC for the Supervisor Dashboard. */
export function summarizeSupervisorData(experiments = [], members = []) {
  const active = experiments.filter((e) => !e.archived);
  const completed = active.filter((e) => Number(e.progress_pct ?? 0) >= 100);
  const avgProgress = active.length
    ? Math.round(active.reduce((sum, e) => sum + Number(e.progress_pct ?? 0), 0) / active.length)
    : 0;

  const groupMap = new Map();
  for (const m of members) {
    if (m.status !== 'active') continue;
    const key = m.user_id || m.email;
    groupMap.set(key, {
      key,
      label: m.display_name?.trim() || m.email,
      email: m.email,
      role: m.role,
      status: m.status,
      experiments: [],
    });
  }

  for (const exp of experiments) {
    const key = exp.owner_id || exp.owner_email || exp.pic_name || 'unknown';
    if (!groupMap.has(key)) {
      groupMap.set(key, {
        key,
        label: exp.pic_name || exp.owner_display_name || exp.owner_email || '-',
        email: exp.owner_email || '',
        role: exp.owner_role || 'pic',
        status: 'active',
        experiments: [],
      });
    }
    groupMap.get(key).experiments.push(exp);
  }

  const groups = [...groupMap.values()].map((g) => {
    const gActive = g.experiments.filter((e) => !e.archived);
    const gAvg = gActive.length
      ? Math.round(gActive.reduce((s, e) => s + Number(e.progress_pct ?? 0), 0) / gActive.length)
      : 0;
    return { ...g, activeCount: gActive.length, avgProgress: gAvg };
  });

  const activePics = members.filter((m) => m.status === 'active').length;

  return {
    activeCount: active.length,
    completedCount: completed.length,
    archivedCount: experiments.length - active.length,
    avgProgress,
    activePics,
    groups,
  };
}

const TRUSTED_REDIRECT = /^https:\/\/app(?:\.sandbox)?\.midtrans\.com\//;

const ORDER_PLAN_LABELS = {
  id: {
    pro_semester: 'Rancob Pro (6 Bulan)',
    pro_year: 'Rancob Pro (1 Tahun)',
    team_3_semester: 'Rancob Tim 3 (6 Bulan)',
    team_3_year: 'Rancob Tim 3 (1 Tahun)',
    team_6_semester: 'Rancob Tim 6 (6 Bulan)',
    team_6_year: 'Rancob Tim 6 (1 Tahun)',
    team_12_semester: 'Rancob Tim 12 (6 Bulan)',
    team_12_year: 'Rancob Tim 12 (1 Tahun)',
    team_addon_semester: 'Kursi Tambahan Tim (6 Bulan)',
    team_addon_year: 'Kursi Tambahan Tim (1 Tahun)',
  },
  en: {
    pro_semester: 'Rancob Pro (6 Months)',
    pro_year: 'Rancob Pro (1 Year)',
    team_3_semester: 'Rancob Team 3 (6 Months)',
    team_3_year: 'Rancob Team 3 (1 Year)',
    team_6_semester: 'Rancob Team 6 (6 Months)',
    team_6_year: 'Rancob Team 6 (1 Year)',
    team_12_semester: 'Rancob Team 12 (6 Months)',
    team_12_year: 'Rancob Team 12 (1 Year)',
    team_addon_semester: 'Extra Team Seat (6 Months)',
    team_addon_year: 'Extra Team Seat (1 Year)',
  },
};

const PAYMENT_METHOD_LABELS = {
  id: {
    qris: 'QRIS',
    other_qris: 'QRIS',
    gopay: 'GoPay',
    shopeepay: 'ShopeePay',
    dana: 'DANA',
    ovo: 'OVO',
    bank_transfer: 'Transfer Bank (VA)',
    bca_va: 'BCA Virtual Account',
    bni_va: 'BNI Virtual Account',
    bri_va: 'BRI Virtual Account',
    permata_va: 'Permata Virtual Account',
    cimb_va: 'CIMB Niaga Virtual Account',
    echannel: 'Mandiri Bill Payment',
    credit_card: 'Kartu Kredit / Debit',
  },
  en: {
    qris: 'QRIS',
    other_qris: 'QRIS',
    gopay: 'GoPay',
    shopeepay: 'ShopeePay',
    dana: 'DANA',
    ovo: 'OVO',
    bank_transfer: 'Bank Transfer (VA)',
    bca_va: 'BCA Virtual Account',
    bni_va: 'BNI Virtual Account',
    bri_va: 'BRI Virtual Account',
    permata_va: 'Permata Virtual Account',
    cimb_va: 'CIMB Niaga Virtual Account',
    echannel: 'Mandiri Bill Payment',
    credit_card: 'Credit / Debit Card',
  },
};

export function getOrderPlanLabel(planId, lang = 'id') {
  const dict = lang === 'en' ? ORDER_PLAN_LABELS.en : ORDER_PLAN_LABELS.id;
  return dict[planId] || String(planId || 'Rancob');
}

export function formatPaymentMethod(paymentType, lang = 'id') {
  if (!paymentType) return lang === 'en' ? 'Online Payment (Midtrans)' : 'Pembayaran Online (Midtrans)';
  const key = String(paymentType).trim().toLowerCase();
  const dict = lang === 'en' ? PAYMENT_METHOD_LABELS.en : PAYMENT_METHOD_LABELS.id;
  return dict[key] || String(paymentType);
}

export function isTrustedMidtransUrl(url) {
  return typeof url === 'string' && TRUSTED_REDIRECT.test(url);
}

export function isProActive(proUntil, now = new Date()) {
  if (!proUntil) return false;
  const d = new Date(proUntil);
  return !Number.isNaN(d.getTime()) && d.getTime() > now.getTime();
}

export function createProClient({ url, key, fetch: f = globalThis.fetch }) {
  const origin = String(url).replace(/\/+$/, '');
  const headers = (token) => ({
    'Content-Type': 'application/json',
    apikey: key,
    Authorization: `Bearer ${token}`,
  });

  return {
    /** Reads the signed-in user's Pro expiry from public.rancob_entitlements. */
    async getEntitlement(token) {
      let res;
      try {
        res = await f(`${origin}/rest/v1/rancob_entitlements?select=pro_until,web_pro_until,team_pro_until&limit=1`, {
          method: 'GET',
          headers: headers(token),
        });
      } catch {
        return { ok: false, error: 'network' };
      }
      if (res.status === 401 || res.status === 403) return { ok: false, error: 'badCode' };
      const data = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(data)) return { ok: false, error: 'server' };
      const row = data[0] ?? null;
      return {
        ok: true,
        proUntil: typeof row?.pro_until === 'string' ? row.pro_until : null,
      };
    },

    /** Asks the server to verify pending Midtrans orders directly via Status API. */
    async syncOrders(token) {
      let res;
      try {
        res = await f(`${origin}/functions/v1/create-web-checkout`, {
          method: 'POST',
          headers: headers(token),
          body: JSON.stringify({ action: 'sync' }),
        });
      } catch {
        return { ok: false, error: 'network' };
      }
      if (res.status === 401 || res.status === 403) return { ok: false, error: 'badCode' };
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) return { ok: false, error: 'server' };
      return {
        ok: true,
        completed: Number(data.completed ?? 0),
        proUntil: typeof data.pro_until === 'string' ? data.pro_until : null,
        needsReviewOrders: Array.isArray(data.needs_review_orders) ? data.needs_review_orders : [],
      };
    },

    /** Starts a Midtrans Snap session (QRIS / e-wallet / VA) for planId. */
    async startWebOrder(token, planId, opts = null) {
      if (!ALL_PLAN_IDS.has(planId)) {
        return { ok: false, error: 'badInput' };
      }
      const body = { plan_id: planId };
      if (opts && typeof opts === 'object') {
        if (Number.isInteger(opts.extraSeats) && opts.extraSeats > 0) {
          body.extra_seats = opts.extraSeats;
        }
        if (typeof opts.teamName === 'string' && opts.teamName.trim()) {
          body.team_name = opts.teamName.trim().slice(0, 120);
        }
      }
      let res;
      try {
        res = await f(`${origin}/functions/v1/create-web-checkout`, {
          method: 'POST',
          headers: headers(token),
          body: JSON.stringify(body),
        });
      } catch {
        return { ok: false, error: 'network' };
      }
      const data = await res.json().catch(() => ({}));
      if (res.status === 401 || res.status === 403) return { ok: false, error: 'badCode' };
      if (!res.ok) return { ok: false, error: res.status >= 500 ? 'server' : String(data?.error || 'other') };
      if (!isTrustedMidtransUrl(data?.redirect_url)) return { ok: false, error: 'other' };
      return {
        ok: true,
        orderId: String(data.order_id ?? ''),
        redirectUrl: data.redirect_url,
        sandbox: Boolean(data.sandbox),
      };
    },

    /** Calls public.rancob_team_manage RPC (status, rename, assign, revoke, set_role). */
    async teamManage(token, action, payload = {}) {
      let res;
      try {
        res = await f(`${origin}/rest/v1/rpc/rancob_team_manage`, {
          method: 'POST',
          headers: headers(token),
          body: JSON.stringify({ p_action: action, p_payload: payload }),
        });
      } catch {
        return { ok: false, error: 'network' };
      }
      const data = await res.json().catch(() => null);
      if (res.status === 401 || res.status === 403) return { ok: false, error: 'badCode' };
      if (!res.ok || !data) {
        const msg = String(data?.message || '');
        if (/seat limit/i.test(msg)) return { ok: false, error: 'seatLimit' };
        if (/invalid team member/i.test(msg)) return { ok: false, error: 'badMember' };
        if (/invitation is unavailable/i.test(msg)) return { ok: false, error: 'inviteGone' };
        if (/active team plan/i.test(msg)) return { ok: false, error: 'noTeam' };
        return { ok: false, error: res.status >= 500 ? 'server' : 'other' };
      }
      return { ok: true, data };
    },

    /** Calls public.rancob_supervisor_dashboard RPC (strictly active Team supervisors). */
    async getSupervisorDashboard(token) {
      let res;
      try {
        res = await f(`${origin}/rest/v1/rpc/rancob_supervisor_dashboard`, {
          method: 'POST',
          headers: headers(token),
          body: JSON.stringify({}),
        });
      } catch {
        return { ok: false, error: 'network' };
      }
      const data = await res.json().catch(() => null);
      if (res.status === 401 || res.status === 403) return { ok: false, error: 'badCode' };
      if (!res.ok || !data) return { ok: false, error: 'server' };
      return { ok: true, data };
    },

    /** Lists the signed-in user's recent Web Midtrans orders and invoices. */
    async listOrders(token) {
      let res;
      try {
        res = await f(
          `${origin}/rest/v1/rancob_web_orders?select=order_id,invoice_number,plan_id,amount_idr,duration_days,seat_count,extra_seats,team_name,status,payment_type,provider_tx_id,snap_redirect_url,created_at,paid_at&order=created_at.desc&limit=25`,
          {
            method: 'GET',
            headers: headers(token),
          },
        );
      } catch {
        return { ok: false, error: 'network' };
      }
      if (res.status === 401 || res.status === 403) return { ok: false, error: 'badCode' };
      const data = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(data)) return { ok: false, error: 'server' };
      return { ok: true, orders: data };
    },
  };
}
