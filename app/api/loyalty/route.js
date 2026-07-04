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

async function fetchRows(table, { restaurantId, startDate, endDate }) {
  const withDate =
    `/rest/v1/${table}?select=*&business_date=gte.${enc(startDate)}&business_date=lte.${enc(endDate)}&${restaurantFilterQuery(restaurantId)}&limit=5000`;
  const withoutDate =
    `/rest/v1/${table}?select=*&${restaurantFilterQuery(restaurantId)}&limit=5000`;

  return supabaseFetch(withDate)
    .catch(() => supabaseFetch(withoutDate))
    .catch(() => []);
}

function groupCards(rows, programs = []) {
  const map = new Map();
  const programNames = new Map(
    (Array.isArray(programs) ? programs : [])
      .map((item) => [
        String(item?.id || item?.program_id || item?.loyalty_program_id || '').trim(),
        String(item?.name || item?.program_name || '').trim()
      ])
      .filter(([key, value]) => key && value)
  );

  for (const row of Array.isArray(rows) ? rows : []) {
    const programId = String(row?.program_id || row?.loyalty_program_id || '').trim();
    const programName = programNames.get(programId);
    const typeName = String(row?.card_type_name || row?.cardTypeName || row?.type || programName || 'Карты лояльности').trim();
    const cardName = String(row?.card_name || row?.cardName || '').trim();
    const current = map.get(typeName) || {
      key: typeName.toLowerCase(),
      name: typeName,
      orders: 0,
      revenue: 0,
      discounts: 0,
      bonuses: 0,
      cardNames: new Set()
    };

    current.orders += toNumber(row?.orders_count ?? row?.orders ?? row?.checks_count ?? row?.checks ?? 0);
    current.revenue += toNumber(row?.revenue);
    current.discounts += toNumber(row?.discount_sum ?? row?.discounts);
    current.bonuses += toNumber(row?.bonus_sum ?? row?.bonuses);
    if (cardName) current.cardNames.add(cardName);

    map.set(typeName, current);
  }

  return [...map.values()]
    .map((item) => ({
      ...item,
      revenueText: formatMoney(item.revenue),
      discountsText: formatMoney(item.discounts),
      bonusesText: formatMoney(item.bonuses),
      cardNames: [...item.cardNames].slice(0, 12)
    }))
    .sort((a, b) => b.revenue - a.revenue);
}

function normalizeCustomers(rows) {
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    id: row?.id || row?.customer_id || row?.phone || row?.name,
    name: row?.name || row?.customer_name || 'Клиент',
    orders: toNumber(row?.orders_count ?? row?.orders),
    revenue: toNumber(row?.revenue),
    revenueText: formatMoney(row?.revenue)
  }));
}

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const restaurantId = normalizeRestaurantId(searchParams.get('restaurant_id'));
  const period = String(searchParams.get('period') || 'day').trim().toLowerCase();
  const date = searchParams.get('date') || '';
  const range = resolvePeriod({ period: ['day', 'week', 'month'].includes(period) ? period : 'day', date });

  const [programRows, customerRows, salesRows] = await Promise.all([
    fetchRows('loyalty_programs', { restaurantId, startDate: range.startDate, endDate: range.endDate }),
    fetchRows('loyalty_customers', { restaurantId, startDate: range.startDate, endDate: range.endDate }),
    fetchRows('loyalty_sales_daily', { restaurantId, startDate: range.startDate, endDate: range.endDate })
  ]);

  const customers = normalizeCustomers(customerRows);
  const showCustomersBlock = customers.length > 1;

  return NextResponse.json({
    ok: true,
    selectedRestaurantId: restaurantId,
    period: range.period,
    startDate: range.startDate,
    endDate: range.endDate,
    programsCount: Array.isArray(programRows) ? programRows.length : 0,
    cards: groupCards(salesRows, programRows),
    customers: showCustomersBlock ? customers : [],
    customersCount: customers.length,
    showCustomersBlock,
    hideCustomersBlock: !showCustomersBlock
  });
}
