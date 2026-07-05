import { NextResponse } from 'next/server';
import { supabaseFetch } from '../../../lib/supabaseServer';

const DEFAULT_RESTAURANT_ID = 'all';
const RESTAURANT_IDS = ['aziatok', 'akvatoria'];
const TYUMEN_TZ = 'Asia/Yekaterinburg';

function toNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function formatMoney(value) {
  return `${Math.round(toNumber(value)).toLocaleString('ru-RU')} ₽`;
}

function enc(value) {
  return encodeURIComponent(String(value ?? ''));
}

function dateToUTC(dateString) {
  return new Date(`${dateString}T00:00:00.000Z`);
}

function addDays(dateString, days) {
  const date = dateToUTC(dateString);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function monthStart(dateString) {
  const date = dateToUTC(dateString);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

function monthEnd(dateString) {
  const date = dateToUTC(dateString);
  const end = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0));
  return end.toISOString().slice(0, 10);
}

function weekStartMonday(dateString) {
  const date = dateToUTC(dateString);
  const day = date.getUTCDay();
  const diff = day === 0 ? -6 : 1 - day;
  date.setUTCDate(date.getUTCDate() + diff);
  return date.toISOString().slice(0, 10);
}

function getTyumenDate() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TYUMEN_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());

  const get = (type) => parts.find((part) => part.type === type)?.value || '00';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function resolvePeriod({ period, date }) {
  const selectedDate = date || getTyumenDate();

  if (period === 'week') {
    const startDate = weekStartMonday(selectedDate);
    return { period: 'week', date: selectedDate, startDate, endDate: addDays(startDate, 6) };
  }

  if (period === 'month') {
    return { period: 'month', date: selectedDate, startDate: monthStart(selectedDate), endDate: monthEnd(selectedDate) };
  }

  return { period: 'day', date: selectedDate, startDate: selectedDate, endDate: selectedDate };
}

function normalizeRestaurantId(value) {
  const restaurantId = String(value || DEFAULT_RESTAURANT_ID).trim().toLowerCase();
  if (restaurantId === 'all' || RESTAURANT_IDS.includes(restaurantId)) return restaurantId;
  return DEFAULT_RESTAURANT_ID;
}

function restaurantFilterQuery(restaurantId) {
  if (restaurantId === 'all') return `restaurant_id=in.(${RESTAURANT_IDS.join(',')})`;
  return `restaurant_id=eq.${enc(restaurantId)}`;
}

async function fetchBonusPaymentRows({ restaurantId, startDate, endDate }) {
  const path =
    `/rest/v1/loyalty_bonus_payments_daily?select=id,business_id,business_date,restaurant_id,store_name,pay_type_name,bonus_sum,orders_count,guests_count,loaded_at` +
    `&business_date=gte.${enc(startDate)}&business_date=lte.${enc(endDate)}&${restaurantFilterQuery(restaurantId)}&order=business_date.asc&limit=5000`;

  return supabaseFetch(path).catch(() => []);
}

function rowBonusSum(row) {
  return toNumber(row?.bonusSum ?? row?.bonus_sum);
}

function rowOrdersCount(row) {
  return toNumber(row?.ordersCount ?? row?.orders_count);
}

function rowGuestsCount(row) {
  return toNumber(row?.guestsCount ?? row?.guests_count);
}

function summarizeRows(rows, keyGetter, labelGetter, sortMode = 'bonus') {
  const map = new Map();

  for (const row of Array.isArray(rows) ? rows : []) {
    const key = keyGetter(row);
    const current = map.get(key) || {
      key,
      name: labelGetter(row),
      bonusSum: 0,
      ordersCount: 0,
      guestsCount: 0
    };

    current.bonusSum += rowBonusSum(row);
    current.ordersCount += rowOrdersCount(row);
    current.guestsCount += rowGuestsCount(row);
    map.set(key, current);
  }

  const summarized = [...map.values()]
    .map((item) => ({
      ...item,
      bonusSum: Math.round(item.bonusSum * 100) / 100,
      bonusSumText: formatMoney(item.bonusSum),
      ordersCount: Math.round(item.ordersCount),
      guestsCount: Math.round(item.guestsCount)
    }));

  if (sortMode === 'date') return summarized.sort((a, b) => String(a.key).localeCompare(String(b.key)));
  return summarized.sort((a, b) => b.bonusSum - a.bonusSum);
}

function normalizeRows(rows) {
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    id: row?.id,
    businessId: row?.business_id,
    businessDate: row?.business_date,
    restaurantId: row?.restaurant_id,
    storeName: row?.store_name || row?.restaurant_id || 'Ресторан',
    payTypeName: row?.pay_type_name || 'Бонусная карта',
    bonusSum: Math.round(toNumber(row?.bonus_sum) * 100) / 100,
    bonusSumText: formatMoney(row?.bonus_sum),
    ordersCount: Math.round(toNumber(row?.orders_count)),
    guestsCount: Math.round(toNumber(row?.guests_count)),
    loadedAt: row?.loaded_at
  }));
}

function buildBonusPayments(rows) {
  const normalizedRows = normalizeRows(rows);
  const totals = normalizedRows.reduce(
    (acc, row) => ({
      bonusSum: acc.bonusSum + toNumber(row.bonusSum),
      ordersCount: acc.ordersCount + toNumber(row.ordersCount),
      guestsCount: acc.guestsCount + toNumber(row.guestsCount)
    }),
    { bonusSum: 0, ordersCount: 0, guestsCount: 0 }
  );

  return {
    rows: normalizedRows,
    totals: {
      bonusSum: Math.round(totals.bonusSum * 100) / 100,
      bonusSumText: formatMoney(totals.bonusSum),
      ordersCount: Math.round(totals.ordersCount),
      guestsCount: Math.round(totals.guestsCount)
    },
    byRestaurant: summarizeRows(
      normalizedRows,
      (row) => row.restaurantId || row.storeName,
      (row) => row.storeName || row.restaurantId || 'Ресторан'
    ),
    byDay: summarizeRows(
      normalizedRows,
      (row) => row.businessDate,
      (row) => row.businessDate,
      'date'
    )
  };
}

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const restaurantId = normalizeRestaurantId(searchParams.get('restaurant_id'));
  const period = String(searchParams.get('period') || 'day').trim().toLowerCase();
  const date = searchParams.get('date') || '';
  const range = resolvePeriod({ period: ['day', 'week', 'month'].includes(period) ? period : 'day', date });
  const rows = await fetchBonusPaymentRows({
    restaurantId,
    startDate: range.startDate,
    endDate: range.endDate
  });
  const bonusPayments = buildBonusPayments(rows);

  return NextResponse.json({
    ok: true,
    selectedRestaurantId: restaurantId,
    period: range.period,
    startDate: range.startDate,
    endDate: range.endDate,
    hasBonusPaymentsData: bonusPayments.rows.length > 0,
    bonusPayments,
    source: 'iiko OLAP SALES, поле PayTypes = Бонусная карта 96 Азиаток (iikocard)'
  });
}
